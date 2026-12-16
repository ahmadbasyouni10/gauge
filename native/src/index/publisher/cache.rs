use super::{Catalog, Data, Query, Record, Saved, Withdrawals, choices, retained};
use crate::history::History;
use anyhow::{Context, Result, bail, ensure};
use gauge_acquire::PublisherLimited;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use time::OffsetDateTime;

mod copies;

const KEY: &str = "publishers-v1";
// The two public feeds have independent dates and one provider rate limit.
const RECENT: &str = "hub-recent-v1";
const BUDGET: usize = 2 * 1024 * 1024;
const PINS: usize = 32;
const HEADS: usize = 16;
const RELEASES: usize = 64;
const SLOTS: usize = PINS + HEADS + RELEASES + 1;

// Keep the installable index independent of public discovery. Search terms
// and query results never enter this table. An explicitly opened file list can.
#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Cache {
    records: Vec<Saved>,
    hub_after: i64,
    github_after: i64,
    // A read never writes. Carry any retired proofs into the next atomic save.
    #[serde(skip)]
    retired: Option<String>,
}

impl Cache {
    pub fn contains_link(&self, url: &str) -> bool {
        self.records.iter().filter_map(Saved::record).any(|r| {
            super::link(&r.data).as_deref() == Some(url)
                || r.settings_link().as_deref() == Some(url)
        })
    }

    pub fn read(db: &History) -> Result<Self> {
        Self::restore(db, &mut retained::stored(db)?)
    }

    pub(super) fn restore(db: &History, proofs: &mut [Saved]) -> Result<Self> {
        let Some(text) = db.read_index(KEY)? else {
            return Ok(Self::default());
        };
        let mut cache = serde_json::from_str::<Self>(&text).unwrap_or_default();
        cache.records.retain_mut(|row| {
            row.keep(|r| {
                r.usable()
                    && (!matches!(r.data, Data::Projects(_)) || r.matches(&Query::Trending, ""))
            })
        });
        if copies::reconcile(&mut cache.records, proofs) {
            cache.retired = Some(serde_json::to_string(proofs)?);
        }
        cache.trim_opaque();
        Ok(cache)
    }

    pub fn files(self, catalog: &Catalog) -> Vec<(i64, super::HubFiles)> {
        self.records
            .into_iter()
            .filter_map(Saved::into_record)
            .filter_map(|r| {
                let restored = choices::with_anchor(&r, catalog);
                match r.data {
                    Data::Files(v) => Some((r.checked_at, restored.unwrap_or(*v))),
                    _ => None,
                }
            })
            .collect()
    }

    fn position(&self, query: &Query, target: &str) -> Option<usize> {
        self.records
            .iter()
            .position(|row| row.record().is_some_and(|item| item.matches(query, target)))
    }

    // A throttle may write to a full cache. Protect the listing we're reading.
    pub fn revisit(&mut self, query: &Query, target: &str) -> Option<&Record> {
        let i = self.position(query, target)?;
        self.records[..=i].rotate_right(1);
        self.records.first()?.record()
    }

    pub fn take(&mut self, query: &Query, target: &str) -> Option<Record> {
        let index = self.position(query, target)?;
        self.records.remove(index).into_record()
    }

    pub fn saved(&mut self, db: &History, query: &Query, target: &str) -> Result<Option<Record>> {
        if matches!(query, Query::Recent) {
            return Ok(db
                .read_index(RECENT)?
                .and_then(|text| serde_json::from_str::<Record>(&text).ok())
                .take_if(|r| r.usable() && r.matches(query, target)));
        }
        Ok(self.take(query, target))
    }

