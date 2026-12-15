use super::*;
use serde_json::json;
use std::fs;

#[test]
fn a_joined_digest_cannot_relabel_an_archived_test() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = History::open(root.path())?;
    let cat = Catalog::bundled()?;
    let path = root.path().join("result.json");
    let mut report: Value = serde_json::from_str(include_str!("../../../Baseline.json"))?;
    // Keep the 9B primary digest and all its original measurements.
    report["meta"]["files"] = json!([{"sha256": cat.get("q4-35")?.identity()}]);
    fs::write(&path, serde_json::to_vec(&report)?)?;
    let result = db.import(&path, &cat)?;
    assert_eq!((result.added, result.skipped), (0, 1));
    assert!(db.list()?.is_empty());

    // A rejected file must not occupy the IDs of the genuine measurements.
    fs::write(&path, include_str!("../../../Baseline.json"))?;
    assert_eq!(db.import(&path, &cat)?.added, 4);
    let single = cat.get("q35-9")?;
    let runs = db.list()?;
    assert_eq!(runs.len(), 4);
    assert!(runs.iter().all(|r| r.for_variant(single)));
    Ok(())
}

#[test]
fn legacy_writers_keep_their_own_primary_digest_conventions() -> Result<()> {
    let cat = Catalog::bundled()?;
    let single = cat.get("q35-9")?.identity();
    let upper = single.to_ascii_uppercase();
    for meta in [
        json!({"sha256": upper}),
        json!({"files": [{"sha256": upper}]}),
        json!({"shardSha256": [upper]}),
        json!({"sha256": upper, "shardSha256": [single], "files": [{"sha256": single}]}),
    ] {
        assert_eq!(legacy_model(&meta, &cat)?.identity(), single);
    }
    let split = cat.get("q4-35")?;
    let first = split.files[0].sha256.to_ascii_uppercase();
    let second = &split.files[1].sha256;
    let files = json!([{"sha256": first}, {"sha256": second}]);
    let manifest: Value = serde_json::from_str(include_str!("../../../qwen4/files.json"))?;
    for meta in [
        json!({"files": files}),
        json!({"shardSha256": [first, second]}),
        json!({"sha256": "A".repeat(64), "files": files}),
        json!({"sha256": first, "source": "native", "shardSha256": [first, second]}),
        json!({"sha256": first, "source": manifest}),
        json!({"sha256": first, "files": files, "shardSha256": [split.files[0].sha256, second]}),
    ] {
        assert_eq!(legacy_model(&meta, &cat)?.identity(), split.identity());
    }
    Ok(())
}

#[test]
fn missing_repeated_reordered_or_contradictory_parts_do_not_match() -> Result<()> {
    let cat = Catalog::bundled()?;
    let single = cat.get("q35-9")?.identity();
    let split = cat.get("q4-35")?;
    let first = &split.files[0].sha256;
    let second = &split.files[1].sha256;
    let files = json!([{"sha256": first}, {"sha256": second}]);
    for meta in [
        json!({}),
        json!({"sha256": split.identity()}),
        json!({"shardSha256": [split.identity()]}),
        json!({"files": [{"sha256": split.identity()}]}),
        json!({"sha256": first}),
        json!({"shardSha256": [second, first]}),
        json!({"files": [{"sha256": first}, {"sha256": first}]}),
        json!({"sha256": single, "files": files}),
        json!({"sha256": first, "files": [{"sha256": single}]}),
        json!({"sha256": second, "shardSha256": [first, second]}),
        json!({"sha256": second, "source": {"files": files}}),
        json!({"files": files, "shardSha256": [second, first]}),
        json!({"files": files, "source": {"files": [{"sha256": single}]}}),
        json!({"sha256": "a".repeat(64), "shardSha256": [first, second], "files": files}),
    ] {
        assert!(legacy_model(&meta, &cat).is_err(), "{meta}");
    }
    Ok(())
}

#[test]
fn malformed_optional_fields_never_fall_back_to_other_digests() -> Result<()> {
    let cat = Catalog::bundled()?;
    let single = cat.get("q35-9")?.identity();
    for bad in [
        json!(null),
        json!({}),
        json!([]),
        json!([null]),
        json!(single),
    ] {
        for meta in [
            json!({"sha256": single, "files": bad}),
            json!({"sha256": single, "shardSha256": bad}),
            json!({"files": [{"sha256": single}], "shardSha256": bad}),
            json!({"shardSha256": [single], "source": {"files": bad}}),
        ] {
            assert!(legacy_model(&meta, &cat).is_err(), "{meta}");
        }
    }
    let split = cat.get("q4-35")?;
    for bad in [
        json!(null),
        json!(42),
        json!("a".repeat(63)),
        json!("g".repeat(64)),
        json!(split.identity()),
    ] {
        let meta = json!({"sha256": bad, "files": split.files});
        assert!(legacy_model(&meta, &cat).is_err(), "{meta}");
    }
    Ok(())
}
