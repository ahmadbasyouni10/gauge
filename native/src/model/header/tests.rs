use super::*;
use crate::catalog::Catalog;

fn string(value: &str) -> Vec<u8> {
    let mut data = (value.len() as u64).to_le_bytes().to_vec();
    data.extend(value.as_bytes());
    data
}

fn field(key: &str, kind: u32, body: &[u8]) -> Vec<u8> {
    let mut data = string(key);
    data.extend(kind.to_le_bytes());
    data.extend(body);
    data
}

fn num(key: &str, value: u32) -> Vec<u8> {
    field(key, 4, &value.to_le_bytes())
}

fn array(key: &str, kind: u32, count: u64, values: &[u8]) -> Vec<u8> {
    let mut body = kind.to_le_bytes().to_vec();
    body.extend(count.to_le_bytes());
    body.extend(values);
    field(key, 9, &body)
}

fn sample() -> (Variant, Vec<Vec<u8>>) {
    let mut model = Catalog::bundled().unwrap().get("q35-08").unwrap().clone();
    model.quant = "Q4_K_S".into();
    let fields = vec![
        field("general.type", 8, &string("model")),
        num("general.file_type", 14),
        num("qwen35.context_length", 4096),
        num("qwen35.block_count", 24),
        field("general.architecture", 8, &string("qwen35")),
    ];
    (model, fields)
}

fn fixture(fields: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = b"GGUF".to_vec();
    bytes.extend(3u32.to_le_bytes());
    bytes.extend(1u64.to_le_bytes());
    bytes.extend((fields.len() as u64).to_le_bytes());
    bytes.extend(fields.iter().flatten());
    bytes.extend([0; 64]); // Stand-in for the directory and tensor data.
    bytes
}

fn check(model: &Variant, bytes: &[u8]) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("private-filename.gguf");
    std::fs::write(&path, bytes)?;
    let mut model = model.clone();
    model.files[0].bytes = bytes.len() as u64;
    let result = check_layout(&path, &model, 4096, &AtomicBool::default());
    if let Err(error) = &result {
        assert!(!format!("{error:#}").contains("private-filename"));
    }
    result
}

#[test]
fn streams_past_tokenizer_arrays_and_reads_later_fields() -> Result<()> {
    let (model, mut fields) = sample();
    let mut tokens = string("");
    tokens.extend(string(&"a".repeat(70000)));
    fields.insert(0, array("tokenizer.ggml.tokens", 8, 2, &tokens));
    fields.insert(1, array("tokenizer.ggml.scores", 6, 2, &[0; 8]));
    fields.push(num("general.alignment", 32));
    let mut bytes = fixture(&fields);
    check(&model, &bytes)?;
    bytes[4] = 2;
    check(&model, &bytes)
}

#[test]
fn accepts_single_and_merged_files_only_with_consistent_split_metadata() {
    let (model, fields) = sample();
    for (index, count, total, valid) in [
        (0, 1, 1, true),
        (0, 0, 1, true),
        (0, 2, 1, false),
        (1, 1, 1, false),
        (0, 0, 2, false),
    ] {
        let mut marked = fields.clone();
        marked.push(field("split.no", 2, &[index, 0]));
        marked.push(field("split.count", 2, &[count, 0]));
        marked.push(field("split.tensors.count", 5, &[total, 0, 0, 0]));
        assert_eq!(check(&model, &fixture(&marked)).is_ok(), valid);
    }
}