    pub fn replace(
        &mut self,
        db: &History,
        query: &Query,
        target: &str,
        item: Record,
        cancel: &AtomicBool,
        verified: Option<String>,
    ) -> Result<Record> {
        if matches!(query, Query::Recent) {
            write(db, RECENT, &serde_json::to_string(&item)?, cancel, None)?;
            return Ok(item);
        }
        self.insert(item);
        // Keep room for two expanded retry timestamps, even at the byte cap.
        write(
            db,
            KEY,
            &self.payload(BUDGET - 40)?,
            cancel,
            verified.as_deref().or(self.retired.as_deref()),
        )?;
        self.take(query, target)
            .context("Couldn’t read the new listing.")
    }

    // A head and an explicit pin have separate freshness timestamps, but
    // they cannot describe different bytes at the same immutable URL.
    pub fn check_update(
        &mut self,
        db: &History,
        item: &Record,
        catalog: &Catalog,
    ) -> Result<Option<String>> {
        let Data::Files(new) = &item.data else {
            return Ok(None);
        };
        let mut blocked = Withdrawals::default();
        blocked.observe(new);
        for slot in &mut self.records {
            let Saved::Current(old) = slot else { continue };
            if item.pinned != old.pinned
                && let Data::Files(prior) = &old.data
                && prior.repo == new.repo
                && prior.revision == new.revision
            {
                item.follows(old, catalog)?;
                old.withdraw(&blocked);
            }
        }
        let restored = choices::with_anchor(item, catalog);
        retained::check_update(db, restored.as_ref().unwrap_or(new), catalog, &blocked)
    }

    fn insert(&mut self, item: Record) {
        let max = match item.data {
            Data::Files(_) if item.pinned => PINS,
            Data::Files(_) => HEADS,
            Data::Release(_) => RELEASES,
            Data::Projects(_) => 1,
        };
        let mut count = 0;
        self.records.retain(|row| {
            let Some(saved) = row.record() else {
                return true;
            };
            if std::mem::discriminant(&saved.data) != std::mem::discriminant(&item.data) {
                return true;
            }
            if item.pinned != saved.pinned {
                // Browsing upstream should not use a reviewed revision's slot.
                return true;
            }
            count += 1;
            count < max
        });
        self.records.insert(0, Saved::Current(Box::new(item)));
        self.trim_opaque();
    }

    // Never infer an opaque row's scope from a few familiar fields.
    // Keep the most recent ones only within the existing overall cap.
    fn trim_opaque(&mut self) {
        if self.records.len() <= SLOTS {
            return;
        }
        let mut free = SLOTS.saturating_sub(self.records.iter().filter_map(Saved::record).count());
        self.records.retain(|row| {
            if row.record().is_some() {
                return true;
            }
            if free == 0 {
                return false;
            }
            free -= 1;
            true
        });
    }

    pub fn request(
        &mut self,
        db: &History,
        cancel: &AtomicBool,
        github: bool,
        now: impl Fn() -> OffsetDateTime,
        get: impl FnOnce() -> Result<String>,
    ) -> Result<String> {
        let (name, until) = if github {
            ("GitHub", &mut self.github_after)
        } else {
            ("Hugging Face", &mut self.hub_after)
        };
        let seconds = until.saturating_sub(now().unix_timestamp());
        if (1..=86_400).contains(&seconds) {
            let limit = PublisherLimited {
                retry_seconds: seconds as u32,
            };
            bail!(limit.message(name));
        }
        let result = get();
        if let Err(error) = &result
            && let Some(limit) = error.downcast_ref::<PublisherLimited>()
            && !cancel.load(Ordering::Acquire)
        {
            *until = now().unix_timestamp() + i64::from(limit.retry_seconds);
            write(
                db,
                KEY,
                &self.payload(BUDGET)?,
                cancel,
                self.retired.as_deref(),
            )?;
        }
        result
    }

