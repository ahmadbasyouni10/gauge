//! Only fixed explanations leave the grader, including for malformed replies.
use super::{Task, focused, seal, targets};
use gauge_runner::Response;
use serde::{Deserialize, de::DeserializeOwned};

type Grade = Result<&'static str, &'static str>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Folders {
    color: String,
    count: u32,
    labeled: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cards {
    packs: u32,
    loose: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stock {
    item: String,
    shelf: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenOrders {
    ids: [String; 2],
    units: [u32; 2],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Booking {
    room: String,
    day: String,
    guests: u32,
    projector: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hours {
    branch: u32,
    day: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invoice {
    savings: u32,
    total: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shares {
    per_team: u32,
    leftover: u32,
}

// A Value would silently overwrite duplicate keys. Derived structs check
// duplicates but also accept positional arrays, so require an object first.
fn object<T: DeserializeOwned>(text: &str) -> Result<T, &'static str> {
    const INVALID: &str = "Expected a single JSON object with no other text.";
    if !text.trim_start().starts_with('{') {
        return Err(INVALID);
    }
    serde_json::from_str(text).map_err(|error| {
        if error.is_data() {
            "The JSON fields or their types did not match."
        } else {
            INVALID
        }
    })
}

fn check(matches: bool, yes: &'static str, no: &'static str) -> Grade {
    if matches { Ok(yes) } else { Err(no) }
}

pub(super) fn answer(task: Task, reply: &Response, context: u32) -> Grade {
    if reply.finish == "length" {
        return Err("The reply reached the token limit.");
    }
    if task == Task::SkipLookup
        && reply
            .tools
            .as_array()
            .is_some_and(|calls| !calls.is_empty())
    {
        return Err("The notice gave the opening time. This question needed no tool call.");
    }
    if !matches!(task, Task::Tool | Task::Lookup)
        && (reply.finish != "stop" || !reply.tools.as_array().is_some_and(Vec::is_empty))
    {
        return Err("Expected a direct answer without tool calls.");
    }
    let text = reply.text.trim();
    match task {
        Task::Chat if text == "oak" => Ok("Named the right shelf after another book moved."),
        Task::Chat => Err(shelf_miss(text)),
        Task::Instructions if text == "tea/water" => {
            Ok("Returned both words in the requested order and format.")
        }
        Task::Instructions => Err(word_miss(text)),
        Task::Extract => {
            let packing_note = |fields: Folders| {
                check(
                    fields.color == "green" && fields.count == 17 && !fields.labeled,
                    "All three fields matched the packing note.",
                    "The note lists 17 green folders with no labels.",
                )
            };
            grade_json(&reply.text, packing_note)
        }
        Task::Tool => tool(reply),
        Task::Math => grade_json(&reply.text, totals),
        Task::Recall => {
            let (first, second) = targets(context);
            check(
                text == format!("{}/{}", seal(first), seal(second)),
                "Found both codes in the requested order.",
                "The two codes, order or formatting did not match.",
            )
        }
        Task::OpenOrders => grade_json(&reply.text, |fields: OpenOrders| {
            check(
                fields.ids == ["Q-08", "M-42"] && fields.units == [14, 3],
                "Listed both open orders and their quantities in log order.",
                "The open orders were Q-08 with 14 units, then M-42 with 3.",
            )
        }),
        Task::Correction => grade_json(&reply.text, |fields: Booking| {
            check(
                fields.room == "north"
                    && fields.guests == 9
                    && fields.day == "tuesday"
                    && fields.projector,
                "Updated the room and guest count. Kept the day and projector.",
                "The corrected booking is the north room on Tuesday for 9 guests with a projector.",
            )
        }),
        Task::Lookup => hours(reply),
        Task::SkipLookup => check(
            text == "10:30",
            "Read the Saturday opening time without a tool call.",
            "The notice gives Saturday’s opening time as 10:30. Only the time was needed.",
        ),
        Task::Discount => grade_json(&reply.text, discount),
        Task::Budget => grade_json(&reply.text, split_budget),
        Task::LatestBin => check(
            text == focused::latest_bin(context),
            "Found the bin from the item’s last move.",
            "Expected only the bin code from the last move for this item.",
        ),
        Task::Route => check(
            text == focused::assigned_driver(context),
            "Matched the driver to both the route and the day.",
            "Expected only the driver code for the requested route and day.",
        ),
    }
}

// Only complete answers can identify the chosen book or word positions.
// A mention in a refusal or explanation is not a choice.
fn shelf_miss(text: &str) -> &'static str {
    match text.to_ascii_lowercase().as_str() {
        "" => "No answer came back. The atlas stayed on the oak shelf.",
        "oak" => "It used a capital letter. The answer had to be lowercase “oak”.",
        "oak." | "oak!" | "\"oak\"" | "'oak'" | "`oak`" => {
            "It added punctuation. The answer had to be just “oak”."
        }
        "oak shelf" | "the oak shelf" | "the oak shelf." => {
            "It named the right shelf but added words. Only “oak” was requested."
        }
        "maple" | "maple." | "maple shelf" => {
            "It named the dictionary’s new shelf. The atlas stayed on the oak shelf."
        }
        "pine" | "pine." | "pine shelf" => {
            "It named the dictionary’s old shelf. The atlas stayed on the oak shelf."
        }
        _ => "The reply didn’t match the required one-word answer, “oak”.",
    }
}

fn word_miss(text: &str) -> &'static str {
    let lower = text.to_ascii_lowercase();
    let pair = lower
        .split_once(['/', ','])
        .map(|(a, b)| (a.trim(), b.trim()));
    match pair {
        None if text.is_empty() => "No answer came back. Expected “tea/water”.",
        Some(("bread", "water")) if lower.contains(',') => {
            "It chose the first word instead of the second and used a comma. Expected “tea/water”."
        }
        Some(("bread", "water")) => {
            "It chose the first word instead of the second. Expected “tea/water”."
        }
        Some(("rice", "water")) => {
            "It chose the third word instead of the second. Expected “tea/water”."
        }
        Some(("tea", "bread")) => {
            "It chose the first word instead of the fourth. Expected “tea/water”."
        }
        Some(("tea", "rice")) => {
            "It chose the third word instead of the fourth. Expected “tea/water”."
        }
        Some(("water", "tea")) => "It reversed the two words. Expected “tea/water”.",
        Some(("tea", "water")) if lower.contains(',') => {
            "It joined the right words with a comma. Expected “tea/water”."
        }
        Some(("tea", "water")) if lower == text => "It added spaces. Expected “tea/water”.",
        Some(("tea", "water")) if lower == "tea/water" => {
            "It used capital letters. Expected “tea/water”."
        }
        Some(("tea", "water")) => "It used capital letters and spaces. Expected “tea/water”.",
        _ => "The reply didn’t match “tea/water”. The second and fourth words needed a slash.",
    }
}

// A complete fenced answer can explain a failure, never earn a pass.
fn fenced_object<T: DeserializeOwned>(text: &str) -> Option<T> {
    let (start, rest) = text.trim().split_once('\n')?;
    let (body, end) = rest.rsplit_once('\n')?;
    match (start.trim_end(), end.trim_start()) {
        ("```" | "```json", "```") | ("~~~" | "~~~json", "~~~") => object(body).ok(),
        _ => None,
    }
}

fn grade_json<T: DeserializeOwned>(text: &str, grade: impl FnOnce(T) -> Grade) -> Grade {
    match object(text) {
        Ok(fields) => grade(fields),
        Err(reason) => match fenced_object(text).map(grade) {
            Some(Ok(_)) => Err("The values were right. The JSON was inside a code block."),
            Some(Err(_)) => Err("The values did not match. The JSON was also inside a code block."),
            None => Err(reason),
        },
    }
}

fn totals(fields: Cards) -> Grade {
    let cards = 7 * 14 - 13;
    match (fields.packs == cards / 8, fields.loose == cards % 8) {
        (true, true) => Ok("Counted the full packs and leftover cards correctly."),
        (false, true) => Err("The pack count was wrong. Expected 10 full packs and 5 loose cards."),
        (true, false) => {
            Err("The loose card count was wrong. Expected 10 full packs and 5 loose cards.")
        }
        (false, false) => Err(
            "Both counts were wrong. The 85 undamaged cards make 10 packs of 8 with 5 left over.",
        ),
    }
}

fn discount(fields: Invoice) -> Grade {
    let subtotal = 3 * 240 + 2 * 90;
    let savings = subtotal * 15 / 100;
    let total = subtotal - savings + 125;
    match (fields.savings == savings, fields.total == total) {
        (true, true) => Ok("Applied the discount before adding shipping."),
        (true, false) => {
            Err("The discount was right. Adding shipping brings the total to 890 cents.")
        }
        (false, true) => {
            Err("The total was right. The discount is 15% of 900 cents, or 135 cents.")
        }
        (false, false) => {
            Err("The discount saves 135 cents. With shipping, the total is 890 cents.")
        }
    }
}

fn split_budget(fields: Shares) -> Grade {
    let remaining = 2500 - 365 - 3 * 120;
    match (
        fields.per_team == remaining / 8,
        fields.leftover == remaining % 8,
    ) {
        (true, true) => Ok("Split the remaining budget evenly and counted the spare cents."),
        (true, false) => Err("Each team’s share was right. There are 7 cents left over."),
        (false, true) => Err("The remainder was right. Each team gets 221 cents."),
        (false, false) => {
            Err("After expenses, 1775 cents gives each team 221 cents with 7 left over.")
        }
    }
}

fn arguments<'a>(
    reply: &'a Response,
    name: &str,
    message: &'static str,
    incomplete: &'static str,
) -> Result<&'a serde_json::Value, &'static str> {
    let call = match reply.tools.as_array().map(Vec::as_slice) {
        Some([call]) => call,
        Some([]) if !reply.text.trim().is_empty() => return Err(message),
        _ => return Err("Expected exactly one tool call."),
    };
    let function = &call["function"];
    if reply.finish != "tool_calls"
        || call.as_object().is_none_or(|fields| fields.len() != 3)
        || function.as_object().is_none_or(|fields| fields.len() != 2)
        || call["type"] != "function"
        || call["id"].as_str().is_none_or(|s| s.trim().is_empty())
        || function["name"] != name
    {
        return Err(incomplete);
    }
    if !reply.text.trim().is_empty() {
        return Err("The tool call included an extra message.");
    }
    Ok(&function["arguments"])
}

fn tool(reply: &Response) -> Grade {
    let args = arguments(
        reply,
        "check_stock",
        "It returned a message instead of calling the stock tool.",
        "Expected a complete call to the stock tool.",
    )?;
    let invalid = "The stock tool arguments did not match the required format.";
    let raw = args.as_str().ok_or(invalid)?;
    let fields: Stock = object(raw).map_err(|_| invalid)?;
    check(
        fields.item == "pencils" && fields.shelf == 27,
        "Requested the right item and shelf. Nothing was executed.",
        "The call should ask for pencils on shelf 27.",
    )
}

fn hours(reply: &Response) -> Grade {
    let args = arguments(
        reply,
        "branch_hours",
        "It returned a message instead of requesting the opening hours.",
        "Expected a complete call to the opening hours tool.",
    )?;
    let invalid = "Expected a branch number and day name in the opening hours call.";
    let raw = args.as_str().ok_or(invalid)?;
    let fields: Hours = object(raw).map_err(|_| invalid)?;
    check(
        fields.branch == 14 && fields.day == "saturday",
        "Requested hours for the right branch and day. Nothing was executed.",
        "The call should request branch 14 and the lowercase day name “saturday”.",
    )
}
