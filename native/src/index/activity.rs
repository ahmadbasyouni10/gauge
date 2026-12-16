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

#[derive(Serialize)]
pub struct EarlierWeek {
    pub since: String,
    pub through: String,
    pub changes: BTreeMap<String, Change>,
}

#[derive(Serialize)]
pub struct Observed {
    first: String,
    through: String,
}

#[derive(Serialize, Default)]
pub struct Observations {
    likes: BTreeMap<String, Observed>,
    stars: BTreeMap<String, Observed>,
}

impl Observations {
    fn record(&mut self, entry: &Daily) {
        for (counts, periods) in [
            (&entry.likes, &mut self.likes),
            (&entry.stars, &mut self.stars),
        ] {
            for id in counts.keys() {
                if let Some(period) = periods.get_mut(id) {
                    period.through.clone_from(&entry.day);
                } else {
                    periods.insert(
                        id.clone(),
                        Observed {
                            first: entry.day.clone(),
                            through: entry.day.clone(),
                        },
                    );
                }
            }
        }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Trends {
    pub captures: usize,
    /// Oldest retained observation. Counts may have gaps or cover only one provider.
    pub first: Option<String>,
    pub through: Option<String>,
    pub since: Option<String>,
    pub observed: Observations,
    pub likes: BTreeMap<String, Change>,
    pub stars: BTreeMap<String, Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub earlier_likes: Option<EarlierWeek>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub earlier_stars: Option<EarlierWeek>,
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

    fn on_day(&self, day: Date) -> Option<&Daily> {
        let day = day.to_string();
        self.days.iter().find(|entry| entry.day == day)
    }

    // Take a whole week per source, even if its only matches fell or stayed flat.
    fn earlier_week(
        &self,
        counts: fn(&Daily) -> &BTreeMap<String, u32>,
    ) -> Result<Option<EarlierWeek>> {
        for last in self.days.iter().rev().skip(1) {
            let Some(first) = self.on_day(parse_day(&last.day)? - Duration::days(7)) else {
                continue;
            };
            let changes = changes(counts(first), counts(last));
            if !changes.is_empty() {
                return Ok(Some(EarlierWeek {
                    since: first.day.clone(),
                    through: last.day.clone(),
                    changes,
                }));
            }
        }
        Ok(None)
    }

    pub(super) fn trends(&self, now: OffsetDateTime) -> Result<Trends> {
        ensure!(
            self.validate()? <= now + Duration::minutes(10),
            "Future activity snapshot."
        );
        let mut out = Trends {
            captures: self.days.len(),
            first: self.days.first().map(|entry| entry.day.clone()),
            ..Default::default()
        };
        let Some(latest) = self.days.last() else {
            return Ok(out);
        };
        for entry in &self.days {
            out.observed.record(entry);
        }
        out.through = Some(latest.day.clone());
        let start = parse_day(&latest.day)? - Duration::days(7);
        if let Some(first) = self.on_day(start) {
            out.since = Some(first.day.clone());
            out.likes = changes(&first.likes, &latest.likes);
            out.stars = changes(&first.stars, &latest.stars);
        }
        if out.likes.is_empty() {
            out.earlier_likes = self.earlier_week(|day| &day.likes)?;
        }
        if out.stars.is_empty() {
            out.earlier_stars = self.earlier_week(|day| &day.stars)?;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn stream(end: u32) -> Activity {
        let first = parse_day("2024-02-23").unwrap();
        let day = |n| (first + Duration::days(i64::from(n) - 1)).to_string();
        Activity {
            schema: 1,
            as_of: format!("{}T23:59:59Z", day(end)),
            days: (1..=end)
                .map(|n| Daily {
                    day: day(n),
                    likes: BTreeMap::from([("A/model".into(), n)]),
                    stars: BTreeMap::from([("B/tool".into(), n + 10)]),
                })
                .collect(),
        }
    }

    fn read(activity: &Activity) -> Result<Value> {
        let now = date("2024-03-04T00:00:00Z")?;
        Ok(serde_json::to_value(activity.trends(now)?)?)
    }

    #[test]
    fn observations_do_not_borrow_days_from_another_project() -> Result<()> {
        let mut activity = stream(4);
        activity.days[0].likes.clear();
        activity.days[3].stars.clear();
        activity.days[2].stars.insert("C/other".into(), 0);
        let observed = &read(&activity)?["observed"];
        assert_eq!(
            observed["likes"]["A/model"],
            json!({"first":"2024-02-24","through":"2024-02-26"})
        );
        assert_eq!(
            observed["stars"]["B/tool"],
            json!({"first":"2024-02-23","through":"2024-02-25"})
        );
        assert_eq!(
            observed["stars"]["C/other"],
            json!({"first":"2024-02-25","through":"2024-02-25"})
        );
        Ok(())
    }

    #[test]
    fn the_first_observation_is_not_inferred_from_the_capture_count() -> Result<()> {
        let mut activity = stream(5);
        activity.days.drain(1..4);
        let trends = read(&activity)?;
        assert_eq!(trends["captures"], 2);
        assert_eq!(trends["first"], "2024-02-23");
        assert_eq!(trends["through"], "2024-02-27");
        assert!(trends["since"].is_null());
        assert_eq!(trends["likes"], json!({}));
        assert_eq!(trends["stars"], json!({}));
        activity.days.remove(0);
        assert_eq!(read(&activity)?["first"], "2024-02-27");
        Ok(())
    }

    #[test]
    fn missing_likes_on_day_nine_keep_the_latest_stars() -> Result<()> {
        let mut activity = stream(9);
        activity.days[8].likes.clear();
        assert_eq!(
            read(&activity)?,
            json!({
                "captures": 9, "first": "2024-02-23", "since": "2024-02-24", "through": "2024-03-02",
                "observed": {
                    "likes": {"A/model":{"first":"2024-02-23","through":"2024-03-01"}},
                    "stars": {"B/tool":{"first":"2024-02-23","through":"2024-03-02"}}
                },
                "likes": {}, "stars": {"B/tool": {"from": 12, "to": 19}},
                "earlierLikes": {"since": "2024-02-23", "through": "2024-03-01",
                    "changes": {"A/model": {"from": 1, "to": 8}}}
            })
        );
        Ok(())
    }

    #[test]
    fn gaps_cannot_turn_six_or_eight_utc_days_into_a_week() -> Result<()> {
        let mut activity = stream(9);
        activity.days.remove(1);
        let trends = read(&activity)?;
        assert_eq!(trends["through"], "2024-03-02");
        assert!(trends["since"].is_null());
        for metric in ["earlierLikes", "earlierStars"] {
            assert_eq!(trends[metric]["since"], "2024-02-23");
            assert_eq!(trends[metric]["through"], "2024-03-01");
        }
        activity.days.remove(0);
        let trends = read(&activity)?;
        assert!(trends.get("earlierLikes").is_none() && trends.get("earlierStars").is_none());
        Ok(())
    }

    #[test]
    fn disjoint_sources_choose_independent_weeks_without_mixing_ids() -> Result<()> {
        let mut activity = stream(10);
        activity.days[9].likes = BTreeMap::from([("C/new".into(), 7)]);
        activity.days[9].stars.clear();
        activity.days[8].likes = BTreeMap::from([("D/other".into(), 8)]);
        activity.days[8].stars.insert("B/tool".into(), 10);
        activity.days[0].stars.insert("E/past".into(), 1);
        activity.days[7].stars.insert("E/past".into(), 9);
        let trends = read(&activity)?;
        assert_eq!(trends["since"], "2024-02-25");
        assert_eq!(trends["likes"], json!({}));
        assert_eq!(trends["stars"], json!({}));
        assert_eq!(trends["earlierLikes"]["through"], "2024-03-01");
        assert_eq!(
            trends["earlierStars"],
            json!({
                "since": "2024-02-24", "through": "2024-03-02",
                "changes": {"B/tool": {"from": 12, "to": 10}}
            })
        );
        activity.days.remove(0);
        assert!(read(&activity)?.get("earlierLikes").is_none());
        Ok(())
    }

    #[test]
    fn flat_or_falling_counts_supersede_older_gains() -> Result<()> {
        let mut activity = stream(9);
        activity.days[8].likes.insert("A/model".into(), 2);
        activity.days[8].stars.insert("B/tool".into(), 0);
        let trends = read(&activity)?;
        assert_eq!(trends["likes"]["A/model"], json!({"from": 2, "to": 2}));
        assert_eq!(trends["stars"]["B/tool"], json!({"from": 12, "to": 0}));
        assert!(trends.get("earlierLikes").is_none() && trends.get("earlierStars").is_none());
        Ok(())
    }

    #[test]
    fn invalid_history_is_rejected_before_looking_back() {
        let mut activity = stream(9);
        activity.days[8].likes.clear();
        activity.days[3].day = "2024-02-30".into();
        assert!(read(&activity).is_err());
        activity.days.clear();
        assert!(read(&activity).is_err());
    }
}
