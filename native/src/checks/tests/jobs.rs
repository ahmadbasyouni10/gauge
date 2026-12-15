use super::*;
use clap::ValueEnum;

const JOBS: [Level; 4] = [Level::Json, Level::Tools, Level::Math, Level::Recall];
const ORDERS: &str = r#"{"units":[14,3],"ids":["Q-08","M-42"]}"#;
const BOOKING: &str = r#"{"projector":true,"day":"tuesday","guests":9,"room":"north"}"#;
const INVOICE: &str = r#"{"total":890,"savings":135}"#;
const SHARES: &str = r#"{"leftover":7,"per_team":221}"#;

fn lookup() -> Response {
    let mut r = call();
    r.tools[0]["function"] = json!({
        "name":"branch_hours","arguments":r#"{"day":"saturday","branch":14}"#
    });
    r
}

fn correct(level: Level) -> [Response; 3] {
    match level {
        Level::Json => [reply(FOLDERS), reply(ORDERS), reply(BOOKING)],
        Level::Tools => [call(), lookup(), reply("10:30")],
        Level::Math => [reply(CARDS), reply(INVOICE), reply(SHARES)],
        Level::Recall => [reply(CODES), reply("8D06EA"), reply("01C800")],
        _ => panic!("Expected a focused test"),
    }
}

// Freeze the actual outgoing requests across all supported context sizes.
// Deep covers the Quick and Standard prefixes. A changed question or limit
// needs a different test identity before it can be compared with saved runs.
#[test]
fn v1_requests_remain_comparable_with_saved_runs() {
    for (level, expected) in [
        (
            Level::Deep,
            "6d0247f3799a47b0142d24ad23a7fb6dd76f6726eb2e1016cac39163d77c2ae2",
        ),
        (
            Level::Json,
            "3b8cd35d39a31242cc57ade59502b596d94eced7fbec1a49cf981b801db2784b",
        ),
        (
            Level::Tools,
            "d6ab0c1e819656e03eb6fb65e25e7412b9742165d41a557f43f3bf0890e5e256",
        ),
        (
            Level::Math,
            "fa80a35535152308c53738edd12c49a771d759535c9b29b1dca780cd00044eb6",
        ),
        (
            Level::Recall,
            "afb69408210c07736d9aadf9b56bb39a25024b80806cd477893fbbee81e8719e",
        ),
    ] {
        let mut digest = Sha256::new();
        for context in [2048, 4096, 8192, 16384, 32768] {
            for &(task, name, limit) in level.suite() {
                let mut body = request(task, context, limit);
                body.sort_all_objects();
                digest.update(serde_json::to_vec(&(context, name, body)).unwrap());
            }
        }
        assert_eq!(format!("{:x}", digest.finalize()), expected, "{level:?}");
    }
}

#[test]
fn all_chat_outcomes_keep_the_original_stopping_rule() {
    for (level, total) in [(Level::Quick, 3), (Level::Standard, 5), (Level::Deep, 6)] {
        for failures in 0u32..1 << total {
            let rows: Vec<_> = names(level)
                .enumerate()
                .map(|(i, name)| Check {
                    name: name.into(),
                    passed: failures & (1 << i) == 0,
                    detail: String::new(),
                })
                .collect();
            let attempted = (3..total)
                .find(|&n| rows[..n].iter().filter(|c| !c.passed).count() >= 2)
                .unwrap_or(total);
            for n in 0..=total {
                assert_eq!(valid_sequence(level, &rows[..n]), n == attempted);
                assert!(JOBS.iter().all(|&job| !valid_sequence(job, &rows[..n])));
            }
        }
    }
}

