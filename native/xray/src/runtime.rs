use crate::{
    Failure, Request,
    abi::*,
    record::{Graph, MAX_PROMPT, Recorder, Trace, c_string, matches_device, observe},
};
use anyhow::{Context, Result, bail, ensure};
use libloading::Library;
use std::{
    cell::UnsafeCell,
    ffi::CString,
    path::Path,
    ptr::{self, NonNull},
};

// Only the disposable worker loads native code. No executable name, library
// path, module search directory or plugin comes from a model's metadata.
pub(crate) fn capture(req: &Request) -> Result<Trace> {
    let (api, location) = bind(req).context(Failure::Runtime)?;
    let model = utf8_path(&req.model)?;
    // SAFETY: the verified bindings remain alive until the backend is freed.
    unsafe {
        (api.ggml_backend_load_all_from_path)(location.as_ptr());
        // A CPU device must be present. With no registered backends
        // llama_backend_init would search elsewhere.
        let device = select_device(&api, req).context(Failure::Backend)?;
        (api.llama_backend_init)();
        let result = evaluate(&api, req, device, &model);
        (api.llama_backend_free)();
        result
    }
}

fn bind(req: &Request) -> Result<(Api, CString)> {
    let dir = req.dir.canonicalize()?;
    let backend = &req.backend;
    let pin = gauge_acquire::runtime_plan(&dir, backend)?;
    ensure!(pin.id.starts_with("b13171-"), "Unexpected runtime ABI.");
    gauge_acquire::validate_runtime(&dir, backend)?;
    ensure!(
        std::env::var_os("GGML_BACKEND_PATH").is_none(),
        "Custom plugins are disabled."
    );
    let location = utf8_path(&dir)?;
    #[cfg(windows)]
    restrict_search(&dir)?;

    // SAFETY: absolute paths in the checked release, with the matching headers.
    // Keep all handles alive until the backend, model and context are closed.
    let api = unsafe {
        Api::bind(
            Library::new(dir.join(lib_name("ggml-base")))?,
            Library::new(dir.join(lib_name("ggml")))?,
            Library::new(dir.join(lib_name("llama")))?,
        )?
    };
    Ok((api, location))
}

fn lib_name(name: &str) -> String {
    use std::env::consts::{DLL_PREFIX, DLL_SUFFIX};
    format!("{DLL_PREFIX}{name}{DLL_SUFFIX}")
}

fn utf8_path(p: &Path) -> Result<CString> {
    Ok(CString::new(p.to_str().context("Invalid UTF-8 path.")?)?)
}

#[cfg(windows)]
fn restrict_search(dir: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::LibraryLoader::{
        AddDllDirectory, LOAD_LIBRARY_SEARCH_SYSTEM32, LOAD_LIBRARY_SEARCH_USER_DIRS,
        SetDefaultDllDirectories,
    };
    let wide = dir.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    // SAFETY: process-local policy, NUL-terminated absolute UTF-16 directory.
    // Keep it registered for the lifetime of this short-lived worker.
    unsafe {
        ensure!(
            SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS)
                != 0
                && !AddDllDirectory(wide.as_ptr()).is_null(),
            "Cannot restrict library search."
        );
    }
    Ok(())
}

fn select_device(api: &Api, req: &Request) -> Result<ggml_backend_dev_t> {
    let family = match req.backend.as_str() {
        "cuda" => "CUDA",
        "vulkan" => "Vulkan",
        "metal" => "MTL",
        "cpu" => "CPU",
        _ => bail!("Unsupported backend."),
    };
    let mut found = None;
    let mut cpu = false;
    // SAFETY: registry is loaded and unchanged during enumeration.
    unsafe {
        for i in 0..(api.ggml_backend_dev_count)() {
            let dev = (api.ggml_backend_dev_get)(i);
            ensure!(!dev.is_null(), "Missing device.");
            let id = c_string((api.ggml_backend_dev_name)(dev));
            cpu |= id == "CPU";
            if req.layers == 0 || !matches_device(&id, family) {
                continue;
            }
            if let Some(wanted) = req.gpu.as_deref() {
                let name = c_string((api.ggml_backend_dev_description)(dev));
                let base = name.split_once(" (RADV ").map_or(name.as_str(), |s| s.0);
                if !name.eq_ignore_ascii_case(wanted.trim())
                    && !base.eq_ignore_ascii_case(wanted.trim())
                {
                    continue;
                }
            }
            ensure!(found.replace(dev).is_none(), "Ambiguous device.");
        }
    }
    ensure!(cpu, "No CPU backend.");
    if req.layers == 0 {
        return Ok(ptr::null_mut());
    }
    found.context("Requested adapter missing.")
}

struct Handle<T>(NonNull<T>, unsafe extern "C" fn(*mut T));

impl<T> Handle<T> {
    unsafe fn own(raw: *mut T, free: unsafe extern "C" fn(*mut T)) -> Result<Self> {
        Ok(Self(NonNull::new(raw).context("Allocation failed.")?, free))
    }

    fn get(&self) -> *mut T {
        self.0.as_ptr()
    }
}

impl<T> Drop for Handle<T> {
    fn drop(&mut self) {
        // SAFETY: exclusive ownership of a successful allocation and matching destructor.
        unsafe { (self.1)(self.get()) }
    }
}

