//! Only the pinned llama-server's event streams are accepted. Never surface an
//! HTTP body or a JSON decoding error: either one may contain prompt text.
use crate::{Arrivals, Event, Response};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read},
    time::Instant,
};

const MAX_EVENT: u64 = 1024 * 1024;
const MAX_BODY: u64 = 32 * 1024 * 1024;
/// The writing test requests at most 128 tokens. A chat stream can emit
/// multiple deltas per token. Discard an oversized trace, never the answer.
pub const MAX_ARRIVALS: usize = 512;
const BAD_EVENT: &str = "The local runtime sent an invalid event.";
const ENDED: &str = "The local runtime stopped before finishing its reply.";

/// The process or its connection went away, whatever it was doing.
#[derive(Debug)]
pub(super) struct Stopped(pub &'static str);

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Stopped {}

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
                .map_err(|_| Stopped(ENDED))?;
            ensure!(n > 0, Stopped(ENDED));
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
    typed: bool,
    malformed: bool,
}

impl Call {
    fn append(&mut self, tool: &Value) -> Result<()> {
        let fields = tool.as_object().context(BAD_EVENT)?;
        self.malformed |= fields
            .keys()
            .any(|k| !matches!(k.as_str(), "index" | "id" | "type" | "function"));
        let function = &tool["function"];
        if !function.is_null() {
            self.malformed |= function.as_object().is_none_or(|f| {
                f.keys()
                    .any(|k| !matches!(k.as_str(), "name" | "arguments"))
            });
        }
        ensure!(
            tool["type"].is_null() || tool["type"] == "function",
            "{BAD_EVENT}"
        );
        self.typed |= tool["type"] == "function";

        // b13171 can resend the same ID with a longer name as it parses.
        // Names without a repeated header and argument strings are fragments.
        let id = part(&tool["id"])?;
        let name = part(&function["name"])?;
        if !id.is_empty() {
            if self.id.is_empty() {
                self.id.push_str(id);
            } else if self.id != id {
                self.malformed = true;
            } else if name.starts_with(&self.name) {
                self.name.clear();
            }
        }
        self.name.push_str(name);
        self.args.push_str(part(&function["arguments"])?);
        Ok(())
    }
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

struct PendingArrivals {
    deltas: Vec<Instant>,
    tokens: Option<Vec<Instant>>,
}

impl PendingArrivals {
    fn new() -> Self {
        Self {
            deltas: Vec::with_capacity(128),
            tokens: Some(Vec::with_capacity(128)),
        }
    }

