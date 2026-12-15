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
    let prompt = count(&t["prompt_n"])?;
    let output = count(&t["predicted_n"])?;
    let prefill = rate(&t["prompt_per_second"])?;
    let decode = rate(&t["predicted_per_second"])?;
    // The first token belongs to prefill. A one-token generation has no
    // decode steps and legitimately reports 0 tokens/s in b13171.
    ensure!(
        output > 0 && (output == 1 || decode > 0.0) && (prompt == 0 || prefill > 0.0),
        "The runtime reported inconsistent timings."
    );
    let tools = calls.into_values().map(|c| {
        json!({"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.args}})
    }).collect();
    Ok(Response {
        text,
        reasoning,
        tools: Value::Array(tools),
        prompt,
        output,
        prefill,
        decode,
        first_ms: first_ms.context("The local runtime returned an empty reply.")?,
        finish: finish.context(ENDED)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn frame(v: Value) -> String {
        format!("data: {v}\r\n\r\n")
    }

    fn delta(d: Value) -> String {
        frame(json!({"choices":[{"index":0, "delta":d}]}))
    }

    fn timings() -> Value {
        json!({"prompt_n":11,"predicted_n":9,"prompt_per_second":50.2,
            "predicted_per_second":7.1, "cache_n":23})
    }

    #[test]
    fn partial_load_is_only_what_the_runtime_measured() {
        let mut body = String::new();
        for x in [-1.0, 0.0, 0.45, 0.45, 1.2] {
            body += &frame(json!({"model":"x", "event":"status_change",
                "data":{"status":"loading","progress":{"value":x,"current":"text_model"}}}));
        }
        body += &frame(json!({"model":"x","data":{"status":"loaded"}}));
        let events = RefCell::new(Vec::new());
        loading(body.as_bytes(), "x", &|v| events.borrow_mut().push(v)).unwrap();
        assert_eq!(events.into_inner(), [Event::Load(0.0), Event::Load(0.45)]);
        assert!(loading(body.as_bytes(), "wrong", &|_| panic!()).is_err());
    }

    #[test]
    fn stream_joins_interleaved_tool_calls_unicode_and_thoughts() {
        let mut body = String::from(
            ": keepalive\n\ndata: {\"choices\":\ndata: [{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
        );
        body += &delta(json!({"reasoning_content":"plan"}));
        body += &delta(json!({"content":"کافی"}));
        body += &delta(
            json!({"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"wea"}}]}),
        );
        body += &delta(
            json!({"tool_calls":[{"index":1,"id":"b","function":{"name":"read","arguments":"{}"}}]}),
        );
        body += &delta(
            json!({"tool_calls":[{"index":0,"function":{"name":"ther","arguments":"{\"t\":"}}]}),
        );
        body += &delta(json!({"tool_calls":[{"index":0,"function":{"arguments":"2}"}}]}));
        body += &frame(json!({"choices":[{"finish_reason":"tool_calls","delta":{}}]}));
        body += &frame(json!({"usage":{"prompt_tokens":34}, "choices":[], "timings":timings()}));
        body += "data: [DONE]\n\n";
        let events = RefCell::new(Vec::new());
        let r = completion(body.as_bytes(), Instant::now(), &|e| {
            events.borrow_mut().push(e)
        })
        .unwrap();
        assert_eq!(r.text, "کافی");
        assert_eq!(r.reasoning, "plan");
        assert_eq!(r.finish, "tool_calls");
        assert_eq!(
            (r.prompt, r.output, r.prefill, r.decode),
            (11, 9, 50.2, 7.1)
        );
        assert_eq!(
            r.tools,
            json!([
                {"id":"a","type":"function","function":{"name":"weather","arguments":"{\"t\":2}"}},
                {"id":"b","type":"function","function":{"name":"read","arguments":"{}"}}
            ])
        );
        assert_eq!(
            events.into_inner(),
            [Event::Thinking("plan".into()), Event::Token("کافی".into())]
        );
    }

    #[test]
    fn incomplete_or_corrupt_streams_never_become_measurements() {
        let first = frame(json!({"choices":[{"delta":{"content":"x"}}],"timings":timings()}));
        let done = "data: [DONE]\n\n";
        let finish = frame(json!({"choices":[{"delta":{},"finish_reason":"stop"}]}));
        let usage = frame(json!({"choices":[],"timings":timings()}));
        let valid = format!("{first}{finish}{usage}{done}");
        assert!(completion(valid.as_bytes(), Instant::now(), &|_| ()).is_ok());
        for body in [
            format!("{first}{done}"),
            format!("{first}{finish}{done}"),
            format!("{first}{finish}{usage}"),
            valid.replace("7.1", "-9.0"),
            valid.replace("7.1", "0.0"),
            valid.replace("\"predicted_n\":9", "\"predicted_n\":4294967296"),
            valid.replace("stop", "unsupported"),
            "data: {\"error\":{\"message\":\"secret\"}}\n\n".into(),
            "data: secret\n\n".into(),
            "x".repeat(MAX_EVENT as usize + 1),
        ] {
            let err = completion(body.as_bytes(), Instant::now(), &|_| ()).unwrap_err();
            assert!(!format!("{err:#}").contains("secret"));
        }
    }
}