#[test]
fn jobs_have_distinct_names_and_limits_and_reuse_the_exact_chat_request() {
    for level in [Level::Quick, Level::Standard, Level::Deep] {
        assert!(level.is_chat());
        assert_eq!(names(level).next(), Some("Chat follow-up"));
    }
    let mut unique: HashSet<_> = names(Level::Deep).collect();
    for (level, key, anchor, labels, limits, budget) in [
        (
            Level::Json,
            "json",
            2,
            ["Extract JSON", "List open orders", "Apply a correction"],
            [48, 80, 64],
            192,
        ),
        (
            Level::Tools,
            "tools",
            3,
            ["Call a tool", "Choose a lookup", "Skip an unneeded call"],
            [80, 80, 32],
            192,
        ),
        (
            Level::Math,
            "math",
            4,
            ["Calculate totals", "Apply a discount", "Split a budget"],
            [48, 48, 48],
            144,
        ),
        (
            Level::Recall,
            "recall",
            5,
            [
                "Find two records",
                "Find the latest bin",
                "Match route and day",
            ],
            [32, 32, 32],
            96,
        ),
    ] {
        assert!(!level.is_chat());
        assert_eq!(json!(level), key);
        assert_eq!(serde_json::from_value::<Level>(json!(key)).unwrap(), level);
        assert_eq!(Level::from_str(key, false).unwrap(), level);
        assert_eq!(expected(level), 3);
        assert_eq!(names(Level::Deep).nth(anchor), Some(labels[0]));
        assert_eq!(names(level).collect::<Vec<_>>(), labels);
        assert!(unique.insert(labels[1]) && unique.insert(labels[2]));

        let mut responses = correct(level).into_iter();
        let mut requests = Vec::new();
        let events = RefCell::new(Vec::new());
        let checks = run_with(
            level,
            4096,
            &AtomicBool::new(false),
            &|n, total| events.borrow_mut().push((n, total)),
            |body| {
                requests.push(body);
                Ok(responses.next().unwrap())
            },
        )
        .unwrap();
        assert_eq!(events.into_inner(), [(0, 3), (1, 3), (2, 3), (3, 3)]);
        assert!(valid_sequence(level, &checks));
        assert!(checks.iter().all(|c| c.passed && !c.detail.is_empty()));
        let saved = serde_json::to_string(&checks).unwrap();
        for private in ["PRIVATE", "branch_hours", "8D06EA", "01C800", "Q-08"] {
            assert!(!saved.contains(private));
        }
        if level == Level::Recall {
            for (row, n) in checks.iter().zip([256, 256, 188]) {
                assert!(
                    row.detail
                        .ends_with(&format!("{n} records, 43 prompt tokens."))
                );
            }
        }
        let (task, _, cap) = SUITE[anchor];
        assert_eq!(requests[0], request(task, 4096, cap));
        assert_eq!(requests.len(), 3);
        let mut tokens = 0;
        for (body, limit) in requests.iter().zip(limits) {
            assert_eq!(body["max_tokens"], limit);
            tokens += body["max_tokens"].as_u64().unwrap();
            assert_eq!(body["temperature"], 0);
            assert_eq!(body["cache_prompt"], false);
            assert_eq!(body["seed"], 123);
            assert_eq!(body["messages"].as_array().unwrap().len(), 1);
            assert_eq!(body["messages"][0]["role"], "user");
            assert!(!body.to_string().contains("PRIVATE"));
            let tools = level == Level::Tools;
            assert_eq!(body.as_object().unwrap().len(), if tools { 7 } else { 5 });
            assert_eq!(body.get("tools").is_some(), tools);
            if tools {
                assert_eq!(body["tool_choice"], "auto");
            }
        }
        assert_eq!(tokens, budget);
    }
}

#[test]
fn jobs_always_attempt_three_and_reject_short_mixed_or_reordered_results() {
    for level in JOBS {
        let mut responses = correct(level).into_iter();
        let checks = run_with(
            level,
            4096,
            &AtomicBool::new(false),
            &|_, total| assert_eq!(total, 3),
            |_| {
                let mut r = responses.next().unwrap();
                r.finish = "length".into();
                Ok(r)
            },
        )
        .unwrap();
        assert_eq!(checks.len(), 3);
        for row in &checks {
            assert!(!row.passed);
            assert!(row.detail.starts_with("The reply reached the token limit."));
            assert!(!row.detail.contains("Stopped early"));
        }
        assert!(valid_sequence(level, &checks));
        for &other in Level::value_variants() {
            assert_eq!(valid_sequence(other, &checks), level == other);
        }
        for i in 0..3 {
            assert!(!valid_sequence(level, &checks[..i]));
            let mut altered = checks.clone();
            altered.swap(i, (i + 1) % 3);
            assert!(!valid_sequence(level, &altered));
            altered[i] = checks[i].clone();
            assert!(!valid_sequence(level, &altered));
        }
        let mut extra = checks.clone();
        extra.push(checks[2].clone());
        assert!(!valid_sequence(level, &extra));
    }
}

#[test]
fn no_focused_result_survives_an_interruption_or_invalid_token_counts() {
    for level in JOBS {
        let cancel = AtomicBool::new(false);
        assert!(run_with(level, 2047, &cancel, &|_, _| panic!(), |_| panic!()).is_err());
        for end in 0..=3 {
            let mut responses = correct(level).into_iter();
            let mut calls = 0;
            let result = run_with(
                level,
                4096,
                &cancel,
                &|n, _| cancel.store(n == end, Ordering::Relaxed),
                |_| {
                    calls += 1;
                    Ok(responses.next().unwrap())
                },
            );
            assert!(result.is_err());
            assert_eq!(calls, end);
            cancel.store(false, Ordering::Relaxed);
        }
        for stop_at in 0..3 {
            let mut responses = correct(level).into_iter().enumerate();
            let result = run_with(level, 4096, &cancel, &|_, _| {}, |body| {
                let (i, mut r) = responses.next().unwrap();
                if i == stop_at {
                    r.output = body["max_tokens"].as_u64().unwrap() as u32 + 1;
                }
                Ok(r)
            });
            assert!(result.unwrap_err().to_string().contains("token counts"));
        }
    }
}

