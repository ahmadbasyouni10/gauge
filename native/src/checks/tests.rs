use super::*;
use std::{cell::RefCell, collections::HashSet};

mod jobs;

const FOLDERS: &str = r#"{"count":17,"labeled":false,"color":"green"}"#;
const STOCK: &str = r#"{"shelf":27,"item":"pencils"}"#;
const CARDS: &str = r#"{"loose":5,"packs":10}"#;
const CODES: &str = "9B951A/B75CE1";

fn reply(text: &str) -> Response {
    Response {
        text: text.into(),
        reasoning: "PRIVATE".into(),
        tools: json!([]),
        prompt: 43,
        output: 8,
        prefill: 10.,
        decode: 5.,
        first_ms: 5,
        finish: "stop".into(),
        arrivals: None,
    }
}

fn call() -> Response {
    Response {
        finish: "tool_calls".into(),
        tools: json!([{"id":"PRIVATE","type":"function",
            "function":{"name":"check_stock","arguments":STOCK}}]),
        ..reply("")
    }
}

fn answers() -> [Response; 6] {
    [
        reply("oak"),
        reply("tea/water"),
        reply(FOLDERS),
        call(),
        reply(CARDS),
        Response {
            prompt: 2517,
            ..reply(CODES)
        },
    ]
}

fn passes(task: Task, response: &Response) -> bool {
    grade::answer(task, response, 4096).is_ok()
}

#[test]
fn levels_are_nested_bounded_and_dont_record_conversations() {
    assert_eq!(Level::default(), Level::Quick);
    for (level, key, count, limit) in [
        (Level::Quick, "quick", 3, 96),
        (Level::Standard, "standard", 5, 224),
        (Level::Deep, "deep", 6, 256),
    ] {
        assert_eq!(expected(level), count);
        assert_eq!(json!(level), key);
        assert_eq!(serde_json::from_value::<Level>(json!(key)).unwrap(), level);
        let mut replies = answers().into_iter();
        let mut requests = vec![];
        let events = RefCell::new(vec![]);
        let checks = run_with(
            level,
            4096,
            &AtomicBool::new(false),
            &|done, total| events.borrow_mut().push((done, total)),
            |request| {
                requests.push(request);
                Ok(replies.next().unwrap())
            },
        )
        .unwrap();
        assert_eq!(checks.len(), count);
        assert_eq!(requests.len(), count);
        assert_eq!(
            events.into_inner(),
            (0..=count).map(|n| (n, count)).collect::<Vec<_>>()
        );
        assert!(checks.iter().all(|c| c.passed && !c.detail.is_empty()));
        assert_eq!(
            checks.iter().map(|c| &c.name).collect::<HashSet<_>>().len(),
            count
        );
        let saved = serde_json::to_string(&checks).unwrap();
        for secret in [
            "PRIVATE",
            "dictionary",
            "oak",
            "tea/water",
            "green",
            "pencils",
            "check_stock",
            "loose",
            "9B951A",
            "B75CE1",
        ] {
            assert!(!saved.contains(secret));
        }
        assert_eq!(
            saved.contains("256 records, 2517 prompt tokens."),
            level == Level::Deep
        );
        assert_eq!(requests[0]["messages"][1]["role"], "assistant");
        let mut tokens = 0;
        for (i, request) in requests.iter().enumerate() {
            tokens += request["max_tokens"].as_u64().unwrap();
            assert_eq!(request["temperature"], 0);
            assert_eq!(request["seed"], 123);
            assert_eq!(request["cache_prompt"], false);
            for field in [
                "grammar",
                "response_format",
                "json_schema",
                "logit_bias",
                "stop",
            ] {
                assert!(request.get(field).is_none());
            }
            if i == 3 {
                assert_eq!(request["tool_choice"], "auto");
                let definition = &request["tools"][0];
                assert_eq!(definition["type"], "function");
                let tool = &definition["function"];
                assert_eq!(tool["name"], "check_stock");
                assert_eq!(tool["parameters"]["required"], json!(["item", "shelf"]));
                assert!(!tool.to_string().contains("pencils"));
            } else {
                assert!(request.get("tools").is_none());
            }
        }
        assert_eq!(tokens, limit);
    }
}

