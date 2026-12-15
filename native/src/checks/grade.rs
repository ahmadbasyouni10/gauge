//! Only fixed explanations leave the grader, including for malformed replies.
use super::{Task, seal, targets};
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
    if task != Task::Tool
        && (reply.finish != "stop" || !reply.tools.as_array().is_some_and(Vec::is_empty))
    {
        return Err("Expected a direct answer without tool calls.");
    }
    let text = reply.text.trim();
    match task {
        Task::Chat => check(
            text == "oak",
            "Named the right shelf after another book moved.",
            "The atlas stayed on the oak shelf. The answer should be “oak”.",
        ),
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
    }
}

fn word_miss(text: &str) -> &'static str {
    let lower = text.to_ascii_lowercase();
    let pair = lower.split_once('/').map(|(a, b)| (a.trim(), b.trim()));
    match pair {
        Some(("tea", "bread")) => {
            "It chose the first word instead of the fourth. Expected “tea/water”."
        }
        Some(("tea", "rice")) => {
            "It chose the third word instead of the fourth. Expected “tea/water”."
        }
        Some(("water", "tea")) => "It reversed the two words. Expected “tea/water”.",
        Some(("tea", "water")) if lower == text => "It added spaces. Expected “tea/water”.",
        Some(("tea", "water")) if lower == "tea/water" => {
            "It used capital letters. Expected “tea/water”."
        }
        Some(("tea", "water")) => "It used capital letters and spaces. Expected “tea/water”.",
        _ => "The second and fourth words should read “tea/water”.",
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

fn tool(reply: &Response) -> Grade {
    let call = match reply.tools.as_array().map(Vec::as_slice) {
        Some([call]) => call,
        Some([]) if !reply.text.trim().is_empty() => {
            return Err("It returned a message instead of calling the stock tool.");
        }
        _ => return Err("Expected exactly one tool call."),
    };
    let function = &call["function"];
    if reply.finish != "tool_calls"
        || call.as_object().is_none_or(|fields| fields.len() != 3)
        || function.as_object().is_none_or(|fields| fields.len() != 2)
        || call["type"] != "function"
        || call["id"].as_str().is_none_or(|s| s.trim().is_empty())
        || function["name"] != "check_stock"
    {
        return Err("Expected a complete call to the stock tool.");
    }
    if !reply.text.trim().is_empty() {
        return Err("The tool call included an extra message.");
    }
    let invalid = "The stock tool arguments did not match the required format.";
    let raw = function["arguments"].as_str().ok_or(invalid)?;
    let fields: Stock = object(raw).map_err(|_| invalid)?;
    check(
        fields.item == "pencils" && fields.shelf == 27,
        "Requested the right item and shelf. Nothing was executed.",
        "The call should ask for pencils on shelf 27.",
    )
}
