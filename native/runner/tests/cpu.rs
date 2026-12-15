//! Optional smoke against already verified local assets. Never downloads,
//! hashes a new model or uses a GPU. See README.md for the three variables.
use anyhow::Result;
use gauge_runner::{Event, Launch, start};
use serde_json::json;
use std::{
    cell::RefCell,
    env,
    fs::OpenOptions,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};

#[test]
#[ignore = "requires an offline, verified CPU runtime and a small local chat model"]
fn local_cpu() -> Result<()> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .open(env::var("GAUGE_INFERENCE_LOCK")?)?;
    lock.try_lock()?;
    let spec = Launch {
        dir: env::var("GAUGE_CPU_RUNTIME")?.into(),
        model: env::var("GAUGE_CPU_MODEL")?.into(),
        backend: "cpu".into(),
        gpu: None,
        context: 1024,
        threads: 2,
        layers: 0,
        cpu_experts: 0,
        cache: "f16".into(),
    };
    let cancel = AtomicBool::new(false);
    let now = Instant::now();
    let mut server = start(&spec, &cancel, &|e| println!("Startup {e:?}"))?;
    println!("Ready in {} ms", now.elapsed().as_millis());
    let body = json!({
        "messages": [{"role": "user", "content": "Write a short poem about the sea."}],
        "temperature": 0, "seed": 123, "max_tokens": 32
    });
    for _ in 0..2 {
        let output = RefCell::new(String::new());
        let response = server.stream(body.clone(), &cancel, &|e| {
            if let Event::Token(t) = e {
                output.borrow_mut().push_str(&t);
            }
        })?;
        assert!(!response.text.is_empty());
        assert_eq!(response.text, output.into_inner());
        assert!(response.prompt > 0 && response.output > 1);
        assert!(response.prefill > 0. && response.decode > 0.);
        assert!(server.alive());
        println!(
            "Native timing sample {}/{} tokens, {:.2}/{:.2} tokens/s, first {} ms, {}",
            response.prompt,
            response.output,
            response.prefill,
            response.decode,
            response.first_ms,
            response.finish
        );
    }
    let err = server
        .stream(body, &cancel, &|e| {
            if matches!(e, Event::Token(_)) {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap_err();
    assert_eq!(err.to_string(), "cancelled");
    assert!(!server.alive());
    Ok(())
}
