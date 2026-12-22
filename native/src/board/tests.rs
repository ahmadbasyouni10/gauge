use super::*;
use serde_json::{Value, json};

fn machine() -> Machine {
    serde_json::from_value(json!({
        "at":1, "platform":"linux", "arch":"x86_64", "cpu":"Fixture CPU", "threads":16,
        "ramTotal":32_u64<<30, "ramAvailable":16_u64<<30, "diskAvailable":null, "unified":false,
        "gpus":[{"name":"Fixture Card","vendor":"nvidia","index":0,"total":8_u64<<30,
            "free":7_u64<<30,"used":1_u64<<30,"temperature":null,"utilization":null,
            "thermalLimit":null,"fan":null,"watts":null,"driver":"1","backend":"cuda"}],
        "apps":[], "busy":false
    }))
    .unwrap()
}

fn run(file: &str, at: u64, decode: f64, changes: Value) -> Run {
    let mut row = json!({
        "id":format!("{file}-{at}"), "at":at, "identity":file, "title":file, "quant":"Q4",
        "method":verdict::WRITING, "build":"b1", "cpu":"Fixture CPU", "gpu":"Fixture Card",
        "backend":"cuda", "threads":8, "layers":33, "cpuExperts":0, "cache":"f16",
        "context":4096, "depth":0, "prompt":45, "output":128, "repeats":1,
        "prefill":500.0, "decode":decode, "firstMs":100, "apps":[]
    });
    for (key, value) in changes.as_object().unwrap() {
        row[key] = value.clone();
    }
    let mut run: Run = serde_json::from_value(row).unwrap();
    run.grade();
    run
}

fn checks(level: Level, wrong: usize) -> Value {
    let rows: Vec<_> = crate::checks::names(level)
        .enumerate()
        .map(|(i, name)| json!({"name":name, "passed":i >= wrong, "detail":""}))
        .collect();
    json!({"checkLevel":level, "checks":rows})
}

// History lists the newest test first.
fn board(mut runs: Vec<Run>) -> Board {
    runs.sort_by_key(|r| std::cmp::Reverse(r.at));
    assemble(&runs, &machine())
}

fn only(b: &Board) -> &Row {
    assert_eq!(b.rows.len(), 1);
    &b.rows[0]
}

#[test]
fn repeats_share_a_median_and_keep_both_ends() {
    let b = board(vec![
        run("a", 1, 50.0, json!({})),
        run("a", 2, 54.0, json!({})),
        run("a", 3, 40.0, json!({})),
    ]);
    let speed = only(&b).speed.as_ref().unwrap();
    assert_eq!(speed.samples, 3);
    assert_eq!(speed.run.id, "a-3");
    assert_eq!(
        speed.writing,
        Spread {
            median: 50.0,
            min: 40.0,
            max: 54.0
        }
    );
}

#[test]
fn a_new_engine_or_prompt_starts_a_fresh_group_instead_of_moving_the_median() {
    for change in [
        json!({"build":"b2"}),
        json!({"prompt":90}),
        json!({"cache":"q8_0"}),
        json!({"context":8192}),
        json!({"threads":4}),
    ] {
        let b = board(vec![
            run("a", 1, 90.0, json!({})),
            run("a", 2, 30.0, change),
        ]);
        let speed = only(&b).speed.as_ref().unwrap();
        assert_eq!((speed.samples, speed.writing.median), (1, 30.0));
        assert_eq!(speed.other_splits, 0);
    }
}

#[test]
fn the_fastest_split_represents_a_file_and_the_rest_are_counted() {
    let b = board(vec![
        run("a", 1, 52.0, json!({})),
        run("a", 2, 16.0, json!({"layers":16})),
        run("a", 3, 9.0, json!({"layers":0,"backend":"cpu"})),
    ]);
    let speed = only(&b).speed.as_ref().unwrap();
    assert_eq!((speed.run.layers, speed.other_splits), (33, 2));
}

#[test]
fn an_import_ranks_only_until_the_app_has_its_own_test() {
    let import = || run("a", 1, 99.0, json!({"method":"llama-bench","repeats":3}));
    let alone = board(vec![import()]);
    assert_eq!(
        only(&alone).speed.as_ref().unwrap().run.method,
        "llama-bench"
    );
    let b = board(vec![import(), run("a", 2, 52.0, json!({}))]);
    let speed = only(&b).speed.as_ref().unwrap();
    assert_eq!((speed.run.id.as_str(), speed.samples), ("a-2", 1));
}

#[test]
fn another_computer_or_card_never_enters_the_table() {
    let b = board(vec![
        run("a", 1, 50.0, json!({"cpu":"Someone Else"})),
        run("b", 2, 50.0, json!({"gpu":"Bigger Card"})),
        run("c", 3, 50.0, json!({})),
    ]);
    assert_eq!((b.tests, b.elsewhere), (1, 2));
    assert_eq!(only(&b).identity, "c");
}

#[test]
fn an_unfinished_or_misplaced_sample_has_no_speed() {
    let environment = |status: &str| json!({"environment":{"platform":"linux","arch":"x86_64","threads":16,"driver":"1","status":status}});
    for change in [
        json!({"output":40}),
        json!({"depth":4096}),
        json!({"reportedLayers":12}),
        json!({"method":"something else"}),
        environment("conflict"),
        environment("device"),
    ] {
        assert!(board(vec![run("a", 1, 50.0, change)]).rows.is_empty());
    }
    assert_eq!(
        board(vec![run("a", 1, 50.0, environment("stable"))])
            .rows
            .len(),
        1
    );
}

#[test]
fn a_shorter_pass_cannot_replace_the_deeper_test() {
    let b = board(vec![
        run("a", 1, 50.0, checks(Level::Deep, 1)),
        run("a", 2, 50.0, checks(Level::Quick, 0)),
        run("a", 3, 50.0, checks(Level::Json, 0)),
    ]);
    let answers = only(&b).answers.as_ref().unwrap();
    assert_eq!(answers.run, "a-1");
    assert_eq!((answers.passed, answers.expected), (5, 6));
}

#[test]
fn memory_uses_only_tests_that_recorded_it() {
    let b = board(vec![
        run(
            "a",
            1,
            50.0,
            json!({"memoryChange":{"vramBytes":4000,"ramBytes":100}}),
        ),
        run("a", 2, 50.0, json!({"memoryChange":{"vramBytes":6000}})),
        run("a", 3, 50.0, json!({})),
    ]);
    let speed = only(&b).speed.as_ref().unwrap();
    assert_eq!(speed.samples, 3);
    assert_eq!(speed.vram.unwrap().median, 5000.0);
    assert_eq!(speed.ram.unwrap().median, 100.0);
}

#[test]
fn an_empty_profile_is_an_empty_board() -> Result<()> {
    let root = tempfile::tempdir()?;
    let b = read(root.path(), &machine())?;
    assert_eq!((b.tests, b.elsewhere, b.rows.len()), (0, 0, 0));
    Ok(())
}

#[test]
fn a_failed_sensor_reading_is_an_error_and_never_an_empty_history() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut m = machine();
    m.unavailable = true;
    assert!(read(root.path(), &m).is_err());
    Ok(())
}
