//! Browse saved tests independently of the evidence window used by Home.
use super::{History, LEGACY_REPLAY_LIMIT, MAX_SUMMARY_BYTES, ReplayBudget, Run};
use anyhow::{Context, Result, ensure};
use rusqlite::{
    Row, params,
    types::{ToSqlOutput, ValueRef},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const PAGE: usize = 40;
const LOOKAHEAD: i64 = PAGE as i64 + 1;
const INVALID: &str = "This place in Test history is no longer available. Reopen Test history.";
// A text primary key can be NULL in a SQLite rowid table. Never load an
// unbounded or wrongly typed key into memory to make a cursor. Those rows
// have their own sparse index, ordered by rowid, after the dated results.
pub(super) const SORTABLE: &str = "(typeof(recorded_at)='integer' AND typeof(id)='text'
                                   AND octet_length(id) BETWEEN 1 AND 280)";

fn ordered(after: bool) -> String {
    let bound = if after {
        "AND (recorded_at, id) < (?3, ?4)"
    } else {
        ""
    };
    format!(
        "SELECT rowid FROM measurements INDEXED BY history_order
             WHERE {SORTABLE}=1 AND rowid <= ?1 {bound}
             ORDER BY recorded_at DESC, id DESC LIMIT ?2"
    )
}

fn boundary() -> String {
    format!(
        "SELECT CASE WHEN {SORTABLE} THEN recorded_at END,
                    CASE WHEN {SORTABLE} THEN id END
             FROM measurements WHERE rowid = ?1"
    )
}

#[cfg(test)]
mod tests;

#[derive(Debug, Default, Serialize)]
pub struct HistoryPage {
    pub runs: Vec<Run>,
    pub next: Option<String>,
    pub skipped: usize,
    pub reviewable: HashMap<String, String>,
}

// Bind the cursor to this boundary without returning any raw database fields.
// The checksum catches stale positions and transcription errors. All database
// access still uses bound parameters and the same limits as the first page.
fn cursor(end: i64, anchor: i64, row: &Row<'_>) -> rusqlite::Result<String> {
    let body = format!("h1{end:016x}{anchor:016x}");
    let mut hash = Sha256::new();
    hash.update(&body);
    hash.update(row.get_ref(0)?.as_i64().unwrap_or_default().to_be_bytes());
    if let ValueRef::Text(id) = row.get_ref(1)? {
        hash.update(id);
    }
    let digest = format!("{:x}", hash.finalize());
    Ok(format!("{body}{}", &digest[..16]))
}

impl History {
    /// Measurements are append-only. Freeze the high rowid so even an import
    /// with an older date between requests waits for a new walk through history.
    pub fn page(&self, after: Option<&str>) -> Result<HistoryPage> {
        let tx = self.0.unchecked_transaction()?;
        let (end, keys) = self.page_keys(after)?;
        let mut result = HistoryPage::default();
        let mut budget = ReplayBudget::new(LEGACY_REPLAY_LIMIT);
        let mut bytes = 0;
        let mut summary = self.summary_query(&format!(
            "WHERE rowid = ?2 AND {SORTABLE}=1 AND octet_length(identity) <= ?1"
        ))?;
        for &key in keys.iter().take(PAGE) {
            let mut rows = summary.query(params![MAX_SUMMARY_BYTES as i64, key])?;
            if let Some(row) = rows.next()? {
                // A single imported summary may be almost 2 MB. Defer it to
                // the next page rather than allocating 40 such rows at once.
                if let ValueRef::Text(data) | ValueRef::Blob(data) = row.get_ref(0)? {
                    // A UTF-16 database can expand during SQLite's UTF-8 conversion.
                    if data.len() > MAX_SUMMARY_BYTES {
                        result.skipped += 1;
                        continue;
                    }
                    bytes += data.len();
                }
                if bytes > MAX_SUMMARY_BYTES {
                    break;
                }
                if let Some(run) = self.decode_summary(row, &mut budget)? {
                    result.runs.push(run);
                    continue;
                }
            }
            result.skipped += 1;
        }
        let count = result.runs.len() + result.skipped;
        if count < keys.len() {
            let last = keys[count - 1];
            result.next = Some(
                self.0
                    .query_row(&boundary(), [last], |row| cursor(end, last, row))?,
            );
        }
        if !result.runs.is_empty() {
            result.reviewable = self.reviewable(&result.runs).unwrap_or_default();
        }
        tx.commit()?;
        Ok(result)
    }

    // One extra key detects the end. Only the 40 visible summaries are read,
    // so a damaged payload at the boundary still advances the cursor.
    fn page_keys(&self, after: Option<&str>) -> Result<(i64, Vec<i64>)> {
        let mut keys = Vec::with_capacity(PAGE + 1);
        let end;
        let damaged_through;
        let read = |row: &Row<'_>| row.get::<_, i64>(0);
        if let Some(token) = after {
            ensure!(
                token.len() == 50 && token.is_ascii() && token.starts_with("h1"),
                INVALID
            );
            let parse = |s| {
                u64::from_str_radix(s, 16)
                    .map(|v| v as i64)
                    .context(INVALID)
            };
            end = parse(&token[2..18])?;
            let last = parse(&token[18..34])?;
            ensure!(last <= end, INVALID);
            let mut stmt = self.0.prepare(&boundary())?;
            let mut rows = stmt.query([last])?;
            let row = rows.next()?.context(INVALID)?;
            ensure!(cursor(end, last, row)? == token, INVALID);
            if matches!(row.get_ref(1)?, ValueRef::Null) {
                damaged_through = last.checked_sub(1);
            } else {
                damaged_through = Some(end);
                // Bound values let SQLite seek across a large tie on both
                // columns. A tuple subquery seeks on the timestamp alone.
                let mut stmt = self.0.prepare(&ordered(true))?;
                for id in stmt.query_map(
                    params![
                        end,
                        LOOKAHEAD,
                        ToSqlOutput::Borrowed(row.get_ref(0)?),
                        ToSqlOutput::Borrowed(row.get_ref(1)?)
                    ],
                    read,
                )? {
                    keys.push(id?);
                }
            }
        } else {
            end = self.0.query_row(
                "SELECT coalesce(max(rowid), 0) FROM measurements",
                [],
                |row| row.get(0),
            )?;
            damaged_through = Some(end);
            let mut stmt = self.0.prepare(&ordered(false))?;
            for id in stmt.query_map(params![end, LOOKAHEAD], read)? {
                keys.push(id?);
            }
        }
        if keys.len() <= PAGE
            && let Some(limit) = damaged_through
        {
            let mut stmt = self.0.prepare(&format!(
                "SELECT rowid FROM measurements INDEXED BY broken_keys
                 WHERE {SORTABLE}=0 AND rowid <= ?1 ORDER BY rowid DESC LIMIT ?2"
            ))?;
            for id in stmt.query_map(params![limit, LOOKAHEAD - keys.len() as i64], read)? {
                keys.push(id?);
            }
        }
        Ok((end, keys))
    }

    fn reviewable(&self, runs: &[Run]) -> Result<HashMap<String, String>> {
        let mut catalog = self.catalog()?;
        // The same offline check as Explore rejects ambiguous or retired additions.
        // Losing the publisher cache must not hide reviewed files.
        let _ = crate::index::publisher::for_comparison(self, &mut catalog);
        let files: HashMap<_, _> = catalog.models.iter().map(|m| (m.identity(), m)).collect();
        Ok(runs
            .iter()
            .filter_map(|r| {
                let model = files.get(&r.identity)?;
                (model.quant == r.quant).then(|| (r.id.clone(), model.id.clone()))
            })
            .collect())
    }
}
