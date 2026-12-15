// Name one unambiguous source line and either the last marker or the number of lines.
export function manual(excerpt) {
  const app = 'desktop/src/app.ts'
  const bridge = 'desktop/src/bridge.ts'
  const plan = 'native/src/plan.rs'
  const evidence = 'native/src/plan/evidence.rs'
  const session = 'native/src/session.rs'
  const shell = 'desktop/src-tauri/src/main.rs'
  const history = 'native/src/history.rs'
  const sensors = 'native/sensors/src/lib.rs'
  const thermal = excerpt('native/sensors/src/nvidia.rs', 'gpu.temperature = device', 4)

  const system = [
    {
      id: 'sensors', label: 'Sensors', title: 'What can this PC spare?',
      what: 'Gauge checks the CPU, memory, disk and graphics cards. It can recommend a model offline.',
      why: 'Each GPU gets its own reading. Two cards can have different amounts of free memory and support different runtimes.',
      reject: 'Adding every card together could recommend a file too large for the card that runs it.',
      snippet: excerpt(sensors, 'let primary = nvidia::adapters()', 6),
      note: 'DXGI checks for more devices on Windows. Linux uses DRM. The separate Metal path handles Apple’s shared memory.'
    },
    {
      id: 'library', label: 'Library', title: 'Is the file already here?',
      what: 'The catalog names exact versions of model files. Gauge looks in linked folders and common model caches for a local copy.',
      why: 'A GGUF file stores learned weights and metadata. Size is a quick first check. Only a matching hash confirms the bytes.',
      reject: 'Trusting a model name would mix different quantizations. Searching the entire drive would touch unrelated folders.',
      snippet: excerpt('native/src/library.rs', 'if let Some(file) = [', 7),
      note: 'For models stored elsewhere, open Setup details and choose a model folder. All pieces of a split model need to be present.'
    },
    {
      id: 'plan', label: 'Planner', title: 'Which setup goes first?',
      what: 'One Rust function gathers the snapshot, local files and earlier measurements. The desktop and the command line share this decision.',
      why: 'The planner estimates space for weights, context and working buffers, then leaves room for other apps. Changing the context changes the budget.',
      reject: 'Testing every candidate up front would spend bandwidth and time before the user had agreed to a download.',
      snippet: excerpt(plan, 'let machine = gauge_sensors::preflight(root)', 6),
      note: 'The choose function returns a proposal. Only a completed test can supply a new measurement.',
      deeper: {
        label: 'How one model wins the recommendation',
        sections: [
          {
            text: 'First compare whether the setups can run. Then put passed checks ahead of unknowns, and unknowns ahead of failures. A fast result cannot make a failed check disappear.',
            snippet: excerpt(evidence, '        a.blocked', 'Priority::Balanced =>')
          },
          {
            text: 'Balanced breaks ties by preferring local files, then comparable speed evidence, then full placement on the selected device. Each comparison only matters if every previous one tied.',
            snippet: excerpt(evidence, '        a.installed', 'self.bytes.cmp(&other.bytes)')
          },
          {
            text: 'An old rate can be useful to see on Home. Ranking by speed requires a matching setup and the same detected app categories. A different runtime, cache or context can change the rate.',
            snippet: excerpt(evidence, 'let matching = runs.iter()', '.map_or(0.0')
          },
          {
            text: 'The first test duration is an allowance. It uses assumptions about disk speed, startup and token generation before a matching elapsed time exists. It excludes download time.',
            snippet: excerpt('desktop/src/prediction.ts', 'const bytes = s.model.files.reduce', 'const seconds =')
          }
        ]
      }
    },
    {
      id: 'screen', label: 'Desktop', title: 'Click “Test this model”',
      what: 'The desktop switches to a progress view and sends the displayed setup to the native app. This guide steps through the code without running a model.',
      why: 'TypeScript handles the interaction. Tauri hosts it in the system webview, so a user can start without a terminal or a separate web server.',
      reject: 'A Node dashboard required extra setup. Shipping a second browser engine with Electron cost more disk space in the packaging trial.',
      snippet: excerpt(app, 'async function start(job:', 'await poll(turn, job)'),
      note: 'The turn counter ties the response to this click. An older response must not replace a newer screen.'
    },
    {
      id: 'guard', label: 'Command', title: 'What did the user agree to?',
      what: 'A typed message carries the exact file fingerprints, device, runtime, settings and download sizes from TypeScript to Rust.',
      why: 'The native side can check the offer against current conditions. The user may have opened a game since the recommendation.',
      reject: 'Taking an arbitrary shell command from the interface would let it launch a different executable or spend more bytes than shown.',
      snippet: excerpt(bridge, 'start: (h: Home', '}}),'),
      note: 'The offer includes a job. A test measures output. Chat is a separate request to keep a model available.'
    },
    {
      id: 'files', label: 'Verification', title: 'Read every byte back',
      what: 'Gauge checks free space, can resume a partial transfer and verifies the full file on disk before accepting it.',
      why: 'SHA-256 is a fingerprint of the exact bytes. The catalog pins a fingerprint for every part and the runtime has separate release checks.',
      reject: 'Checking only the last chunk could accept an old corrupt prefix. A successful network response alone proves very little.',
      snippet: excerpt('native/acquire/src/download.rs', 'let actual = hash(&mut file', 5),
      note: 'This reset targets the private partial download. A pre-existing model in another application’s cache is left alone.'
    },
    {
      id: 'runtime', label: 'llama.cpp', title: 'Read, then write',
      what: 'The runtime is the program that computes with the weights. It processes the prompt and generates an answer a token at a time.',
      why: 'The prompt and the reply stress different parts of the machine. A single tokens-per-second number would hide which phase took the time.',
      reject: 'Reporting how quickly the model read the question as its writing speed would wildly understate the wait.',
      snippet: excerpt('native/runner/src/stream.rs', 'let prompt = count(&t[', 4),
      note: 'The runtime reports both rates. Gauge separately times the first nonempty output, which can include reasoning or a tool call.'
    },
    {
      id: 'archive', label: 'History', title: 'Save the evidence locally',
      what: 'Gauge writes the measurement to SQLite. A row preserves the file identity, hardware, runtime, settings and what was actually measured.',
      why: 'The primary key makes repeat imports safe. A previous speed measurement can remain useful even when it had no answer checks.',
      reject: 'Seeding personal history with a public sample would make another computer’s speed look like yours.',
      snippet: excerpt(history, 'pub fn store(&self, run:', 7),
      note: 'Missing older results? In Test history, choose Import earlier Gauge results and pick the original runs folder. Model files alone carry no test history.'
    },
    {
      id: 'verdict', label: 'Result', title: 'How long will a reply take?',
      what: 'The result turns measured writing speed into the time for a 500-token reply. Startup and reading the prompt take additional time.',
      why: 'The measurement answers a speed question. A correctness check has to grade the output before anyone can make a claim about answer quality.',
      reject: 'A combined score can reward fast invalid code. The coding study in Concepts shows exactly how this can go wrong.',
      snippet: excerpt('desktop/src/format.ts', 'export function writing(', 4),
      note: 'The estimate divides output length by the recorded rate. It assumes speed stays roughly constant over the reply.'
    },
  ]

  const [hardware, , , screen, command, files, runtime, archive, result] = system
  const test = [
    screen, command,
    {
      id: 'guard', title: 'Hand the request to Rust',
      what: 'Tauri exposes a short list of native commands to the webview. The start command receives the offer as a Rust structure.',
      why: 'The application decides where its data lives. The message can name a catalog entry but cannot pick an arbitrary executable.',
      snippet: excerpt(shell, 'fn start(app:', 5),
      note: 'This starts a worker thread. The command returns before the benchmark finishes so the app can still respond to Cancel.'
    },
    {
      id: 'guard', title: 'Reserve the session',
      what: 'The worker holds a lock in the local profile before doing any expensive work. A second Gauge job using this profile cannot start.',
      why: 'Concurrent inference can distort both measurements. A lock in a single browser tab would miss the CLI.',
      snippet: excerpt(session, 'let _lock = lease(root)', 7),
      note: 'The code pins the selected file, rebuilds the plan against fresh readings and compares it with the offer.'
    },
    {
      id: 'plan', title: 'Did anything change?',
      what: 'The new plan must agree on file, compute backend, device, layer count and runtime. A smaller download is fine. A larger one requires a new decision.',
      why: 'An app can occupy GPU memory or a model can disappear between the recommendation and the click. A silent settings change would invalidate the comparison.',
      snippet: excerpt(session, 's.model.id == self.model', 's.runtime_bytes <= self.runtime_bytes'),
      note: 'The following checks also reject a busy machine or insufficient space.'
    },
    {
      id: 'files', title: 'Choose executable code separately',
      what: 'The runtime is a release of llama.cpp for a particular operating system, processor architecture and compute backend. The model is data.',
      why: 'The release check covers the expected set of files and their contents. A familiar executable name is insufficient.',
      snippet: excerpt('native/acquire/src/runtime.rs', 'let mut contents = Sha256::new()', 9),
      note: 'Gauge hashes each file and compares a digest of the ordered hashes against the pinned bundle.'
    },
    files,
    {
      id: 'sensors', title: 'Check memory again after the transfer',
      what: 'After a long download the first snapshot can be stale. Gauge repeats the busy check and estimates placement again for the same layer count.',
      why: 'A game launched during a download could have claimed the memory reserved for the test.',
      snippet: excerpt(session, 'let m = gauge_sensors::preflight(root)', 6),
      note: 'A new memory estimate is still an estimate. The runtime can reject an allocation even after this check passes.'
    },
    {
      id: 'runtime', title: 'Launch a private server',
      what: 'Gauge starts llama-server as its own child process. Each run gets a fresh key and a local endpoint. Gauge tracks the child and waits for it to become ready.',
      why: 'Asking the operating system for a port avoids hard-coding one that a different local application may already use.',
      snippet: excerpt('native/runner/src/launch.rs', 'cmd.env("LLAMA_API_KEY"', 8),
      note: '127.0.0.1 stays on this computer. The zero port requests a free port. The server runs offline without its own web interface.'
    },
    {
      id: 'runtime', title: 'Send the same writing task',
      what: 'The speed probe asks the model to explain how a bicycle turns. It caps the reply and requests a fresh prompt evaluation.',
      why: 'Holding the prompt and generation settings fixed makes a repeat easier to interpret. Different tokenizers may still break the text into different pieces.',
      snippet: excerpt(session, 'let answer = server.stream(', 6),
      note: 'The message uses an OpenAI-compatible format. It goes to llama.cpp on this PC. The token cap limits the reply and cannot guarantee a complete explanation.'
    },
    runtime,
    {
      id: 'archive', title: 'Release the model before saving',
      what: 'When the measurement succeeds, the test drops the server and marks the saving stage. It stores the completed record under an ID tied to the timestamp and file fingerprint.',
      why: 'The model need not occupy graphics memory while someone reads a result. Starting a chat is a separate action.',
      snippet: excerpt(session, 'let mut run = measure(', 'db.store(&run)'),
      note: 'An error or cancellation before saving returns through the cleanup path. Incomplete timings cannot become a completed result.'
    },
    { ...archive, note: 'A failed database operation stops the test from claiming a saved result.' },
    {
      id: 'screen', title: 'Cross back into the desktop',
      what: 'The interface asks the native side for progress. A complete test must carry a measurement before the desktop renders a result.',
      why: 'A cancellation and a crash both need their own path. Neither constitutes a slow but successful run.',
      snippet: excerpt(app, "case 'complete':", 6),
      note: 'The screen updates its in-memory history and passes the saved run to the result renderer.'
    },
    result,
    {
      id: 'verdict', title: 'What did the test prove?',
      what: 'You know how fast the model writes. You still need a task with a verifiable answer before trusting it to fix a bug.',
      why: '“Use this model” starts a separate local chat. Keeping the server loaded after a speed probe would tie up memory while you read.',
      snippet: excerpt('desktop/src/views.ts', 'export function result(', 6),
      note: 'To see what a quality check adds, open the patch comparison under the system map.'
    }
  ]

  const sensor = [
    {
      id: hardware.id, title: 'Ask the NVIDIA driver',
      what: 'Follow one temperature from the graphics card to the desktop. This path uses NVML, NVIDIA’s management library.',
      why: 'The driver reports degrees Celsius. A missing sensor gives None. A stale reading would obscure the failure.',
      snippet: thermal,
      note: 'The Rust call converts a successful reading to a number. An error takes the empty branch.'
    },
    {
      id: hardware.id, title: 'Check the unit and range',
      what: 'Each optional reading is checked independently. An implausible temperature disappears while a valid fan reading remains usable.',
      why: 'Zero fan speed can be real on a cool GPU. A missing fan sensor needs a different display.',
      snippet: excerpt('native/sensors/src/gpu.rs', 'self.temperature = self.temperature', 3),
      note: 'These are broad input sanity checks. They do not specify safe operating temperatures.'
    },
    {
      id: 'guard', title: 'Preserve the missing value',
      what: 'Rust stores this sample as a Gpu field inside Machine. The object carries its capture time in Unix milliseconds.',
      why: 'Serde converts None to JSON null. The desktop can distinguish an absent reading from a numeric zero.',
      snippet: excerpt(sensors, 'pub temperature:', 5),
      note: 'Thermal limit and fan are separate fields. A percentage for the fan cannot be interpreted as rotations per minute.'
    },
    {
      id: 'guard', title: 'Read counters away from the UI',
      what: 'The sample command obtains the local profile and reads hardware counters on a blocking worker. Tauri returns the resulting Machine to the webview.',
      why: 'A driver may respond slowly. The worker keeps that wait away from rendering and input handling.',
      snippet: excerpt(shell, 'async fn sample(app:', 6),
      note: 'The JavaScript side gets serializable fields. It has no need for a driver handle.'
    },
    {
      id: 'screen', title: 'Refresh the active view',
      what: 'The desktop requests a snapshot while Home is visible. Only the current recommendation gets the update.',
      why: 'Another screen may have opened while the worker was reading hardware counters. That snapshot would now belong to the wrong view.',
      snippet: excerpt(app, 'const machine = await api.sample()', 2),
      note: 'This guard also keeps monitoring separate from the test result in history.'
    },
    {
      id: 'screen', title: 'Show a number or a reason',
      what: 'The instrument formats the selected GPU’s temperature for reading. The underlying snapshot retains its original precision.',
      why: 'The missing state stays visible. A made-up zero would suggest a perfectly cold card.',
      snippet: excerpt('desktop/src/instrument.ts', "const temp = document.querySelector", 2),
      note: 'The display is only as fresh as the timestamp on that sample.'
    }
  ]

  const cli = [
    {
      id: 'plan', title: 'Get the same proposal from the CLI',
      what: 'With the CLI installed, run “gauge recommend” to print local hardware, the selected model and proposed settings as JSON.',
      why: 'Defaults start in Rust. The desktop can also supply remembered preferences, so compare matching choices when you compare the two entry points.',
      snippet: excerpt('native/src/main.rs', 'Command::Recommend {', 'Ok(serde_json::to_value(home)?)'),
      note: 'The command reads the profile and machine, then calls the same plan builder as Home. It does not start the model.'
    },
    {
      id: 'guard', title: 'Start the same worker',
      what: 'The “gauge test” command runs a real benchmark. By default it stops when a model or runtime download would be needed.',
      why: 'The CLI can print progress separately from its JSON result. Sharing the worker keeps the lock, file checks and database rules consistent.',
      snippet: excerpt('native/src/main.rs', 'let bytes = home.setup.model_bytes', 7),
      note: 'Review the setup before adding --download. This flag allows a download for the current plan. It does not preserve a previous quote across shell commands.'
    },
    {
      id: 'archive', title: 'Where did the 9B test go?',
      what: 'The old dashboard looked for runs beside its own checkout. A second copy on the same PC could see the model and still miss its measurements.',
      why: 'Every part of the original model must match the catalog in order. Skipping an unknown file set is safer than assigning another model’s timing.',
      snippet: excerpt(history, 'let identity = hashes.join', '.context('),
      note: 'Use “gauge import” with the old results folder to bring in compatible tests. Use “gauge link” with the weights folder to find model files.'
    }
  ]

  const edits = [
    {
      label: 'CLI help', title: 'Say what a recommendation costs',
      what: 'Try this edit first. The desktop and CLI both call the Rust planner. Make it clear in the command-line help that a recommendation does not download weights.',
      snippet: excerpt('native/src/main.rs', /^\s+Recommend \{$/, 5, -1),
      edit: 'Replace the documentation line above Recommend with this line.',
      patch: '    /// Suggest a setup from memory and local tests without downloading model files.',
      check: 'cargo run --manifest-path native/Cargo.toml -- --help',
      expect: 'Look for the new sentence beside recommend. The subcommand name, options and JSON output should stay unchanged.'
    },
    {
      label: 'Missing sensor', title: 'Keep a real zero',
      what: 'Extend the sensor regression test. It has a valid zero for used memory alongside missing and impossible readings.',
      snippet: excerpt('native/sensors/src/nvidia.rs', 'assert_eq!(incomplete.free', 4),
      edit: 'Add this assertion after the line that checks used memory.',
      patch: '        assert_eq!(incomplete.temperature, None);',
      check: 'cargo test --manifest-path native/sensors/Cargo.toml fallback_retains',
      expect: 'On Windows or Linux the fixture should pass with no real GPU. A broken parser that turns unreadable temperatures into zero should fail.'
    },
    {
      label: 'File identity', title: 'Catch an extra shard',
      what: 'An earlier report may have a correct first file but a different set of parts. Check that import matches the entire ordered set.',
      snippet: excerpt(history, 'let mut wrong: Value', 3),
      edit: 'Insert these lines immediately before the existing assignment to the wrong hash. The original report has one part.',
      patch: '        let mut extra = wrong.clone();\n        extra["meta"]["shardSha256"] = serde_json::json!([\n            wrong["meta"]["sha256"], "0".repeat(64)\n        ]);\n        assert!(legacy(extra, &cat).is_err());',
      check: 'cargo test --manifest-path native/Cargo.toml archive_import',
      expect: 'The extra part changes the identity. No incomplete match should enter the database.'
    },
    {
      label: 'Catalog validation', title: 'Reject a broken fingerprint',
      what: 'An entry missing part of its SHA-256 could never be verified. Reject it while loading the catalog.',
      snippet: excerpt('native/src/catalog.rs', 'c.models.pop();', 3),
      edit: 'Insert this independent case after pop. Clone the valid catalog so the existing unsafe-path test still exercises only its own condition.',
      patch: '        let mut short = c.clone();\n        short.models[0].files[0].sha256.pop();\n        assert!(Catalog::parse(&serde_json::to_string(&short).unwrap()).is_err());',
      check: 'cargo test --manifest-path native/Cargo.toml only_safe_pinned',
      expect: 'The malformed digest should fail validation even though the rest of the entry is unchanged.'
    },
    {
      label: 'Memory estimate', title: 'Explain a missing memory reading',
      what: 'Make the blocked state actionable without promising that a retry will fix a driver problem.',
      snippet: excerpt('desktop/src/format.ts', "case 'memoryUnknown':", 1),
      edit: 'Replace only the message for this case. Leave the condition intact.',
      patch: "    case 'memoryUnknown': return 'Gauge could not read free memory. Check available RAM in your system monitor, then choose Check again.'",
      check: 'pnpm --dir desktop run check',
      expect: 'The TypeScript check should pass with the desktop dependencies installed. Trigger the missing-memory case and confirm the text fits in a narrow window.'
    }
  ]
  return { system, test, sensor, cli, edits }
}
