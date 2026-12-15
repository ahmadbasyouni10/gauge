//! Only the pinned llama-server's event streams are accepted. Never surface an
//! HTTP body or a JSON decoding error: either one may contain prompt text.
use crate::{Event, Response};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read},
    time::Instant,
};

const MAX_EVENT: u64 = 1024 * 1024;
const MAX_BODY: u64 = 32 * 1024 * 1024;
const BAD_EVENT: &str = "The local runtime sent an invalid event.";
const ENDED: &str = "The local runtime stopped before finishing its reply.";

// SSE events may span lines, HTTP chunk boundaries and multibyte characters.
// Bound the entire body and each individual event, including comment lines.
struct Events<R>(BufReader<std::io::Take<R>>);

impl<R: Read> Events<R> {
    fn new(reader: R) -> Self {
        Self(BufReader::new(reader.take(MAX_BODY)))
    }

    fn next(&mut self) -> Result<Option<Value>> {
        let mut data = String::new();
        let mut line = String::new();
        let mut left = MAX_EVENT;
        loop {
            line.clear();
            let n = (&mut self.0)
                .take(left)
                .read_line(&mut line)
                .map_err(|_| anyhow!(ENDED))?;
            ensure!(n > 0, "{ENDED}");
            left -= n as u64;
            ensure!(left > 0, "A runtime event exceeded the size limit.");
            let field = line.trim_end_matches(['\r', '\n']);
            if let Some(value) = field.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                data.push_str(value.strip_prefix(' ').unwrap_or(value));
            } else if field.is_empty() && !data.is_empty() {
                break;
            }
        }
        if data.trim() == "[DONE]" {
            return Ok(None);
        }
        let v: Value = serde_json::from_str(&data).map_err(|_| anyhow!(BAD_EVENT))?;
        ensure!(v.is_object(), "{BAD_EVENT}");
        ensure!(
            v["error"].is_null(),
            "The local runtime rejected this request."
        );
        Ok(Some(v))
    }
}

pub(super) fn loading(reader: impl Read, alias: &str, send: &dyn Fn(Event)) -> Result<()> {
    let mut events = Events::new(reader);
    let mut last = None;
    while let Some(v) = events.next()? {
        ensure!(v["model"] == alias, "Could not verify the local model.");
        let data = &v["data"];
        match data["status"].as_str() {
            Some("loaded") => return Ok(()),
            Some("loading") => {
                let stage = &data["progress"];
                if stage["current"] == "text_model"
                    && let Some(x) = stage["value"].as_f64()
                    && (0.0..=1.0).contains(&x)
                    && last != Some(x)
                {
                    last = Some(x);
                    send(Event::Load(x));
                }
            }
            Some("unloaded") => bail!("The local runtime could not load this model."),
            _ => bail!("The local runtime sent an unexpected model status."),
        }
    }
    bail!(ENDED)
}

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    args: String,
}

fn part(v: &Value) -> Result<&str> {
    match v {
        Value::Null => Ok(""),
        Value::String(s) => Ok(s),
        _ => bail!(BAD_EVENT),
    }
}

fn count(v: &Value) -> Result<u32> {
    v.as_u64()
        .and_then(|n| n.try_into().ok())
        .context(BAD_EVENT)
}

fn rate(v: &Value) -> Result<f64> {
    v.as_f64()
        .filter(|x| x.is_finite() && *x >= 0.0)
        .context("Missing runtime speed measurement.")
}

pub(super) fn completion(
    reader: impl Read,
    start: Instant,
    send: &dyn Fn(Event),
) -> Result<Response> {
    let mut events = Events::new(reader);
    let mut text = String::new();
    let mut reasoning = String::new();
    let mut first_ms = None;
    let mut calls = BTreeMap::<u32, Call>::new();
    let mut finish = None;
    let mut timings = None;
    while let Some(mut v) = events.next()? {
        let choices = v["choices"].as_array().context(BAD_EVENT)?;
        if !choices.is_empty() {
            ensure!(choices.len() == 1 && finish.is_none(), "{BAD_EVENT}");
            let choice = &choices[0];
            ensure!(
                choice["index"].is_null() || choice["index"] == 0,
                "{BAD_EVENT}"
            );
            let delta = &choice["delta"];
            let words = part(&delta["content"])?;
            let thought = part(&delta["reasoning_content"])?;
            let tools = match &delta["tool_calls"] {
                Value::Null => &[][..],
                Value::Array(values) => values.as_slice(),
                _ => bail!(BAD_EVENT),
            };
            if !words.is_empty() || !thought.is_empty() || !tools.is_empty() {
                first_ms.get_or_insert_with(|| start.elapsed().as_millis() as u64);
            }
            if !thought.is_empty() {
                reasoning.push_str(thought);
                send(Event::Thinking(thought.into()));
            }
            if !words.is_empty() {
                text.push_str(words);
                send(Event::Token(words.into()));
            }
            for tool in tools {
                let index = count(&tool["index"])?;
                ensure!(index < 128, "Too many tool calls in the reply.");
                ensure!(
                    tool["type"].is_null() || tool["type"] == "function",
                    "{BAD_EVENT}"
                );
                let call = calls.entry(index).or_default();
                call.id.push_str(part(&tool["id"])?);
                call.name.push_str(part(&tool["function"]["name"])?);
                call.args.push_str(part(&tool["function"]["arguments"])?);
            }
            if !choice["finish_reason"].is_null() {
                let reason = part(&choice["finish_reason"])?;
                ensure!(
                    matches!(reason, "stop" | "length" | "tool_calls"),
                    "{BAD_EVENT}"
                );
                finish = Some(reason.to_owned());
            }
        }
        // b13171 puts timings in the final usage-only frame when include_usage
        // is set. Never mistake an intermediate per-token rate for the result.
        if finish.is_some() && !v["timings"].is_null() {
            ensure!(timings.is_none(), "{BAD_EVENT}");
            timings = Some(v["timings"].take());
        }
    }
    let t = timings.context("The local runtime did not report final timings.")?;
    let tools = calls.into_values().map(|c| {
        json!({"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.args}})
    }).collect();
    Ok(Response {
        text,
        reasoning,
        tools: Value::Array(tools),
        prompt: count(&t["prompt_n"])?,
        output: count(&t["predicted_n"])?,
        prefill: rate(&t["prompt_per_second"])?,
        decode: rate(&t["predicted_per_second"])?,
        first_ms: first_ms.context("The local runtime returned an empty reply.")?,
        finish: finish.context(ENDED)?,
    })
}