    fn receive(&mut self, at: Instant, delta: bool, predicted: Option<u64>) -> bool {
        if delta {
            if self.deltas.len() == MAX_ARRIVALS {
                return false;
            }
            self.deltas.push(at);
        }
        if let (Some(tokens), Some(n)) = (&mut self.tokens, predicted) {
            if tokens.len() < MAX_ARRIVALS && n == tokens.len() as u64 + 1 {
                tokens.push(at);
            } else {
                self.tokens = None;
            }
        }
        true
    }
}

pub(super) fn completion(
    reader: impl Read,
    start: Instant,
    timed: bool,
    send: &dyn Fn(Event),
) -> Result<Response> {
    let mut events = Events::new(reader);
    let mut text = String::new();
    let mut reasoning = String::new();
    let mut first_ms = None;
    let mut arrivals = timed.then(PendingArrivals::new);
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
            let generated = !words.is_empty() || !thought.is_empty() || !tools.is_empty();
            if (generated && first_ms.is_none()) || arrivals.is_some() {
                let at = Instant::now();
                if generated {
                    first_ms.get_or_insert_with(|| at.duration_since(start).as_millis() as u64);
                }
                // A final timing summary by itself cannot locate a token.
                if let Some(times) = &mut arrivals {
                    let n = v["timings"]["predicted_n"]
                        .as_u64()
                        .filter(|_| choice["finish_reason"].is_null());
                    if !times.receive(at, generated, n) {
                        arrivals = None;
                    }
                }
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
                calls.entry(index).or_default().append(tool)?;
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
    // The HTTP worker has read [DONE]. The session thread can still be
    // draining queued events, so returning from Server::stream is later.
    let mut arrivals = arrivals.map(|times| Arrivals {
        request: start,
        finished: Instant::now(),
        deltas: times.deltas,
        tokens: times.tokens,
    });
    let t = timings.context("The local runtime did not report final timings.")?;
    let prompt = count(&t["prompt_n"])?;
    let output = count(&t["predicted_n"])?;
    let prefill = rate(&t["prompt_per_second"])?;
    let decode = rate(&t["predicted_per_second"])?;
    if let Some(times) = &mut arrivals {
        times.tokens = times.tokens.take().filter(|t| t.len() == output as usize);
    }
    // The first token belongs to prefill. A one-token generation has no
    // decode steps and legitimately reports 0 tokens/s in b13171.
    ensure!(
        output > 0 && (output == 1 || decode > 0.0) && (prompt == 0 || prefill > 0.0),
        "The runtime reported inconsistent timings."
    );
    let tools = calls.into_iter().enumerate().map(|(position, (index, c))| {
        // Retain a failed attempt for the grader. Dropping it could turn a
        // malformed call into a valid direct answer or a single valid call.
        if c.malformed || !c.typed || index as usize != position {
            return Value::Null;
        }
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
        arrivals,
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
            json!({"tool_calls":[{"index":1,"id":"b","type":"function","function":{"name":"read","arguments":"{}"}}]}),
        );
        body += &delta(
            json!({"tool_calls":[{"index":0,"function":{"name":"ther","arguments":"{\"t\":"}}]}),
        );
        body += &delta(json!({"tool_calls":[{"index":0,"function":{"arguments":"2}"}}]}));
        body += &frame(json!({"choices":[{"finish_reason":"tool_calls","delta":{}}]}));
        body += &frame(json!({"usage":{"prompt_tokens":34}, "choices":[], "timings":timings()}));
        body += "data: [DONE]\n\n";
        let events = RefCell::new(Vec::new());
        let r = completion(body.as_bytes(), Instant::now(), false, &|e| {
            events.borrow_mut().push(e)
        })
        .unwrap();
        assert_eq!(r.text, "کافی");
        assert_eq!(r.reasoning, "plan");
        assert_eq!(r.finish, "tool_calls");
        assert!(r.arrivals.is_none());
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
    fn streamed_tool_checks_keep_the_actual_call_shape() {
        let tools = |fragments: &[Value]| {
            let mut body = String::new();
            for fragment in fragments {
                body += &delta(json!({"tool_calls":[fragment]}));
            }
            body += &frame(json!({"choices":[{"finish_reason":"tool_calls","delta":{}}]}));
            body += &frame(json!({"choices":[], "timings":timings()}));
            body += "data: [DONE]\n\n";
            completion(body.as_bytes(), Instant::now(), false, &|_| panic!())
                .unwrap()
                .tools
        };
        let header = json!({"index":0,"type":"function","id":"a","function":{"name":"check"}});
        let name = json!({"index":0,"type":"function","id":"a","function":{"name":"check_stock"}});
        let first = json!({"index":0,"function":{"arguments":"{\"item\":\"pencils\","}});
        let last = json!({"index":0,"function":{"arguments":"\"shelf\":27}"}});
        let expected = json!([{"id":"a","type":"function","function":{
            "name":"check_stock","arguments":r#"{"item":"pencils","shelf":27}"#
        }}]);
        let mut valid = [header, name, first, last];
        assert_eq!(tools(&valid), expected);
        valid[1] = json!({"index":0,"function":{"name":"_stock"}});
        assert_eq!(tools(&valid), expected);

        // The check rejects [null]. An empty array would hide a tool attempt.
        for (i, key, value) in [
            (0, "extra", json!(null)),
            (1, "id", json!("other")),
            (2, "internal", json!("private")),
        ] {
            let mut bad = valid.clone();
            bad[i][key] = value;
            assert_eq!(tools(&bad), json!([null]));
        }
        let mut extra = valid.clone();
        extra[2]["function"]["extra"] = Value::Null;
        assert_eq!(tools(&extra), json!([null]));
        let mut untyped = valid.clone();
        untyped[0].as_object_mut().unwrap().remove("type");
        assert_eq!(tools(&untyped), json!([null]));
        for fragment in &mut valid {
            fragment["index"] = json!(1);
        }
        assert_eq!(tools(&valid), json!([null]));
    }

    #[test]
    fn token_arrivals_require_every_counter_and_never_use_the_summary() {
        let timed = |numbers: &[u32]| {
            let mut body = delta(json!({"role":"assistant"}));
            for n in numbers {
                body += &frame(json!({
                    "choices":[{"delta":{"content":"chunk"}}],
                    "timings":{"predicted_n":n, "predicted_per_second":999.}
                }));
            }
            let mut final_stats = timings();
            final_stats["predicted_n"] = json!(3);
            body += &frame(json!({"choices":[{"delta":{},"finish_reason":"length"}]}));
            body += &frame(json!({"choices":[], "timings":final_stats}));
            body += "data: [DONE]\n\n";
            let response = completion(body.as_bytes(), Instant::now(), true, &|_| ()).unwrap();
            assert_eq!(response.decode, 7.1);
            response.arrivals
        };
        let times = timed(&[1, 2, 3]).unwrap();
        assert_eq!(times.tokens.as_ref(), Some(&times.deltas));
        assert_eq!(times.deltas.len(), 3);
        assert!(times.deltas.is_sorted() && times.deltas[0] >= times.request);
        assert!(times.deltas[2] <= times.finished);
        for counters in [&[1, 3][..], &[1, 1, 3], &[1, 2], &[1, 2, 3, 4]] {
            let times = timed(counters).unwrap();
            assert!(times.tokens.is_none());
            assert_eq!(times.deltas.len(), counters.len());
        }
        assert!(timed(&[1; MAX_ARRIVALS + 1]).is_none());
    }

    #[test]
    fn incomplete_or_corrupt_streams_never_become_measurements() {
        let first = frame(json!({"choices":[{"delta":{"content":"x"}}],"timings":timings()}));
        let done = "data: [DONE]\n\n";
        let finish = frame(json!({"choices":[{"delta":{},"finish_reason":"stop"}]}));
        let usage = frame(json!({"choices":[],"timings":timings()}));
        let valid = format!("{first}{finish}{usage}{done}");
        let last_output = std::cell::Cell::new(None);
        let response = completion(valid.as_bytes(), Instant::now(), true, &|_| {
            last_output.set(Some(Instant::now()))
        })
        .unwrap();
        let times = response.arrivals.unwrap();
        assert!(times.deltas[0] <= last_output.get().unwrap());
        assert!(last_output.get().unwrap() <= times.finished);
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
            let err = completion(body.as_bytes(), Instant::now(), true, &|_| ()).unwrap_err();
            assert!(!format!("{err:#}").contains("secret"));
        }
    }
}
