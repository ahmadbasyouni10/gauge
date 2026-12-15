use super::{date, repo};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use time::{Date, Duration, OffsetDateTime};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Activity {
    schema: u32,
    as_of: String,
    days: Vec<Daily>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Daily {
    day: String,
    likes: BTreeMap<String, u32>,
    stars: BTreeMap<String, u32>,
}

fn parse_day(day: &str) -> Result<Date> {
    ensure!(day.len() == 10, "Expected a UTC day.");
    Ok(date(&format!("{day}T00:00:00Z"))?.date())
}

#[derive(Serialize)]
pub struct Change {
    pub from: u32,
    pub to: u32,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Trends {
    pub captures: usize,
    pub through: Option<String>,
    pub since: Option<String>,
    pub likes: BTreeMap<String, Change>,
    pub stars: BTreeMap<String, Change>,
}

fn changes(from: &BTreeMap<String, u32>, to: &BTreeMap<String, u32>) -> BTreeMap<String, Change> {
    to.iter()
        .filter_map(|(id, &to)| {
            let &from = from.get(id)?;
            Some((id.clone(), Change { from, to }))
        })
        .collect()
}

impl Activity {
    pub(super) fn extends(&self, old: &Self) -> bool {
        self.timestamp().ok() >= old.timestamp().ok()
            && self.days.last().map(|d| &d.day) >= old.days.last().map(|d| &d.day)
    }
    pub(super) fn timestamp(&self) -> Result<OffsetDateTime> {
        date(&self.as_of)
    }

    pub(super) fn trends(&self, now: OffsetDateTime) -> Result<Trends> {
        let as_of = self.timestamp()?;
        ensure!(
            self.schema == 1
                && (1..=35).contains(&self.days.len())
                && as_of <= now + Duration::minutes(10),
            "Unknown or future activity snapshot."
        );
        let mut previous = None;
        for entry in &self.days {
            let day = parse_day(&entry.day)?;
            ensure!(
                day <= as_of.date()
                    && previous.is_none_or(|p| p < day)
                    && !(entry.likes.is_empty() && entry.stars.is_empty()),
                "Invalid daily observation."
            );
            ensure!(
                entry
                    .likes
                    .keys()
                    .chain(entry.stars.keys())
                    .all(|key| repo(key)),
                "Invalid activity source."
            );
            previous = Some(day);
        }
        let mut out = Trends {
            captures: self.days.len(),
            ..Default::default()
        };
        let Some(latest) = self.days.last() else {
            return Ok(out);
        };
        out.through = Some(latest.day.clone());
        let start = parse_day(&latest.day)? - Duration::days(7);
        let Some(first) = self
            .days
            .iter()
            .find(|r| parse_day(&r.day).ok() == Some(start))
        else {
            return Ok(out);
        };
        out.since = Some(first.day.clone());
        out.likes = changes(&first.likes, &latest.likes);
        out.stars = changes(&first.stars, &latest.stars);
        Ok(out)
    }
}
