//! Three independent checks per job. Reuse the chat question itself, including its limit.
use super::{SUITE, Task, rows, seal, user};
use serde_json::{Value, json};
use std::fmt::Write;

type Suite = [(Task, &'static str, u32); 3];

pub(super) const JSON: Suite = [
    SUITE[2],
    (Task::OpenOrders, "List open orders", 80),
    (Task::Correction, "Apply a correction", 64),
];
pub(super) const TOOLS: Suite = [
    SUITE[3],
    (Task::Lookup, "Choose a lookup", 80),
    (Task::SkipLookup, "Skip an unneeded call", 32),
];
pub(super) const MATH: Suite = [
    SUITE[4],
    (Task::Discount, "Apply a discount", 48),
    (Task::Budget, "Split a budget", 48),
];
pub(super) const RECALL: Suite = [
    SUITE[5],
    (Task::LatestBin, "Find the latest bin", 32),
    (Task::Route, "Match route and day", 32),
];

pub(super) const OPEN_ORDERS: &str = "Order log:\n\
    Q-08 open 14 units\nB-17 cancelled 5 units\nM-42 open 3 units\nA-05 shipped 9 units\n\
    List only open orders in log order. Return only a JSON object with exactly two fields: \
    ids (array of order IDs as strings, copied exactly) and units (array of corresponding \
    quantities as integers).";

pub(super) const CORRECTION: &str = "Booking: west room on Tuesday for 12 guests with a projector.\n\
    Correction: change to the north room for 9 guests. Keep the day and equipment.\n\
    Return only the corrected booking as a JSON object with exactly four fields: \
    room (lowercase string without the word room), day (lowercase string), \
    guests (integer) and projector (boolean).";

pub(super) const HOURS: &str = "Find the opening hours for library branch 14 on Saturday. \
    Call the appropriate tool once. Use a lowercase day name. Do not add a message.";
pub(super) const NOTICE: &str = "The library notice says branch 18 opens at 09:15 on Friday \
    and 10:30 on Saturday. When does it open on Saturday? Use only the notice. \
    Do not call any tools. Reply with only the time in HH:MM format.";

// The model can choose either declaration or answer directly. No function runs.
pub(super) fn library(prompt: &str) -> Value {
    let mut body = user(prompt);
    body["tools"] = json!([
        {"type":"function", "function":{
            "name":"find_book", "description":"Check for a book at a library branch.",
            "parameters":{"type":"object", "properties":{
                "branch":{"type":"integer"}, "title":{"type":"string"}
            }, "required":["branch","title"], "additionalProperties":false}
        }},
        {"type":"function", "function":{
            "name":"branch_hours", "description":"Look up opening hours for a branch and day.",
            "parameters":{"type":"object", "properties":{
                "branch":{"type":"integer"}, "day":{"type":"string"}
            }, "required":["branch","day"], "additionalProperties":false}
        }}
    ]);
    body["tool_choice"] = json!("auto");
    body
}

pub(super) const DISCOUNT: &str = "An order has 3 notebooks at 240 cents each and 2 folders \
    at 90 cents each. Take 15% off the items, then add 125 cents for shipping. Return only \
    a JSON object with exactly two integer fields in cents: savings (the discount) and \
    total (the final amount due).";

pub(super) const BUDGET: &str = "A club has 2500 cents. Pay 365 cents for a room and 3 fares \
    of 120 cents each. Split the rest equally among 8 teams, giving each as many whole \
    cents as possible. Return only a JSON object with exactly two integer fields: \
    per_team (cents for each team) and leftover (cents left after the split).";

// The same items move again halfway through the log. The requested item's
// last move is near the middle, well before the most recent entries.
fn item(index: u32, count: u32) -> u32 {
    // The stride is coprime to 1000, so these four-digit IDs stay distinct
    // within each half of the log without appearing in numeric order.
    let position = index % (count / 2);
    3000 + position * 53 % 1000
}

fn latest_move(count: u32) -> u32 {
    count / 2 + count / 16
}

fn bin(index: u32) -> String {
    seal(30_000 + index)
}

pub(super) fn latest_bin(context: u32) -> String {
    bin(latest_move(rows(context)))
}

pub(super) fn moves(context: u32) -> String {
    let count = rows(context);
    let mut text = String::from("Stock moves, oldest first\nItem | Bin\n");
    for i in 0..count {
        writeln!(text, "{} | {}", item(i, count), bin(i)).unwrap();
    }
    write!(
        text,
        "Which bin currently holds item {}? Reply with only its latest bin code exactly as shown.",
        item(latest_move(count), count)
    )
    .unwrap();
    text
}

// Three route digits, three day letters, six hex digits, separators and newline.
pub(super) fn roster_rows(context: u32) -> u32 {
    ((context - 512) / 19).min(1024)
}

fn assignment(index: u32, count: u32) -> (u32, &'static str) {
    const DAYS: [&str; 7] = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
    // Each pass through the routes advances the day. Both columns repeat,
    // but a given route and day occur together exactly once.
    let routes = count.div_ceil(7);
    let route = index % routes;
    let day = (route + index / routes) % 7;
    (100 + route * 37 % 900, DAYS[day as usize])
}

fn driver(index: u32) -> String {
    seal(40_000 + index)
}

pub(super) fn assigned_driver(context: u32) -> String {
    driver(roster_rows(context) / 10)
}

pub(super) fn roster(context: u32) -> String {
    let count = roster_rows(context);
    let mut text = String::from("Route | Day | Driver code\n");
    for i in 0..count {
        let (route, day) = assignment(i, count);
        writeln!(text, "{route} | {day} | {}", driver(i)).unwrap();
    }
    let (route, day) = assignment(count / 10, count);
    write!(
        text,
        "Who drives route {route} on {day}? Reply with only the driver's code exactly as shown."
    )
    .unwrap();
    text
}