#[test]
fn only_the_final_answer_can_pass_and_errors_never_echo_it() {
    for level in JOBS {
        for (&(task, _, _), mut response) in level.suite().iter().zip(correct(level)) {
            assert!(passes(task, &response));
            response.finish.clear();
            assert!(!passes(task, &response));
            let mut hidden = reply("");
            hidden.reasoning = if response.text.is_empty() {
                response.tools.to_string()
            } else {
                response.text.clone()
            };
            assert!(!passes(task, &hidden));
            response.finish = "stop".into();
            response.tools = lookup().tools;
            assert!(!passes(task, &response));
            for text in ["PRIVATE", ""] {
                let mut bad = reply(text);
                bad.tools = lookup().tools;
                let reason = grade::answer(task, &bad, 4096).unwrap_err();
                assert!(!reason.contains("PRIVATE"));
                bad.tools = Value::Null;
                assert!(!passes(task, &bad));
            }
        }
    }
}

#[test]
fn extraction_and_arithmetic_require_complete_unique_typed_objects() {
    for (task, good, duplicate, wrong_type, wrong_value) in [
        (
            Task::OpenOrders,
            ORDERS,
            r#""\u0069ds":["Q-08","M-42"]"#,
            r#"{"ids":["Q-08","M-42"],"units":["14",3]}"#,
            r#"{"ids":["M-42","Q-08"],"units":[3,14]}"#,
        ),
        (
            Task::Correction,
            BOOKING,
            r#""guests":9"#,
            r#"{"day":"tuesday","room":"north","projector":1,"guests":9}"#,
            r#"{"day":"tuesday","room":"west","projector":true,"guests":12}"#,
        ),
        (
            Task::Discount,
            INVOICE,
            r#""total":890"#,
            r#"{"savings":135.0,"total":890}"#,
            r#"{"savings":135,"total":765}"#,
        ),
        (
            Task::Budget,
            SHARES,
            r#""per_team":221"#,
            r#"{"per_team":221,"leftover":"7"}"#,
            r#"{"per_team":222,"leftover":7}"#,
        ),
    ] {
        assert!(passes(task, &reply(good)));
        for text in [
            format!("{{{duplicate},{}", &good[1..]),
            format!("{{\"PRIVATE\":true,{}", &good[1..]),
            format!("~~~json\n{good}\n~~~"),
            format!("{good} {good}"),
            format!("{good} PRIVATE"),
            good[1..].into(),
            wrong_type.into(),
            wrong_value.into(),
            "{}".into(),
        ] {
            let reason = grade::answer(task, &reply(&text), 4096).unwrap_err();
            assert!(!reason.contains("PRIVATE"));
        }
    }
    assert!(passes(
        Task::OpenOrders,
        &reply(r#"{"ids":["Q-\u00308","M-42"], "units":[14, 3]}"#)
    ));
    for wrong in [
        r#"{"ids":["Q-08","M-42"],"units":[14]}"#,
        r#"{"ids":["Q-08","M-42","A-05"],"units":[14,3,9]}"#,
        r#"{"ids":["Q-08","M-42"],"units":[3,14]}"#,
        r#"[["Q-08","M-42"],[14,3]]"#,
    ] {
        assert!(!passes(Task::OpenOrders, &reply(wrong)));
    }
    for (task, wrong, expected) in [
        (
            Task::Discount,
            r#"{"savings":98765,"total":890}"#,
            "135 cents",
        ),
        (
            Task::Discount,
            r#"{"savings":135,"total":98765}"#,
            "890 cents",
        ),
        (
            Task::Budget,
            r#"{"per_team":98765,"leftover":7}"#,
            "221 cents",
        ),
        (
            Task::Budget,
            r#"{"per_team":221,"leftover":98765}"#,
            "7 cents",
        ),
    ] {
        let reason = grade::answer(task, &reply(wrong), 4096).unwrap_err();
        assert!(reason.contains(expected) && !reason.contains("98765"));
    }
}

#[test]
fn the_library_requires_one_precise_lookup_or_a_direct_answer() {
    let tools = request(Task::Lookup, 2048, 80)["tools"].take();
    assert_eq!(tools, request(Task::SkipLookup, 2048, 32)["tools"]);
    assert_eq!(tools.as_array().unwrap().len(), 2);
    for (index, name, field) in [(0, "find_book", "title"), (1, "branch_hours", "day")] {
        assert_eq!(tools[index]["type"], "function");
        let f = &tools[index]["function"];
        assert_eq!(f["name"], name);
        assert_eq!(
            f["parameters"],
            json!({
                "type":"object", "required":["branch",field], "additionalProperties":false,
                "properties":{"branch":{"type":"integer"}, (field):{"type":"string"}}
            })
        );
    }
    for args in [
        json!({"branch":14,"day":"saturday"}),
        json!(r#"["saturday",14]"#),
        json!(r#"{"branch":14,"day":"saturday","day":"saturday"}"#),
        json!(r#"{"branch":14,"day":"saturday","title":"PRIVATE"}"#),
        json!(r#"{"branch":"14","day":"saturday"}"#),
        json!(r#"{"branch":14,"day":"Saturday"}"#),
        json!(r#"{"branch":18,"day":"saturday"}"#),
        json!(r#"{"branch":14,"day":"saturday""#),
    ] {
        let mut response = lookup();
        response.tools[0]["function"]["arguments"] = args;
        assert!(!passes(Task::Lookup, &response));
    }
    for (path, value) in [
        ("/0/id", json!(" ")),
        ("/0/type", json!("")),
        ("/0/function/name", json!("find_book")),
        ("/0/function/arguments", Value::Null),
    ] {
        let mut response = lookup();
        *response.tools.pointer_mut(path).unwrap() = value;
        assert!(!passes(Task::Lookup, &response));
    }
    let mut pair = lookup();
    pair.tools = json!([pair.tools[0], pair.tools[0]]);
    assert!(!passes(Task::Lookup, &pair));
    assert!(!passes(Task::Lookup, &reply(&lookup().tools.to_string())));
    let mut extra = lookup();
    extra.text = "10:30".into();
    for task in [Task::Lookup, Task::SkipLookup] {
        assert!(!passes(task, &extra));
        assert!(!passes(task, &call()));
    }
    extra.finish = "stop".into();
    assert!(!passes(Task::SkipLookup, &extra));
    extra.tools = json!([]);
    assert!(passes(Task::SkipLookup, &extra));
    for wrong in ["09:15", "10:30 AM", "10:30.", "10:30\nPRIVATE"] {
        assert!(!passes(Task::SkipLookup, &reply(wrong)));
    }
}

#[test]
fn the_record_checks_are_bounded_and_have_one_grounded_answer_each() {
    for (context, moves, routes) in [
        (2048, 109, 80),
        (4096, 256, 188),
        (8192, 548, 404),
        (16384, 1024, 835),
        (32768, 1024, 1024),
        (u32::MAX, 1024, 1024),
    ] {
        for (task, count, width) in [(Task::LatestBin, moves, 14), (Task::Route, routes, 19)] {
            let body = request(task, context, 32);
            assert_eq!(body, request(task, context, 32));
            let text = body["messages"][0]["content"].as_str().unwrap();
            assert!(text.is_ascii() && text.len() + 320 <= context as usize);
            let mut lines = text.lines();
            if task == Task::LatestBin {
                assert_eq!(lines.next(), Some("Stock moves, oldest first"));
            }
            lines.next().unwrap();
            let question = lines.next_back().unwrap();
            let records: Vec<_> = lines
                .map(|row| {
                    assert_eq!(row.len() + 1, width);
                    row.rsplit_once(" | ").unwrap()
                })
                .collect();
            assert_eq!(records.len(), count);
            let codes: HashSet<_> = records.iter().map(|&(_, code)| code).collect();
            assert_eq!(codes.len(), count);
            let (answer, decoy) = if task == Task::LatestBin {
                let (item, code) = records[count / 2 + count / 16];
                let earlier = records[count / 16];
                assert!(question.contains(&format!("item {item}?")));
                assert_eq!(earlier.0, item);
                assert_eq!(records.iter().filter(|r| r.0 == item).count(), 2);
                (code, earlier.1)
            } else {
                let (key, code) = records[count / 10];
                let (route, day) = key.split_once(" | ").unwrap();
                assert!(question.contains(&format!("route {route} on {day}?")));
                assert_eq!(records.iter().filter(|r| r.0 == key).count(), 1);
                assert!(records.iter().any(|r| r.0 != key && r.0.ends_with(day)));
                let other = records
                    .iter()
                    .find(|r| r.0 != key && r.0.starts_with(route))
                    .unwrap();
                (code, other.1)
            };
            assert!(!question.contains(answer));
            let grade = |s: &str| grade::answer(task, &reply(s), context);
            assert!(grade(answer).is_ok());
            assert!(grade(decoy).is_err());
            assert!(grade(&format!("{answer}/{decoy}")).is_err());
            assert!(grade(&format!("{answer}.")).is_err());
        }
    }
}
