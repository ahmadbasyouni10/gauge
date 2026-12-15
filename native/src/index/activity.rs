use super::{date, repo};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use time::{Date, Duration, OffsetDateTime};

const MAX_DAYS: usize = 35;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Activity {
    schema: u32,
    as_of: String,
    days: Vec<Daily>,
}

#[derive(Deserialize, Serialize, PartialEq)]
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
        let Some(last) = old.days.last() else {
            return true;
        };
        let (Ok(incoming), Ok(prior)) = (self.timestamp(), old.timestamp()) else {
            return false;
        };
        // The publisher appends observed days, evicting only the oldest
        // excess. A new timestamp alone cannot replace a week of history.
        let overlap = self.days.partition_point(|d| d.day <= last.day);
        let added = self.days.len() - overlap;
        let keep = old.days.len().min(MAX_DAYS.saturating_sub(added));
        incoming >= prior
            && overlap == keep
            && self.days[..overlap]
                .iter()
                .zip(&old.days[old.days.len() - keep..])
                .all(|(new, prior)| {
                    if prior.day != last.day {
                        return new == prior;
                    }
                    // A retry on the last observed day may change a count or
                    // fill a gap, even if we next check several days later.
                    new.day == prior.day
                        && prior.likes.keys().all(|k| new.likes.contains_key(k))
                        && prior.stars.keys().all(|k| new.stars.contains_key(k))
                })
    }
    fn timestamp(&self) -> Result<OffsetDateTime> {
        date(&self.as_of)
    }

    pub(super) fn validate(&self) -> Result<OffsetDateTime> {
        let as_of = self.timestamp()?;
        ensure!(
            self.schema == 1 && (1..=MAX_DAYS).contains(&self.days.len()),
            "Unknown activity snapshot."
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
        ensure!(
            previous == Some(as_of.date()),
            "The activity date must match the latest observation."
        );
        Ok(as_of)
    }

    pub(super) fn trends(&self, now: OffsetDateTime) -> Result<Trends> {
        ensure!(
            self.validate()? <= now + Duration::minutes(10),
            "Future activity snapshot."
        );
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