    fn payload(&mut self, limit: usize) -> Result<String> {
        let payload = serde_json::to_string(&self)?;
        if payload.len() <= limit {
            return Ok(payload);
        }
        // Prefer the last checked review and tool dates to a browsing backlog.
        // Keep the item being saved. If it is too large, leave SQLite untouched.
        let mut size = payload.len();
        while size > limit {
            let index = if let Some(i) = self.records.iter().rposition(|r| r.record().is_none()) {
                // Saving a retry deadline may leave an unknown row at the front.
                i
            } else if self.records.len() > 1 {
                let older = &self.records[1..];
                let file = |r: &Saved| r.record().is_some_and(|v| matches!(v.data, Data::Files(_)));
                1 + older
                    .iter()
                    .rposition(|r| file(r) && r.record().is_some_and(|v| !v.pinned))
                    .or_else(|| older.iter().rposition(file))
                    .unwrap_or(older.len() - 1)
            } else {
                break;
            };
            let removed = self.records.remove(index);
            size -= serde_json::to_vec(&removed)?.len() + usize::from(!self.records.is_empty());
        }
        Ok(serde_json::to_string(&self)?)
    }
}

fn write(
    db: &History,
    key: &str,
    payload: &str,
    cancel: &AtomicBool,
    verified: Option<&str>,
) -> Result<()> {
    ensure!(
        payload.len() <= BUDGET,
        "This list is too large to keep offline."
    );
    let mut parts = vec![(key, payload)];
    if let Some(updated) = verified {
        parts.push((retained::KEY, updated));
    }
    db.write_indexes(&parts, || {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::hub::HubFiles;

    #[test]
    fn opaque_rows_fit_only_in_unused_slots_and_yield_to_readable_data() -> Result<()> {
        let mut cache = Cache::default();
        cache.insert(Record {
            memory: None,
            data: Data::Projects(vec![]),
            checked_at: 1,
            pinned: false,
            aliased: false,
            confirmed: vec![],
        });
        let limit = serde_json::to_vec(&cache)?.len();
        let latest = (0..SLOTS + 1).map(|n| Saved::Opaque(serde_json::json!({"future":n})));
        cache.records.splice(..0, latest);
        cache.trim_opaque();
        assert_eq!(cache.records.len(), SLOTS);
        assert_eq!(
            serde_json::to_value(&cache.records[SLOTS - 2])?["future"],
            SLOTS - 2
        );
        let text = cache.payload(limit)?;
        assert_eq!(text.len(), limit);
        assert_eq!(cache.records.len(), 1);
        assert_eq!(cache.records[0].record().unwrap().checked_at, 1);
        Ok(())
    }

    #[test]
    fn byte_pressure_protects_the_new_result_and_evicts_old_browsing_first() -> Result<()> {
        let mut cache = Cache::default();
        for checked_at in 1..=5 {
            let data = if checked_at == 1 {
                Data::Projects(vec![])
            } else {
                Data::Files(Box::new(HubFiles {
                    repo: format!("group/item{checked_at}"),
                    revision: "b".repeat(40),
                    updated: "2026-12-14T03:21:06Z".into(),
                    source: None,
                    license: None,
                    license_name: None,
                    excluded: None,
                    architecture: None,
                    dimensions: None,
                    ambiguous_dimensions: None,
                    conflicts: vec![],
                    files: vec![],
                    conflicting_splits: None,
                    unmatched_splits: None,
                    unmatched_quants: vec![],
                }))
            };
            cache.insert(Record {
                memory: None,
                data,
                checked_at,
                pinned: checked_at == 2,
                aliased: false,
                confirmed: vec![],
            });
        }
        let mut limit = serde_json::to_vec(&cache)?.len();
        for expected in [vec![5, 4, 2, 1], vec![5, 2, 1], vec![5, 1], vec![5]] {
            let payload = cache.payload(limit - 1)?;
            assert!(payload.len() < limit);
            let saved: Cache = serde_json::from_str(&payload)?;
            assert_eq!(
                saved
                    .records
                    .iter()
                    .filter_map(Saved::record)
                    .map(|r| r.checked_at)
                    .collect::<Vec<_>>(),
                expected
            );
            limit = payload.len();
        }
        assert_eq!(cache.payload(1)?.len(), limit);
        Ok(())
    }
}
