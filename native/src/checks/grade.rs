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
        Task::Instructions => check(
            text == "tea/water",
            "Returned both words in the requested order and format.",
            "The second and fourth words should read “tea/water”.",
        ),
        Task::Extract => {
            let fields: Folders = object(&reply.text)?;
            check(
                fields.color == "green" && fields.count == 17 && !fields.labeled,
                "All three fields matched the packing note.",
                "The note lists 17 green folders with no labels.",
            )
        }
        Task::Tool => tool(reply),
        Task::Math => {
            let fields: Cards = object(&reply.text)?;
            let cards = 7 * 14 - 13;
            check(
                fields.packs == cards / 8 && fields.loose == cards % 8,
                "Counted the full packs and leftover cards correctly.",
                "The 85 undamaged cards make 10 packs of 8 with 5 left over.",
            )
        }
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

fn tool(reply: &Response) -> Grade {
    let Some([call]) = reply.tools.as_array().map(Vec::as_slice) else {
        return Err("Expected exactly one tool call.");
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
