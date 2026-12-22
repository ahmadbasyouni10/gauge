//! This client has no user-configurable address, DNS name, proxy, redirects
//! or alternate transport. Never include transport diagnostics or response
//! bodies in public errors: they can contain credentials and request text.
use crate::{Event, Response, stream};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Value, json};
use std::{
    io::Read,
    time::{Duration, Instant},
};
use ureq::{Agent, Body, http};

pub(super) struct Endpoint {
    pub port: u16,
    pub key: String,
    pub alias: String,
}

pub(super) struct Payload {
    body: Vec<u8>,
    timed: bool,
}

fn client() -> Agent {
    Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(2)))
        .timeout_per_write(Some(Duration::from_secs(10)))
        .timeout_per_read(Some(Duration::from_secs(180)))
        .timeout_global(Some(Duration::from_secs(900)))
        .build()
        .new_agent()
}

fn transport(error: ureq::Error) -> anyhow::Error {
    match error {
        ureq::Error::Timeout(_) => anyhow!("The local runtime timed out."),
        _ => anyhow!(stream::Stopped("Could not reach the local runtime.")),
    }
}

fn events(reply: http::Response<Body>) -> Result<impl Read> {
    match reply.status().as_u16() {
        200 => (),
        400 | 413 | 422 => {
            bail!("The local runtime rejected this request. Check its format and context length.")
        }
        401 | 403 => bail!("The local runtime rejected authentication."),
        503 => bail!("The local runtime is busy."),
        status => bail!("Local runtime request failed (HTTP {status})."),
    }
    ensure!(
        reply
            .headers()
            .get("content-type")
            .and_then(|header| header.to_str().ok())
            .and_then(|mime| mime.split(';').next())
            .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream")),
        "Expected an event stream from the local runtime."
    );
    Ok(reply.into_body().into_reader())
}

impl Endpoint {
    pub fn ready(&self, send: &dyn Fn(Event)) -> Result<()> {
        let url = format!("http://127.0.0.1:{}/models/sse", self.port);
        let agent = client();
        let probe = agent.get(&url).call().map_err(transport)?;
        ensure!(
            probe.status() == 401,
            "The local runtime did not require a private key."
        );
        drop(probe);
        let response = agent
            .get(url)
            .header("Authorization", format!("Bearer {}", self.key))
            .call()
            .map_err(transport)?;
        stream::loading(events(response)?, &self.alias, send)
    }

    pub fn payload(&self, mut request: Value) -> Result<Payload> {
        let messages = request["messages"]
            .as_array()
            .filter(|messages| !messages.is_empty())
            .context("Provide a chat message.")?;
        // llama.cpp can fetch images, video and audio from a supplied URL.
        // This runner accepts text, including assistant tool-call history.
        for msg in messages {
            let text_only = match &msg["content"] {
                Value::String(_) => true,
                Value::Null => msg["role"] == "assistant" && msg["tool_calls"].is_array(),
                Value::Array(parts) => parts
                    .iter()
                    .all(|p| p["type"] == "text" && p["text"].is_string()),
                _ => false,
            };
            ensure!(text_only, "This local session only accepts text messages.");
        }
        request["model"] = json!(self.alias);
        request["stream"] = json!(true);
        request["stream_options"] = json!({"include_usage": true});
        let timed = request["timings_per_token"] == true;
        request["timings_per_token"] = json!(timed);
        request["n"] = json!(1);
        let bytes =
            serde_json::to_vec(&request).map_err(|_| anyhow!("Invalid local model request."))?;
        ensure!(bytes.len() <= 8 * 1024 * 1024, "The request exceeds 8 MiB.");
        Ok(Payload { body: bytes, timed })
    }

    pub fn chat(&self, payload: Payload, send: &dyn Fn(Event)) -> Result<Response> {
        let request = client()
            .post(format!(
                "http://127.0.0.1:{}/v1/chat/completions",
                self.port
            ))
            .header("Authorization", format!("Bearer {}", self.key))
            .header("Content-Type", "application/json");
        let started = Instant::now();
        let reply = request.send(&payload.body[..]).map_err(transport)?;
        stream::completion(events(reply)?, started, payload.timed, send)
    }
}