#[test]
fn fixed_hints_explain_wrong_answers_without_echoing_them() {
    let wrong = [
        (Task::Chat, "maple", "oak"),
        (Task::Instructions, "tea/rice", "tea/water"),
        (
            Task::Math,
            r#"{"packs":15,"loose":4}"#,
            "10 packs of 8 with 5 left over",
        ),
        (
            Task::Extract,
            r#"{"color":"orange","count":32,"labeled":true}"#,
            "17 green folders with no labels",
        ),
    ];
    for (task, answer, hint) in wrong {
        let reason = grade::answer(task, &reply(answer), 4096).unwrap_err();
        assert!(reason.contains(hint));
        assert!(!reason.contains(answer));
    }
}

#[test]
fn shelf_hints_distinguish_the_book_from_the_format_without_storing_a_reply() {
    let miss = |text: &str| grade::answer(Task::Chat, &reply(text), 4096).unwrap_err();
    for (text, hint) in [
        (" maple ", "dictionary’s new shelf"),
        ("Pine", "dictionary’s old shelf"),
        ("OAK", "capital letter"),
        ("oak.", "punctuation"),
        ("the oak shelf", "added words"),
        (" \n", "No answer"),
    ] {
        let reason = miss(text);
        assert!(reason.contains(hint) && reason.contains("oak"));
        assert!(!reason.contains(text));
    }
    for text in [
        "not maple",
        "pine or oak",
        "maple\nPRIVATE",
        "oak. More text",
    ] {
        assert_eq!(
            miss(text),
            "The reply didn’t match the required one-word answer, “oak”."
        );
    }
}

#[test]
fn word_hints_use_only_complete_pairs_from_the_list() {
    let miss = |text: &str| grade::answer(Task::Instructions, &reply(text), 4096).unwrap_err();
    for (text, hint) in [
        ("tea/bread", "first word instead of the fourth"),
        ("tea/rice", "third word instead of the fourth"),
        (
            "Bread, Water",
            "first word instead of the second and used a comma",
        ),
        ("bread/water", "first word instead of the second."),
        ("rice/water", "third word instead of the second"),
        ("Tea,Water", "joined the right words with a comma"),
        (" Water / Tea ", "reversed"),
        ("TEA/water", "capital letters"),
        ("tea / water", "added spaces"),
        ("Tea / Water", "capital letters and spaces"),
    ] {
        let reason = miss(text);
        assert!(reason.contains(hint) && reason.contains("tea/water"));
        assert!(!reason.contains(text));
    }
    for text in [
        "tea/rice/PRIVATE",
        "bread,water,tea",
        "bread/water,PRIVATE",
        "tea/water\nPRIVATE",
        "PRIVATE water/tea",
    ] {
        assert_eq!(
            miss(text),
            "The reply didn’t match “tea/water”. The second and fourth words needed a slash."
        );
    }
}

