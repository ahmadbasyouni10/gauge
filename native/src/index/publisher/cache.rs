use super::{Catalog, Data, Query, Record, choices, verified};
use crate::history::History;
use anyhow::{Context, Result, bail, ensure};
use gauge_acquire::PublisherLimited;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use time::OffsetDateTime;

const KEY: &str = "publishers-v1";
// The two public feeds have independent dates and one provider rate limit.
const RECENT: &str = "hub-recent-v1";
const BUDGET: usize = 2 * 1024 * 1024;

// Keep the installable index independent of public discovery. Search terms
// and query results never enter this table. An explicitly opened file list can.
#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Cache {
    records: Vec<Record>,
    hub_after: i64,
    github_after: i64,
}

impl Cache {
    pub fn contains_link(&self, url: &str) -> bool {
        self.records
            .iter()
            .any(|r| super::link(&r.data).as_deref() == Some(url))
    }

    pub fn read(db: &History) -> Result<Self> {
        let Some(text) = db.read_index(KEY)? else {
            return Ok(Self::default());
        };
        let mut cache = serde_json::from_str::<Self>(&text).unwrap_or_default();
        cache.records.retain_mut(Record::usable);
        Ok(cache)
    }

    pub fn files(self, catalog: &Catalog) -> Vec<(i64, super::HubFiles)> {
        self.records
            .into_iter()
            .filter_map(|r| {
                let restored = choices::with_anchor(&r, catalog);
                match r.data {
                    Data::Files(v) => Some((r.checked_at, restored.unwrap_or(v))),
                    _ => None,
                }
            })
            .collect()
    }

    // A throttle may write to a full cache. Protect the listing we're reading.
    pub fn revisit(&mut self, query: &Query, target: &str) -> Option<&Record> {
        let i = self
            .records
            .iter()
            .position(|item| item.matches(query, target))?;
        self.records[..=i].rotate_right(1);
        self.records.first()
    }

    pub fn take(&mut self, query: &Query, target: &str) -> Option<Record> {
        let index = self.records.iter().position(|v| v.matches(query, target))?;
        Some(self.records.remove(index))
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
    ) -> Result<Record> {
        if matches!(query, Query::Recent) {
            write(db, RECENT, &serde_json::to_string(&item)?, cancel)?;
            return Ok(item);
        }
        self.insert(item);
        self.save(db, cancel)?;
        self.take(query, target)
            .context("Couldn’t read the new listing.")
    }

    // A head and an explicit pin have separate freshness timestamps, but
    // they cannot describe different bytes at the same immutable URL.
    pub fn check_update(&self, db: &History, item: &Record, catalog: &Catalog) -> Result<()> {
        let Data::Files(new) = &item.data else {
            return Ok(());
        };
        for old in &self.records {
            if item.pinned != old.pinned
                && let Data::Files(prior) = &old.data
                && prior.repo == new.repo
                && prior.revision == new.revision
            {
                item.follows(old, catalog)?;
            }
        }
        let restored = choices::with_anchor(item, catalog);
        let new = restored.as_ref().unwrap_or(new);
        for (_, model) in verified(db, catalog)? {
            if model.repo == new.repo && model.revision == new.revision {
                ensure!(
                    choices::candidates(new, catalog)
                        .flatten()
                        .any(|m| choices::same_choice(&m, &model)),
                    "This listing conflicts with a file you verified at the same revision. The saved copy is unchanged."
                );
            }
        }
        Ok(())
    }

    fn insert(&mut self, item: Record) {
        let max = match item.data {
            Data::Files(_) if item.pinned => 32,
            Data::Files(_) => 16,
            Data::Release(_) => 64,
            Data::Projects(_) => 1,
        };
        let mut count = 0;
        self.records.retain_mut(|saved| {
            if std::mem::discriminant(&saved.data) != std::mem::discriminant(&item.data) {
                return true;
            }
            // check_update established equal, ordered files. An older reader
            // may have missed the duplicate label on the other view of this
            // commit. Withdraw that offer without refreshing its check time.
            if item.pinned != saved.pinned {
                if let (Data::Files(old), Data::Files(new)) = (&mut saved.data, &item.data)
                    && old.repo == new.repo
                    && old.revision == new.revision
                {
                    for (prior, file) in old.files.iter_mut().zip(&new.files) {
                        prior.ambiguous_quant |= file.ambiguous_quant;
                    }
                }
                // Browsing upstream should not use a reviewed revision's slot.
                return true;
            }
            count += 1;
            count < max
        });
        self.records.insert(0, item);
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
            write(db, KEY, &self.payload(BUDGET)?, cancel)?;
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
        while size > limit && self.records.len() > 1 {
            let older = &self.records[1..];
            let index = older
                .iter()
                .rposition(|v| !v.pinned && matches!(v.data, Data::Files(_)))
                .or_else(|| older.iter().rposition(|v| matches!(v.data, Data::Files(_))))
                .unwrap_or(older.len() - 1);
            let removed = self.records.remove(index + 1);
            size -= serde_json::to_vec(&removed)?.len() + 1;
        }
        Ok(serde_json::to_string(&self)?)
    }

    fn save(&mut self, db: &History, cancel: &AtomicBool) -> Result<()> {
        // Keep room for two expanded retry timestamps, even at the byte cap.
        write(db, KEY, &self.payload(BUDGET - 40)?, cancel)
    }
}

fn write(db: &History, key: &str, payload: &str, cancel: &AtomicBool) -> Result<()> {
    ensure!(
        payload.len() <= BUDGET,
        "This list is too large to keep offline."
    );
    db.write_index(key, payload, || {
        ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::hub::HubFiles;

    #[test]
    fn byte_pressure_protects_the_new_result_and_evicts_old_browsing_first() -> Result<()> {
        let mut cache = Cache::default();
        for checked_at in 1..=5 {
            let data = if checked_at == 1 {
                Data::Projects(vec![])
            } else {
                Data::Files(HubFiles {
                    repo: format!("group/item{checked_at}"),
                    revision: "b".repeat(40),
                    updated: "2026-12-14T03:21:06Z".into(),
                    source: None,
                    license: None,
                    architecture: None,
                    dimensions: None,
                    files: vec![],
                    unmatched_splits: None,
                    unmatched_quants: vec![],
                })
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