#[test]
fn requires_the_exact_precision_and_reviewed_layout() -> Result<()> {
    let (mut model, mut fields) = sample();
    for i in 0..fields.len() {
        let mut missing = fields.clone();
        missing.remove(i);
        assert!(check(&model, &fixture(&missing)).is_err());
    }
    for (index, wrong) in [
        (0, field("general.type", 8, &string("adapter"))),
        (0, field("general.type", 8, &string("mmproj"))),
        (1, num("general.file_type", 15)),
        (1, field("general.file_type", 5, &14i32.to_le_bytes())),
        (2, num("qwen35.context_length", 4095)),
        (3, num("qwen35.block_count", 25)),
        (3, num("qwen2.block_count", 24)),
        (4, field("general.architecture", 8, &string("qwen2"))),
    ] {
        let mut altered = fields.clone();
        altered[index] = wrong;
        assert!(check(&model, &fixture(&altered)).is_err());
    }
    model.quant = "IQ3_XXS".into();
    assert!(check(&model, &fixture(&fields)).is_err());
    model.quant = "BF16".into();
    fields[1] = num("general.file_type", 32);
    check(&model, &fixture(&fields))?;
    model.experts = 128;
    assert!(check(&model, &fixture(&fields)).is_err());
    fields.push(num("qwen35.expert_count", 128));
    check(&model, &fixture(&fields))?;
    model.experts = 0;
    assert!(check(&model, &fixture(&fields)).is_err());
    Ok(())
}

#[test]
fn rejects_implausible_counts_wrong_versions_and_truncated_headers() {
    let (model, fields) = sample();
    let good = fixture(&fields);
    for (offset, value) in [(0, 0), (4, 1), (4, 4), (8, 0), (16, 0), (16, 255)] {
        let mut bytes = good.clone();
        bytes[offset] = value;
        assert!(check(&model, &bytes).is_err());
    }
    for offset in [8, 16, 24] {
        let mut bytes = good.clone();
        bytes[offset..offset + 8].fill(255);
        assert!(check(&model, &bytes).is_err());
    }
    for len in [0, 7, 23, good.len() - 65, good.len() - 40] {
        assert!(check(&model, &good[..len]).is_err());
    }
}

#[test]
fn checks_every_key_even_after_all_required_fields() {
    let (model, fields) = sample();
    for bad in [
        fields[0].clone(),
        field("split.count", 2, &[1, 0]),
        num("general.alignment", 3),
        field("adapter.type", 8, &string("lora")),
        field("split.count\0hidden", 2, &[1, 0]),
        field("unknown", 13, &[]),
        array("nested", 9, 0, &[]),
        field("huge", 8, &u64::MAX.to_le_bytes()),
        field("truncated", 8, &128u64.to_le_bytes()),
        array("array", 8, u64::MAX, &[]),
        array("array", 12, 2_000_001, &[]),
    ] {
        let mut altered = fields.clone();
        altered.push(bad);
        assert!(check(&model, &fixture(&altered)).is_err());
    }
}

#[test]
fn a_large_file_does_not_raise_the_metadata_budget() -> Result<()> {
    let (mut model, mut fields) = sample();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("private-filename.gguf");
    let cancel = AtomicBool::default();
    let error = check_layout(&path, &model, 4096, &cancel).unwrap_err();
    assert!(!format!("{error:#}").contains("private-filename"));
    fields.push(field("oversized", 8, &MAX_HEADER.to_le_bytes()));
    std::fs::write(&path, fixture(&fields))?;
    model.files[0].bytes = MAX_HEADER + 4096;
    File::options()
        .write(true)
        .open(&path)?
        .set_len(model.bytes())?;
    let error = check_layout(&path, &model, 4096, &cancel).unwrap_err();
    assert_eq!(error.to_string(), INVALID);
    Ok(())
}

#[test]
fn cancellation_precedes_open_and_interrupts_large_values() {
    let (model, _) = sample();
    let cancel = AtomicBool::new(true);
    let err = check_layout(Path::new("absent"), &model, 4096, &cancel).unwrap_err();
    assert_eq!(err.to_string(), "Cancelled.");
    struct StopOnRead<'a>(&'a AtomicBool);
    impl Read for StopOnRead<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            assert!(!self.0.swap(true, Ordering::AcqRel));
            buf.fill(0);
            Ok(buf.len())
        }
    }
    cancel.store(false, Ordering::Release);
    let mut h = Header {
        input: BufReader::with_capacity(8, StopOnRead(&cancel)).take(16),
        cancel: &cancel,
    };
    assert_eq!(h.skip(16).unwrap_err().to_string(), "Cancelled.");
}