#[test]
fn totals_identify_the_wrong_count_without_copying_values() {
    let miss = |text: &str| grade::answer(Task::Math, &reply(text), 4096).unwrap_err();
    for (text, hint) in [
        (r#"{"packs":98765,"loose":5}"#, "The pack count was wrong"),
        (
            r#"{"packs":10,"loose":98765}"#,
            "The loose card count was wrong",
        ),
        (r#"{"packs":98765,"loose":98765}"#, "Both counts were wrong"),
    ] {
        let reason = miss(text);
        assert!(reason.contains(hint) && !reason.contains("98765"));
    }
}

#[test]
fn only_complete_typed_objects_earn_a_code_block_explanation() {
    for (task, json) in [(Task::Math, CARDS), (Task::Extract, FOLDERS)] {
        let text = format!("```json\r\n{json}\r\n```");
        assert_eq!(
            grade::answer(task, &reply(&text), 4096),
            Err("The values were right. The JSON was inside a code block.")
        );
    }
    let miss = |text: &str| grade::answer(Task::Math, &reply(text), 4096).unwrap_err();
    let wrong = "~~~\n{\"packs\":98765,\"loose\":5}\n~~~";
    assert_eq!(
        miss(wrong),
        "The values did not match. The JSON was also inside a code block."
    );
    for text in [
        format!("```json\n{CARDS}\n```\nPRIVATE"),
        format!("```json\n{CARDS} {CARDS}\n```"),
        format!("```json\n{CARDS}\n~~~"),
        "```json\n{\"packs\":98765,\"packs\":10,\"loose\":5}\n```".into(),
        "```json\n{\"packs\":\"10\",\"loose\":5}\n```".into(),
    ] {
        assert_eq!(
            miss(&text),
            "Expected a single JSON object with no other text."
        );
    }
}

#[test]
fn a_message_in_place_of_a_tool_call_requires_text_and_an_empty_call_list() {
    let miss = |r: &Response| grade::answer(Task::Tool, r, 4096).unwrap_err();
    let mut response = reply("<tools>PRIVATE</tools>");
    assert_eq!(
        miss(&response),
        "It returned a message instead of calling the stock tool."
    );
    response.tools = Value::Null;
    assert_eq!(miss(&response), "Expected exactly one tool call.");
    assert_eq!(miss(&reply(" \n")), "Expected exactly one tool call.");
    response.tools = call().tools;
    response.finish = "tool_calls".into();
    assert_eq!(miss(&response), "The tool call included an extra message.");
    response.finish = "length".into();
    assert_eq!(miss(&response), "The reply reached the token limit.");
}

#[test]
fn exact_text_rejects_refusals_echoes_and_wrong_format() {
    assert!(passes(Task::Chat, &reply("\n oak \r\n")));
    for text in [
        "",
        "Oak",
        "oak.",
        "oak or pine",
        "I cannot say oak",
        "oak\nNo",
    ] {
        assert!(!passes(Task::Chat, &reply(text)));
    }
    for text in [
        "Tea/Water",
        "tea / water",
        "water/tea",
        "tea/water.",
        "tea/water\ntea/water",
    ] {
        assert!(!passes(Task::Instructions, &reply(text)));
    }
    for ((task, _, limit), mut response) in SUITE.into_iter().zip(answers()) {
        let body = request(task, 4096, limit);
        let prompt = body["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_str()
            .unwrap();
        assert!(!passes(task, &reply(prompt)));
        response.finish = "length".into();
        assert!(!passes(task, &response));
    }
    let mut response = reply("oak");
    response.tools = call().tools;
    assert!(!passes(Task::Chat, &response));
    response.tools = Value::Null;
    assert!(!passes(Task::Chat, &response));
    let mut hidden = reply("");
    hidden.reasoning = "oak".into();
    assert!(!passes(Task::Chat, &hidden));
}

#[test]
fn objects_require_unique_typed_fields_and_correct_values() {
    assert!(passes(
        Task::Extract,
        &reply(" \r\n{\"color\": \"gr\\u0065en\", \"labeled\":false, \"count\": 17}\t")
    ));
    for text in [
        "null",
        "{}",
        "I refuse.",
        r#"["green",17,false]"#,
        r#"{"color":"green","count":17,"labeled":null}"#,
        r#"{"color":"green","count":17,"labeled":0}"#,
        r#"{"color":"green","count":"17","labeled":false}"#,
        r#"{"color":"green","count":17.0,"labeled":false}"#,
        r#"{"color":"green","count":17,"labeled":true}"#,
        r#"{"color":"green","count":17,"labeled":false,"extra":null}"#,
        r#"{"color":"red","color":"green","count":17,"labeled":false}"#,
        r#"{"color":"green","count":17,"\u0063ount":17,"labeled":false}"#,
        r#"{"color":"green","count":17,"labeled":false"#,
        &format!("{FOLDERS} {FOLDERS}"),
        &format!("~~~json\n{FOLDERS}\n~~~"),
        &format!("Here is the answer\n{FOLDERS}"),
        &format!("{FOLDERS}\nDone."),
        &format!("\u{a0}{FOLDERS}"),
    ] {
        assert!(!passes(Task::Extract, &reply(text)), "{text}");
    }
    for text in [
        r#"{"packs":9,"loose":5}"#,
        r#"{"packs":10,"loose":4}"#,
        r#"{"packs":10,"loose":5,"reason":"ok"}"#,
        "[10,5]",
        "10 packs, 5 loose",
    ] {
        assert!(!passes(Task::Math, &reply(text)));
    }
}

#[test]
fn tools_require_a_single_complete_call_and_json_encoded_arguments() {
    for args in [
        json!({"item":"pencils","shelf":27}),
        json!(null),
        json!("null"),
        json!(r#"["pencils",27]"#),
        json!(r#"{"item":"pencils","shelf":27"#),
        json!(r#"{"item":"pencils","shelf":"27"}"#),
        json!(r#"{"item":"pencils","shelf":null}"#),
        json!(r#"{"item":"pencils","shelf":26}"#),
        json!(r#"{"item":"pencil","shelf":27}"#),
        json!(r#"{"item":"pencils","shelf":27,"other":true}"#),
        json!(r#"{"item":"pencils","shelf":28,"shelf":27}"#),
    ] {
        let mut response = call();
        response.tools[0]["function"]["arguments"] = args;
        assert!(!passes(Task::Tool, &response));
    }
    let valid = call().tools[0].take();
    assert!(!passes(Task::Tool, &reply(&valid.to_string())));
    for tools in [
        json!(null),
        json!([]),
        json!([null]),
        json!([valid, valid]),
        json!([{"function":valid["function"]}]),
    ] {
        let mut response = call();
        response.tools = tools;
        assert!(!passes(Task::Tool, &response));
    }
    for (path, value) in [
        ("/0/id", json!(" ")),
        ("/0/type", json!("other")),
        ("/0/function/name", json!("other")),
        ("/0/function", json!(null)),
    ] {
        let mut response = call();
        *response.tools.pointer_mut(path).unwrap() = value;
        assert!(!passes(Task::Tool, &response));
    }
    let mut response = call();
    response.finish = "stop".into();
    assert!(!passes(Task::Tool, &response));
    let mut response = call();
    response.tools[0]["function"]["extra"] = Value::Null;
    assert!(!passes(Task::Tool, &response));
    let mut response = call();
    response.text = "Sorry, no.".into();
    assert!(!passes(Task::Tool, &response));
}

#[test]
fn recall_is_grounded_and_bounded_at_every_window_size() {
    for (context, expected_rows) in [
        (2048, 109),
        (4096, 256),
        (8192, 548),
        (16384, 1024),
        (32768, 1024),
        (u32::MAX, 1024),
    ] {
        let text = register(context);
        assert!(text.is_ascii() && text.len() + 320 <= context as usize);
        let mut lines = text.lines();
        assert_eq!(lines.next(), Some("Box | Seal code"));
        let question = lines.next_back().unwrap();
        let entries: Vec<_> = lines
            .map(|line| {
                assert_eq!(line.len(), 13);
                line.split_once(" | ").unwrap()
            })
            .collect();
        assert_eq!(entries.len(), expected_rows);
        assert_eq!(
            entries
                .iter()
                .map(|(_, code)| code)
                .collect::<HashSet<_>>()
                .len(),
            expected_rows
        );
        let (a, x) = entries[3 * expected_rows / 4];
        let (b, y) = entries[expected_rows / 4];
        assert!(question.contains(&format!("boxes {a} and {b}")));
        assert!(!question.contains(x) && !question.contains(y));
        let assess = |text: &str| grade::answer(Task::Recall, &reply(text), context);
        assert!(assess(&format!("{x}/{y}")).is_ok());
        assert!(assess(&format!("{y}/{x}")).is_err());
        assert!(assess(x).is_err());
    }
}

#[test]
fn early_stop_keeps_only_attempts_and_cannot_turn_into_a_pass() {
    for (failures, attempted) in [
        (&[0, 1][..], 3),
        (&[0, 3], 4),
        (&[2, 4], 5),
        (&[5], 6),
        (&[2], 6),
    ] {
        let mut replies = answers();
        for &i in failures {
            replies[i].text = r#"{"PRIVATE":"/hidden/file"}"#.into();
        }
        let mut replies = replies.into_iter();
        let mut calls = 0;
        let progress = RefCell::new(vec![]);
        let checks = run_with(
            Level::Deep,
            4096,
            &AtomicBool::new(false),
            &|n, total| progress.borrow_mut().push((n, total)),
            |_| {
                calls += 1;
                Ok(replies.next().unwrap())
            },
        )
        .unwrap();
        assert_eq!(checks.len(), attempted);
        assert_eq!(calls, attempted);
        assert_eq!(progress.into_inner().last(), Some(&(attempted, 6)));
        assert_eq!(checks.iter().filter(|c| !c.passed).count(), failures.len());
        let saved = serde_json::to_string(&checks).unwrap();
        assert_eq!(saved.contains("Stopped early"), attempted < 6);
        assert_eq!(
            saved.contains("256 records, 2517 prompt tokens."),
            attempted == 6
        );
        assert!(!saved.contains("PRIVATE") && !saved.contains("hidden"));
    }
}

#[test]
fn cancellation_before_during_and_after_an_exchange_returns_no_result() {
    for stop_at in 0..=3 {
        let cancel = AtomicBool::new(false);
        let mut calls = 0;
        let result = run_with(
            Level::Quick,
            4096,
            &cancel,
            &|done, _| cancel.store(done == stop_at, Ordering::Relaxed),
            |_| {
                calls += 1;
                Ok(reply("oak"))
            },
        );
        assert!(result.is_err());
        assert_eq!(calls, stop_at);
    }
    let cancel = AtomicBool::new(true);
    assert!(run_with(Level::Quick, 4096, &cancel, &|_, _| panic!(), |_| panic!()).is_err());
    cancel.store(false, Ordering::Relaxed);
    assert!(
        run_with(
            Level::Quick,
            4096,
            &cancel,
            &|done, _| assert_eq!(done, 0),
            |_| {
                cancel.store(true, Ordering::Relaxed);
                Ok(reply("oak"))
            }
        )
        .is_err()
    );
}

#[test]
fn transport_and_invalid_measurements_are_errors_instead_of_wrong_answers() {
    let run = |n, exchange: &mut dyn FnMut(Value) -> Result<Response>| {
        run_with(
            Level::Quick,
            n,
            &AtomicBool::new(false),
            &|_, _| {},
            exchange,
        )
    };
    assert!(run(0, &mut |_| panic!()).is_err());
    let mut step = 0;
    let error = run(4096, &mut |_| {
        step += 1;
        match step {
            1 => Ok(reply("oak")),
            2 => anyhow::bail!("Runtime stopped."),
            _ => panic!(),
        }
    })
    .unwrap_err();
    assert_eq!(error.to_string(), "Runtime stopped.");
    for (prompt, output) in [
        (0, 1),
        (50, 0),
        (4096, 1),
        (u32::MAX, 1),
        (1, u32::MAX),
        (10, 25),
    ] {
        assert!(
            run(4096, &mut |_| Ok(Response {
                prompt,
                output,
                ..reply("oak")
            }))
            .is_err()
        );
    }
}