fn evaluate(
    api: &Api,
    req: &Request,
    device: ggml_backend_dev_t,
    model_path: &CString,
) -> Result<Trace> {
    let mut devices = [device, ptr::null_mut()];
    // Mirror b13171's --n-cpu-moe. Strings and the terminating entry must
    // outlive the model, including all error paths.
    let patterns = (0..req.cpu_experts)
        .map(|i| CString::new(format!(r"blk\.{i}\.ffn_(up|down|gate|gate_up)_(ch|)exps")))
        .collect::<Result<Vec<_>, _>>()?;
    let cpu = unsafe { (api.ggml_backend_cpu_buffer_type)() };
    let mut overrides: Vec<_> = patterns
        .iter()
        .map(|p| llama_model_tensor_buft_override {
            pattern: p.as_ptr(),
            buft: cpu,
        })
        .collect();
    overrides.push(llama_model_tensor_buft_override {
        pattern: ptr::null(),
        buft: ptr::null_mut(),
    });

    // SAFETY: each object drops before the dependencies it borrows. The
    // callback is synchronous and only mutates the cell during llama_process.
    unsafe {
        let mut params = (api.llama_model_default_params)();
        params.devices = devices.as_mut_ptr();
        params.n_gpu_layers = req.layers as i32;
        params.split_mode = LLAMA_SPLIT_MODE_NONE;
        if req.cpu_experts > 0 {
            params.tensor_buft_overrides = overrides.as_ptr();
        }
        let model = Handle::own(
            (api.llama_model_load_from_file)(model_path.as_ptr(), params),
            api.llama_model_free,
        )?;
        let vocab = (api.llama_model_get_vocab)(model.get());
        ensure!(!vocab.is_null(), "Vocabulary unavailable.");
        let mut tokens = [0; MAX_PROMPT];
        let prompt = c"The next number after one is";
        let count = (api.llama_tokenize)(
            vocab,
            prompt.as_ptr(),
            prompt.to_bytes().len() as i32,
            tokens.as_mut_ptr(),
            tokens.len() as i32,
            true,
            false,
        );
        ensure!(
            (2..=MAX_PROMPT as i32).contains(&count),
            "Invalid token count."
        );

        let recorder = UnsafeCell::new(Recorder {
            api,
            layers: (api.llama_model_n_layer)(model.get()).try_into()?,
            active: None,
            failed: false,
        });
        let mut opts = (api.llama_context_default_params)();
        opts.n_ctx = req.context;
        opts.n_batch = MAX_PROMPT as u32;
        opts.n_ubatch = MAX_PROMPT as u32;
        opts.n_seq_max = 1;
        opts.n_threads = req.threads as i32;
        opts.n_threads_batch = opts.n_threads;
        opts.no_perf = true;
        opts.offload_kqv = req.layers > 0;
        opts.op_offload = req.layers > 0;
        opts.type_k = match req.cache.as_str() {
            "f16" => GGML_TYPE_F16,
            "bf16" => GGML_TYPE_BF16,
            "q8_0" => GGML_TYPE_Q8_0,
            "q4_0" => GGML_TYPE_Q4_0,
            _ => bail!("Unsupported cache format."),
        };
        opts.type_v = opts.type_k;
        if req.cache.starts_with('q') {
            opts.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
        }
        opts.cb_eval = Some(observe);
        opts.cb_eval_user_data = recorder.get().cast();
        let ctx = Handle::own(
            (api.llama_init_from_model)(model.get(), opts),
            api.llama_free,
        )?;
        let batch = Handle::own(
            (api.llama_batch_ext_init)(ctx.get()),
            api.llama_batch_ext_free,
        )?;
        let sampler = Handle::own((api.llama_sampler_init_greedy)(), api.llama_sampler_free)?;
        let run = |input: &[llama_token], offset: i32| -> Result<Graph> {
            (api.llama_batch_ext_clear)(batch.get());
            for (index, &token) in input.iter().enumerate() {
                let pos = index as i32 + offset;
                let slot = (api.llama_batch_ext_add_token)(batch.get(), 0, token);
                ensure!(
                    slot >= 0
                        && (api.llama_batch_ext_set_pos)(batch.get(), slot, &pos)
                        && (api.llama_batch_ext_set_output_logits)(
                            batch.get(),
                            slot,
                            index + 1 == input.len()
                        ),
                    "Could not fill batch."
                );
            }
            (*recorder.get()).active = Some(Graph::default());
            let status = (api.llama_process)(ctx.get(), LLAMA_PROCESS_TYPE_DECODE, batch.get());
            (api.llama_synchronize)(ctx.get());
            ensure!(
                status == 0 && !(*recorder.get()).failed,
                "Forward pass interrupted."
            );
            (*recorder.get()).active.take().context("Missing graph.")
        };
        let prefill = run(&tokens[..count as usize], 0)?;
        let token = (api.llama_sampler_sample)(sampler.get(), ctx.get(), -1);
        ensure!(token >= 0, "No next token.");
        let decode = run(&[token], count)?;
        Ok(Trace {
            prompt_tokens: count as u32,
            prefill,
            decode,
        })
    }
}
