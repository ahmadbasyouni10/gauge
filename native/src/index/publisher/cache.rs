use super::{Data, Query, Record};
use crate::history::History;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use time::OffsetDateTime;

const KEY: &str = "publishers-v1";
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
        cache.records.retain(Record::valid);
        Ok(cache)
    }

    pub fn files(&self) -> impl Iterator<Item = (i64, &super::HubFiles)> {
        self.records.iter().filter_map(|r| match &r.data {
            Data::Files(v) => Some((r.checked_at, v)),
            _ => None,
        })
    }

    pub fn take(&mut self, query: &Query, target: &str) -> Option<Record> {
        let index = self.records.iter().position(|v| v.matches(query, target))?;
        Some(self.records.remove(index))
    }

    pub fn insert(&mut self, item: Record) {
        let max = match item.data {
            Data::Files(_) => 16,
            Data::Release(_) => 64,
            Data::Projects(_) => 1,
        };
        let mut count = 0;
        self.records.retain(|saved| {
            if std::mem::discriminant(&saved.data) != std::mem::discriminant(&item.data) {
                return true;
            }
            count += 1;
            count < max
        });
        self.records.insert(0, item);
    }

    pub fn until(&mut self, query: &Query) -> &mut i64 {
        match query {
            Query::Release { .. } => &mut self.github_after,
            _ => &mut self.hub_after,
        }
    }

    pub fn wait(&mut self, query: &Query, now: OffsetDateTime) -> i64 {
        let seconds = self.until(query).saturating_sub(now.unix_timestamp());
        if (1..=86_400).contains(&seconds) {
            seconds
        } else {
            0
        }
    }

    pub fn save(&mut self, db: &History, cancel: &AtomicBool) -> Result<()> {
        let mut payload = serde_json::to_string(&self)?;
        while payload.len() > BUDGET && self.records.len() > 1 {
            self.records.pop();
            payload = serde_json::to_string(&self)?;
        }
        ensure!(
            payload.len() <= BUDGET,
            "This list is too large to keep offline."
        );
        db.write_index(KEY, &payload, || {
            ensure!(!cancel.load(Ordering::Acquire), "Check cancelled.");
            Ok(())
        })
    }
}
