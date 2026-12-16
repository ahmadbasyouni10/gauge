//! An older reader keeps unknown entries opaque. After it saves another
//! response to the same query, a newer reader can recognize both copies.
//! Select a whole observation before allowing a link, estimate or selection.
use super::{Data, Record, Saved, Withdrawals};
use crate::index::date;
use gauge_acquire::Listing;
use std::collections::{HashMap, HashSet};

#[derive(Hash, PartialEq, Eq)]
enum Key<'a> {
    Trending,
    Release(&'a str),
    Latest(&'a str),
    Pin(&'a str, &'a str),
}

fn key(record: &Record) -> Key<'_> {
    match &record.data {
        Data::Projects(_) => Key::Trending,
        Data::Release(r) => Key::Release(&r.repo),
        Data::Files(f) if record.pinned => Key::Pin(&f.repo, &f.revision),
        Data::Files(f) => Key::Latest(&f.repo),
    }
}

fn preserves(candidate: &Record, old: &Record) -> bool {
    if let (Data::Release(new), Data::Release(prior)) = (&candidate.data, &old.data)
        && Listing::GitHubRelease(&new.repo)
            .qwen_code_window()
            .is_some()
        && let (Ok(a), Ok(b)) = (date(&new.published), date(&prior.published))
        && a != b
    {
        // A shorter page can hide the latest CLI behind newer SDK releases.
        return a > b;
    }
    let (Data::Files(new), Data::Files(prior)) = (&candidate.data, &old.data) else {
        return candidate.checked_at >= old.checked_at;
    };
    if new.revision != prior.revision {
        return candidate.checked_at > old.checked_at
            && date(&new.updated).ok() >= date(&prior.updated).ok();
    }
    (prior.architecture.is_none() || new.architecture == prior.architecture)
        && (prior.source.is_none() || new.source == prior.source)
        && (prior.license.is_none() || new.license == prior.license)
        && (!old.aliased || candidate.aliased)
        && old
            .confirmed
            .iter()
            .all(|p| candidate.confirmed.contains(p))
        && new.preserves_files(prior)
}

fn choose(group: &[(usize, &Record)]) -> Option<usize> {
    // A damaged cache can repeat many entries. Eliminate a candidate on
    // each comparison, then check that the survivor covers every copy.
    let mut best = group[0];
    for &other in &group[1..] {
        let recent = |r: &Record| (r.checked_at, r.memory.is_some());
        if !preserves(best.1, other.1)
            || (recent(other.1) > recent(best.1) && preserves(other.1, best.1))
        {
            best = other;
        }
    }
    group
        .iter()
        .all(|&(i, r)| i == best.0 || preserves(best.1, r))
        .then_some(best.0)
}

// Head, pin and verified bytes use separate dates. Even a row about to be
// evicted can disqualify an old offer for that exact revision.
fn withdraw(rows: &mut [Saved], proofs: &mut [Saved]) -> bool {
    let key = |f: &crate::index::hub::HubFiles| (f.repo.clone(), f.revision.clone());
    let mut blocked = HashMap::<_, Withdrawals>::new();
    for r in rows.iter().filter_map(Saved::record) {
        if let Data::Files(files) = &r.data {
            blocked.entry(key(files)).or_default().observe(files);
        }
    }
    let apply = |row: &mut Saved| {
        if let Saved::Current(r) = row
            && let Data::Files(list) = &r.data
            && let Some(retired) = blocked.get(&key(list))
        {
            return r.withdraw(retired);
        }
        false
    };
    for row in rows {
        apply(row);
    }
    let mut changed = false;
    for proof in proofs {
        changed |= apply(proof);
    }
    changed
}

pub(super) fn reconcile(rows: &mut Vec<Saved>, proofs: &mut [Saved]) -> bool {
    let changed = withdraw(rows, proofs);
    let mut by_query = HashMap::<Key<'_>, Vec<(usize, &Record)>>::new();
    for (i, slot) in rows.iter().enumerate() {
        if let Some(r) = slot.record() {
            by_query.entry(key(r)).or_default().push((i, r));
        }
    }
    let mut discard = HashSet::new();
    for group in by_query.into_values().filter(|g| g.len() > 1) {
        // Do not guess between contradictory records. A subsequent online
        // request can establish a new observation in just that slot.
        let winner = choose(&group);
        for (i, _) in group {
            if Some(i) != winner {
                discard.insert(i);
            }
        }
    }
    if !discard.is_empty() {
        let mut i = 0;
        rows.retain(|_| {
            let keep = !discard.contains(&i);
            i += 1;
            keep
        });
    }
    changed
}
