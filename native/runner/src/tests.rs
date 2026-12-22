//! Cross-platform protocol tests using disposable subprocesses of this test
//! executable. No llama.cpp installation, model, network or GPU required.
use super::*;
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    process::{Command, Stdio},
    time::Instant,
};

const PAUSE: Duration = Duration::from_millis(20);
const LIMIT: Duration = Duration::from_secs(5);

fn fixture(mode: &str) -> Command {
    let mut cmd = Command::new(env::current_exe().unwrap());
    cmd.args(["--exact", "tests::child", "--ignored", "--nocapture"])
        .env("GAUGE_TEST_CHILD", mode)
        .env("LLAMA_API_KEY", "fixture-key")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    cmd
}

fn request(listener: &TcpListener, path: &str, auth: bool) -> TcpStream {
    let (stream, _) = listener.accept().unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    let mut stream = BufReader::new(stream);
    let mut line = String::new();
    stream.read_line(&mut line).unwrap();
    assert_eq!(line, format!("{path} HTTP/1.1\r\n"));
    let mut authenticated = false;
    let mut size = 0;
    loop {
        line.clear();
        assert!(stream.read_line(&mut line).unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        let header = line.trim().to_ascii_lowercase();
        if let Some(key) = header.strip_prefix("authorization: ") {
            assert_eq!(key, "bearer fixture-key");
            authenticated = true;
        }
        if let Some(n) = header.strip_prefix("content-length: ") {
            size = n.parse::<usize>().unwrap();
        }
    }
    assert_eq!(authenticated, auth);
    if path.starts_with("POST") {
        let mut payload = vec![0; size];
        stream.read_exact(&mut payload).unwrap();
        let data: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(data["model"], "fixture");
        assert_eq!(data["stream"], true);
        assert_eq!(data["n"], 1);
        assert_eq!(data["stream_options"]["include_usage"], true);
        assert_eq!(data["messages"][0]["content"], "test");
    }
    stream.into_inner()
}

fn headers(stream: &mut TcpStream) {
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=UTF-8\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").unwrap();
}

fn chunk(stream: &mut TcpStream, data: &[u8]) {
    write!(stream, "{:x}\r\n", data.len()).unwrap();
    stream.write_all(data).unwrap();
    stream.write_all(b"\r\n").unwrap();
}

// The b13171 wording for a failed CPU buffer, then either exit it can take.
fn out_of_memory() -> ! {
    eprintln!("ggml_aligned_malloc: insufficient memory (attempted to allocate 4861.28 MB)");
    eprintln!("alloc_tensor_range: failed to allocate CPU buffer of size 5097422848");
    eprintln!("llama_model_load: error loading model: unable to allocate CPU buffer");
    #[cfg(unix)]
    std::process::abort();
    #[cfg(not(unix))]
    std::process::exit(1);
}

#[test]
#[ignore = "helper invoked as a subprocess by the other tests"]
fn child() {
    let Ok(mode) = env::var("GAUGE_TEST_CHILD") else {
        return;
    };
    if mode == "owner" {
        let _server = Owned::launch(&mut fixture("orphan")).unwrap();
        thread::sleep(2 * LIMIT);
        return;
    }
    if mode == "stalled_port" {
        thread::sleep(LIMIT);
        return;
    }
    if mode == "busy_port" {
        let taken = env::var("GAUGE_TEST_MARKER").unwrap();
        assert!(TcpListener::bind(&taken).is_err());
        eprintln!(
            "srv  server_http_: couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 0"
        );
        std::process::exit(1);
    }
    if mode == "early_memory" {
        out_of_memory();
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    if mode == "orphan" {
        fs::write(env::var_os("GAUGE_TEST_MARKER").unwrap(), addr.to_string()).unwrap();
        thread::sleep(2 * LIMIT);
        return;
    }
    // Mirror the b13171 startup line. Its macro truncates the function
    // name to twelve characters. The other two lines must never be shared.
    eprintln!("prompt: /private/home/test fixture-key");
    eprintln!("{}", "test".repeat(5000));
    eprintln!("srv  server_on_li: listening on http://{addr}");
    let mut probe = request(&listener, "GET /models/sse", false);
    if mode == "public" {
        headers(&mut probe);
        thread::sleep(LIMIT);
        return;
    }
    probe
        .write_all(b"HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        .unwrap();
    drop(probe);
    let mut sse = request(&listener, "GET /models/sse", true);
    headers(&mut sse);
    chunk(&mut sse, b"data: {\"model\":\"fixture\",\"data\":{\"status\":\"loading\",\"progress\":{\"current\":\"text_model\",\"value\":0.35}}}\n\n");
    if mode == "stalled_load" {
        thread::sleep(LIMIT);
        return;
    }
    if mode == "load_memory" {
        // Fail while the monitor waits for progress, between two log checks.
        thread::sleep(PAUSE);
        out_of_memory();
    }
    if mode == "silent_load" {
        std::process::exit(9);
    }
    chunk(
        &mut sse,
        b"data: {\"model\":\"fixture\",\"data\":{\"status\":\"loaded\"}}\n\n",
    );
    drop(sse);
    let mut chat = request(&listener, "POST /v1/chat/completions", true);
    if mode == "crash" {
        std::process::exit(3);
    }
    if mode == "stalled_headers" {
        thread::sleep(LIMIT);
        return;
    }
    headers(&mut chat);
    let words = "data: {\"choices\":[{\"delta\":{\"content\":\"é\"}}]}\n\n";
    for byte in words.bytes() {
        chunk(&mut chat, &[byte]);
    }
    if mode == "normal" {
        chunk(&mut chat, b"data: {\"choices\":[{\"finish_reason\":\"stop\",\"delta\":{}}],\"timings\":{\"prompt_n\":5,\"predicted_n\":2,\"prompt_per_second\":7.4,\"predicted_per_second\":2.1}}\n\ndata: [DONE]\n\n");
        chunk(&mut chat, &[]);
    }
    thread::sleep(LIMIT);
}

fn start_fixture(mode: &str, cancel: &AtomicBool, progress: &dyn Fn(Event)) -> Result<Server> {
    let server = await_ready(
        Owned::launch(&mut fixture(mode))?,
        "none".into(),
        "fixture-key".into(),
        "fixture".into(),
        cancel,
        progress,
        None,
    )?;
    #[cfg(any(windows, target_os = "linux"))]
    assert_eq!(
        port::listener(server.child.child.id()),
        Some(server.endpoint.port)
    );
    Ok(server)
}

#[test]
fn study_guard_stops_and_reaps_a_silent_loader_before_and_after_port_discovery() {
    for mode in ["stalled_port", "stalled_load"] {
        let mut child = Owned::launch(fixture(mode).stdout(Stdio::piped())).unwrap();
        let mut output = child.child.stdout.take().unwrap();
        let loading = Cell::new(false);
        let previous = Cell::new(None);
        let start = Instant::now();
        let error = await_ready(
            child,
            "none".into(),
            "fixture-key".into(),
            "fixture".into(),
            &AtomicBool::new(false),
            &|event| {
                assert_eq!(event, Event::Load(0.35));
                loading.set(true);
            },
            Some(&|| {
                let now = Instant::now();
                if let Some(last) = previous.replace(Some(now)) {
                    assert!(now.duration_since(last) >= Duration::from_millis(500));
                    if mode == "stalled_port" || loading.get() {
                        return Err(anyhow!("low memory"));
                    }
                }
                Ok(())
            }),
        )
        .err()
        .unwrap();
        assert_eq!(error.to_string(), "low memory");
        assert_eq!(loading.get(), mode == "stalled_load");
        // The fixture holds stdout open for five seconds unless stopped.
        std::io::copy(&mut output, &mut std::io::sink()).unwrap();
        assert!(start.elapsed() < Duration::from_secs(3));
    }
}

#[test]
fn a_loader_that_dies_names_the_cause_and_is_reaped() {
    const MEMORY: &str = "The runtime ran out of memory. Try a smaller model or context.";
    let taken = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    for (mode, loads, message) in [
        ("early_memory", false, MEMORY),
        ("load_memory", true, MEMORY),
        // The system can end a process for memory without any output.
        ("silent_load", true, launch::STARTUP),
        (
            "busy_port",
            false,
            "Could not open a private local port. Retry the test.",
        ),
    ] {
        let mut cmd = fixture(mode);
        cmd.env("GAUGE_TEST_MARKER", taken.local_addr().unwrap().to_string());
        let child = Owned::launch(cmd.stdout(Stdio::piped())).unwrap();
        #[cfg(target_os = "linux")]
        let process = std::path::PathBuf::from(format!("/proc/{}", child.child.id()));
        let loading = Cell::new(false);
        let error = await_ready(
            child,
            "none".into(),
            "fixture-key".into(),
            "fixture".into(),
            &AtomicBool::new(false),
            &|event| {
                assert_eq!(event, Event::Load(0.35));
                loading.set(true);
            },
            None,
        )
        .err()
        .unwrap();
        assert_eq!(error.to_string(), message, "{mode}");
        assert_eq!(loading.get(), loads, "{mode}");
        #[cfg(target_os = "linux")]
        assert!(!process.exists(), "{mode}");
    }
}

fn body() -> Value {
    json!({"messages":[{"role":"user","content":"test"}], "stream":false,"n":2,"model":"different"})
}

#[test]
fn private_stream_works_beside_an_unrelated_listener() {
    let foreign = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let cancel = AtomicBool::new(false);
    let events = RefCell::new(Vec::new());
    let collect = |event| events.borrow_mut().push(event);
    let mut server = start_fixture("normal", &cancel, &collect).unwrap();
    let port = server.endpoint.port;
    assert_ne!(foreign.local_addr().unwrap().port(), port);
    let r = server.stream(body(), &cancel, &collect).unwrap();
    assert!(r.arrivals.is_none());
    assert_eq!(r.text, "é");
    assert_eq!(r.tools, json!([]));
    assert_eq!((r.prompt, r.output, r.prefill, r.decode), (5, 2, 7.4, 2.1));
    assert_eq!(
        events.into_inner(),
        [Event::Load(0.35), Event::Token("é".into())]
    );
    drop(server);
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    assert!(TcpStream::connect(foreign.local_addr().unwrap()).is_ok());
}

#[test]
fn a_timed_request_without_per_token_data_keeps_real_deltas() {
    let cancel = AtomicBool::new(false);
    let mut server = start_fixture("normal", &cancel, &|_| ()).unwrap();
    let mut request = body();
    request["timings_per_token"] = json!(true);
    let answer = server.stream(request, &cancel, &|_| ()).unwrap();
    let times = answer.arrivals.unwrap();
    assert!(times.tokens.is_none());
    assert_eq!(answer.output, 2);
    assert_eq!(times.deltas.len(), 1);
    assert!(times.deltas[0] <= times.finished && times.finished <= Instant::now());
    assert_eq!(
        times.deltas[0].duration_since(times.request).as_millis(),
        answer.first_ms as u128
    );
}

#[test]
fn response_end_precedes_a_queued_progress_callback_finishing() {
    let cancel = AtomicBool::new(false);
    let mut server = start_fixture("normal", &cancel, &|_| ()).unwrap();
    let mut request = body();
    request["timings_per_token"] = json!(true);
    let payload = server.endpoint.payload(request).unwrap();
    let (done, parsed) = mpsc::sync_channel(1);
    let handled = Cell::new(None);
    let answer = server
        .exchange(
            || Ok(()),
            &|event| {
                assert!(matches!(event, Event::Token(_)));
                // Hold the session thread until the worker has read [DONE].
                parsed.recv_timeout(LIMIT).unwrap();
                handled.set(Some(Instant::now()));
            },
            5,
            move |endpoint, send| {
                let response = endpoint.chat(payload, send)?;
                done.send(()).unwrap();
                Ok(response)
            },
        )
        .unwrap();
    let times = answer.arrivals.unwrap();
    assert!(times.deltas[0] <= times.finished);
    assert!(times.finished <= handled.get().unwrap());
}

#[test]
fn refuses_public_servers_and_non_text_requests() {
    let cancel = AtomicBool::new(false);
    let err = start_fixture("public", &cancel, &|_| ()).err().unwrap();
    assert!(err.to_string().contains("private key"));
    let endpoint = Endpoint {
        port: 0,
        key: "test".into(),
        alias: "local".into(),
    };
    for kind in ["image_url", "video_url", "input_audio", "input_video"] {
        let request = json!({"messages":[{"role":"user","content":[{"type":kind,"url":"https://example.invalid"}]}]});
        assert!(endpoint.payload(request).is_err());
    }
    assert_ne!(nonce().unwrap(), nonce().unwrap());
}

#[test]
fn never_follows_a_redirect() {
    let trap = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    trap.set_nonblocking(true).unwrap();
    let addr = trap.local_addr().unwrap();
    let source = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = Endpoint {
        port: source.local_addr().unwrap().port(),
        key: "fixture-key".into(),
        alias: "fixture".into(),
    };
    let handler = thread::spawn(move || {
        let mut stream = request(&source, "POST /v1/chat/completions", true);
        write!(stream, "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{addr}/private\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
    });
    let result = endpoint.chat(endpoint.payload(body()).unwrap(), &|_| panic!());
    handler.join().unwrap();
    assert!(result.unwrap_err().to_string().contains("307"));
    assert!(trap.accept().is_err());
}

#[test]
fn cancellation_stops_load_and_blocked_http_reads() {
    let cancel = AtomicBool::new(false);
    let stop = |_: Event| cancel.store(true, Ordering::Relaxed);
    let err = start_fixture("stalled_load", &cancel, &stop).err().unwrap();
    assert_eq!(err.to_string(), "cancelled");
    for mode in ["stalled_headers", "stalled_body"] {
        cancel.store(false, Ordering::Relaxed);
        let mut server = start_fixture(mode, &cancel, &|_| ()).unwrap();
        let time = Instant::now();
        thread::scope(|scope| {
            if mode == "stalled_headers" {
                scope.spawn(|| {
                    thread::sleep(Duration::from_millis(200));
                    cancel.store(true, Ordering::Relaxed);
                });
            }
            let err = server.stream(body(), &cancel, &stop).unwrap_err();
            assert_eq!(err.to_string(), "cancelled");
        });
        assert!(!server.alive());
        assert!(time.elapsed() < Duration::from_secs(3));
    }
}

#[test]
fn runtime_crash_is_a_failed_request() {
    let cancel = AtomicBool::new(false);
    let mut server = start_fixture("crash", &cancel, &|_| ()).unwrap();
    assert!(server.stream(body(), &cancel, &|_| panic!()).is_err());
}

#[test]
fn killing_the_owner_closes_only_its_runtime() {
    let foreign = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let marker = temp.path().join("ready");
    let mut owner = fixture("owner")
        .env("GAUGE_TEST_MARKER", &marker)
        .spawn()
        .unwrap();
    let start = Instant::now();
    let addr = loop {
        if let Some(addr) = fs::read_to_string(&marker)
            .ok()
            .and_then(|v| v.parse::<SocketAddr>().ok())
        {
            break addr;
        }
        assert!(start.elapsed() < LIMIT);
        thread::sleep(PAUSE);
    };
    assert!(TcpStream::connect(addr).is_ok());
    owner.kill().unwrap();
    owner.wait().unwrap();
    let start = Instant::now();
    while TcpStream::connect(addr).is_ok() {
        assert!(start.elapsed() < LIMIT);
        thread::sleep(PAUSE);
    }
    assert!(TcpStream::connect(foreign.local_addr().unwrap()).is_ok());
}
