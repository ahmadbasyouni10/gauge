// These paths share Gauge's native launch checks. Only the study grades
// submissions. Pasted code never enters a task, report or model ranking.
export function codingPaths(excerpt) {
  const compare = 'native/src/compare.rs'
  const advice = 'native/src/coding_advice.rs'
  const runner = 'coding/runner.mjs'
  const desktop = 'desktop/src/coding.ts'
  const access = 'desktop/src-tauri/src/coding.rs'
  const form = 'desktop/src/edit.ts'
  const edit = 'native/src/compare/edit.rs'
  const coding = [
    {
      id: 'plan', title: 'Start with the Windows recipe',
      what: 'Each client tries each JavaScript problem twice per model file. The Windows runtime serves both clients in WSL2.',
      snippet: excerpt('coding/compare.example.json', '"rounds":', '  ]'),
      note: '“gauge compare --recipe coding/compare.example.json” previews the workload. The recorded Windows study also used --working-set-mib 11264 and --allow-mapped. A preview saves no flags and starts no study.',
      deeper: {label: 'What did the Windows study require?', sections: [
        {text: 'Install the model files, matching runtime and isolated clients first. Execution needs --execute, --node for trusted host Node 24, --adapter for coding/adapter.mjs and --results for a new private directory.', snippet: excerpt(compare, '#[arg(long,requires_all=', 'results: Option<PathBuf>')},
        {text: 'Set GAUGE_TOOLS to the isolated Linux client installation. Windows uses WSL2. The Harnesses lesson links to setup instructions and the full commands.', snippet: excerpt('native/src/compare/adapter.rs', 'env::var_os("GAUGE_TOOLS")', 'let protocol =')},
        {text: 'The 11 GiB limit applies to the server’s resident pages. It excludes GPU allocations. Allowing mapped experts above the ordinary estimate can cause disk rereads or exhaust memory. Both flags need a fresh decision at execution.', snippet: excerpt(compare, '/// Explicitly allow a mapped expert', 'working_set_mib: Option<u32>')}
      ]},
      why: 'The client controls the prompt, tools and edit format. Changing the client changes what the model can do.',
      link: ['#concepts/repairs', 'Inspect the Windows and Linux studies']
    },
    {
      id: 'runtime', title: 'Reverse the order in round two',
      what: 'Rust holds the profile lock and launches a verified server for one model per block. The Node adapter alternates which client goes first.',
      snippet: excerpt('coding/study.mjs', 'const models = round % 2', 'blocks.push('),
      note: 'On 15 December 2026 each client went first five times per model. Both started with fresh files. Neither received test feedback.',
      why: 'Reversing the order spreads the cost of going first across both clients. It cannot hold background load constant.',
      deeper: {label: 'From the native worker to each attempt', sections: [
        {text: 'The adapter checks the clients and grader before the first block. The worker saves each block separately.', snippet: excerpt(compare, 'adapter.invoke(None, request("prepare")', 'let (block, _) = self.block')},
        {text: 'The adapter calls the runner for each task and client. The first request must reuse zero prompt tokens.', snippet: excerpt('coding/adapter.mjs', 'for (const { taskId, client }', 'await runTrial(')},
        {text: 'The server reports cached tokens. A reused prefix on the first call invalidates that comparison.', snippet: excerpt(runner,'if (connection && run.calls.length === 1',2)}
      ]}
    },
    {
      id: 'verdict', title: 'Grade the submitted files',
      what: 'The client sees the issue, starter and visible tests. A separate offline grader runs the permitted edits against the original visible tests and the held-out cases.',
      snippet: excerpt(runner, 'run.pass = run.status', 1),
      note: 'A solve requires a completed submission, a changed file and every check passing. A time or output limit costs the attempt.',
      why: 'Parts of the starter already work. A few passing tests could reward a client that changed nothing.',
      deeper: {label: 'What the grader can establish', sections: [
        {text: 'The fixture and visible checks enter the client sandbox. The grader gets the submitted files in a separate directory.', snippet: excerpt('coding/isolate.sh', 'if [[ $mode = grade ]]', 'sandbox+=(--ro-bind "$1/fixture"')},
        {text: 'The runner supplies both suites after submission. Candidate JavaScript executes alongside the checks, so a passing record still merits review.', snippet: excerpt(runner, "await writeFile(join(gradeDir, 'public.mjs')", 'const { log, ...score } = grade(')},
        {text: 'A calendar can supply a read-only list. Sorting it in place fails here. In the separate Linux study, OpenCode passed this case with Qwen3.5 9B Q4_K_M and missed it with Q5_K_M.', snippet: excerpt('coding/tasks/intervals/hidden.mjs', 'frozen input works even when unsorted', 4)},
        {text: 'Open Explore → Benchmarks → The Burnt Pile. In the 13 December Windows study, the 9B with OpenCode kept the in-place sort twice. The 35B sorted a copy. These checks read the saved edits as text and verify the actual outcomes.', snippet: excerpt('desktop/spec/repair-study.spec.mjs', 'for (const attempt of attempts)', 'assert.deepEqual(attempt.hidden')},
        {text: 'For each pairing, divide the tokens from every call by their total writing time in seconds. Include the misses. A fast model can write much more code, take longer overall and still fail. Reading files and running tools cost extra time.', snippet: excerpt('desktop/src/burnt-pile.ts', 'rate(1000 * row.tokens', 2)},
        {text: 'The 9B passed this calendar twice in a second study on 15 December with changed settings. Only the first study supplied token timings. No study on this page counts as a measurement of the computer reading it.', snippet: excerpt('desktop/spec/repair-study.spec.mjs', 'the calendar result changed', 6)}
      ]},
      link: ['#concepts/harnesses','Compare the original calendar edits']
    },
    {
      id: 'archive', title: 'Tie a study to this computer',
      what: 'Rust checks the final report against the recipe. A local receipt records the computer, runtime, protocol digest and observed blocks.',
      snippet: excerpt(compare, 'save(folder, "conditions.json"', 'History::open(self.root)?.save_study'),
      note: '“gauge studies” lists reports. Imported JSON has no local receipt. The Burnt Pile shows historical results. They never become local tests or decide which coding tool to use here.',
      why: 'Matching file names cannot establish where a study ran. Even the local receipt can detect only some inconsistencies.',
      deeper: {label: 'When Home shows Coding', sections: [
        {text: 'A recognized game can cancel the study, including file checks and client setup. Only a complete run gets a local receipt. Checking GPU utilization here would also detect the model itself.', snippet: excerpt(compare, 'let (study, stamp) = self.guarded', 'save(folder, "conditions.json"')},
        {text: 'The worker pairs the report digest with actual settings and observed blocks.', snippet: excerpt(compare, 'self.recipe.confirm(', 'protocol: adapter.protocol.clone()')},
        {text: 'Gauge skips unrelated studies and different machines. A driver change can leave the comparison readable while withdrawing the pick.', snippet: excerpt(compare, 'let advice = crate::coding_advice::advise', 'let mut mapped')},
        {text: 'A controlled study needs the complete five-task suite and its exact fingerprints. The transfer pilot stays separate.', snippet: excerpt(advice, 'fn controlled(', '|| !settings(')}
      ]}
    },
    {
      id: 'plan', title: 'Choose a pair for assisted repairs',
      what: 'Count repairs solved every round, then total solves. On Windows, Qwen4 35B A3B IQ3_XXS solved one more repair with OpenCode than with Aider.',
      snippet: excerpt(advice, 'let correctness =', 'let best ='),
      note: 'Total time can break a tie only when the same kinds of apps are open. No winner if the tie stands or every attempt fails.',
      why: 'One paging check separated these clients. Aider finished sooner but missed that held-out check both times. Speed could not erase the miss.',
      deeper: {label: 'What is required for a pick?', sections: [{
        text: 'The computer and graphics driver must match the receipt. The study must have finished by the time of the current reading.',
        snippet: excerpt(advice, 'let leads = correctness(', 'advice.pick = Some(best)')
      }]}
    },
    {
      id: 'verdict', title: 'Why the best pair still earned Cooked',
      what: 'The Windows pick missed queue cancellation and streamed CSV in both rounds. The Linux study had a different lineup and no server memory cap. Its pick, Gemma 4 E4B Q4_K_M with Aider, also missed paging.',
      snippet: excerpt(advice, '*grade = if row.solved', '};'),
      note: 'Unattended work requires every attempt. With a perfect record, a median of at most 60 seconds earns Cooking. A longer median earns Simmering.',
      why: 'The assisted choice assumes someone will review the edit. Five repeated problems cannot predict success on your repository.',
      link: ['#edit/0', 'Follow one optional JavaScript edit']
    }
  ]

  const editPath = [
    {
      id: 'screen', title: 'Try one repair',
      what: 'Home → Coding shows a matching local study. “Try one repair” requires a measured pick, available files and trusted client tools.',
      snippet: excerpt(desktop, 'function next(c:', 'Review the repairs'),
      note: 'Linux or Windows with WSL2 only. A normal launch can review the comparison. The reader itself cannot start an edit.',
      why: 'The project stays in your editor. Gauge can propose a change to one pasted function without access to the rest of your files.',
      deeper: {label: 'How the optional tools are selected', sections: [{
        text: 'Set GAUGE_TOOLS for the isolated clients. Launch the desktop with --with-clients followed by absolute paths to Node 24 and the trusted adapter. The webview and saved study cannot choose executables.',
        snippet: excerpt(access, 'pub(super) fn from_launch()', 'clients: Clients::open')
      }]}
    },
    {
      id: 'guard', title: 'Reserve before sending code',
      what: 'The example asks to keep zero, false and empty strings. Use non-sensitive text. Allow 4,096 bytes for source and 600 bytes for the request.',
      snippet: excerpt(form, 'id = await api.reserveEdit()', 'if (cancelled) return retry('),
      note: 'A mapped setup also needs permission to load pages from disk. Cancel before the ID arrives and the desktop releases the reservation without sending the snippet.',
      why: 'The ID belongs to one edit. A delayed stop must never cancel the next request.',
      deeper: {label: 'See the input and the reservation', sections: [
        {text: 'Which values disappear when Boolean is the filter?', snippet: excerpt(form,'const example: Snippet', 4)},
        {text: 'Rust also enforces the UTF-8 byte limits and rejects empty input.', snippet: excerpt(edit, 'fn validate(&self)', '"Provide a snippet')},
        {text: 'The reservation expires after 30 seconds. A running worker keeps the slot until it finishes.', snippet: excerpt(access, 'fn reserve(&self, worker:', 'Ok(edits.id())')}
      ]}
    },
    {
      id: 'files', title: 'Check the measured setup again',
      what: 'Rust takes the inference lock and looks up the local receipt. It recomputes the pick from a fresh reading and checks the file, runtime, device and placement.',
      snippet: excerpt(edit, 'if let Some(pair) = &target.pair', '        }'),
      note: 'No download or silent client switch. Before dispatch, Gauge compares layer counts and GPU buffer size with the saved loader reports. Those reports cannot locate each expert.',
      why: 'Another app may have taken memory. Even the same file can load differently since the study.',
      deeper: {label: 'Verify placement before dispatch', sections: [
        {text: 'The setup must still match the measured file and settings.', snippet: excerpt('native/src/compare/measured.rs', 's.model.identity() == self.row.identity', 's.cpu_experts == self.row.cpu_experts')},
        {text: 'Every CPU expert setup needs room for the largest observed increase in system memory plus a reserve. This applies even if the ordinary estimate says every layer fits on the GPU.', snippet: excerpt('native/src/compare/measured.rs','for b in blocks.iter().filter(', 'n >= host.saturating_add')},
        {text: 'For GPU memory, take the larger of the observed increase and the budget for buffers, cache and workspace. Add the display reserve. The coding recipe uses Q8_0 for the cache but keeps the larger F16 estimate for the memory check.', snippet: excerpt('native/src/compare/measured.rs', 'let observed = b', 'Ok(observed.max(workspace)')},
        {text: 'Each earlier block for this model must agree with the new loader report.', snippet: excerpt('native/src/compare/measured.rs','fn observed_same(',3)}
      ]}
    },
    {
      id: 'runtime', title: 'Give the client one temporary file',
      what: 'The adapter sends text through a pipe. The isolated client writes snippet.mjs in a temporary workspace. No project directory or tests enter the job.',
      snippet: excerpt('coding/client.mjs', "const [line] = await once(input,", "chmodSync('/job'"),
      note: 'The client gets up to eight calls, 2,048 generated tokens and 180 seconds after loading. An unchanged file, a limit or an extra file leaves no suggestion.',
      why: 'There is no grader for the pasted function. Gauge neither executes the change nor adds it to the study.',
      deeper: {label: 'Which text can come back?', sections: [{
        text: 'The runner accepts just one changed file within the 16,384-byte response limit.',
        snippet: excerpt(runner, "const candidate = result.files['snippet.mjs']", 'else text = candidate')
      }]}
    },
    {
      id: 'guard', title: 'What if Cancel races the reply?',
      what: 'Cancel edit signals the worker and keeps the slot occupied during cleanup. If the stop arrived first, Rust discards the answer under the same lock.',
      snippet: excerpt(access, 'if matches!(edits.phase, Phase::Running(_))', 'Err("Edit cancelled.', -1),
      note: 'The window discards late replies. After a reload, the edit ID, stage and stopping flag restore the progress view and stop control.',
      why: 'Closing the progress view alone would leave a local client using memory.',
      deeper: {label: 'Follow a stop or reload', sections: [
        {text: 'Stopping a reservation invalidates it. A running edit gets a cancellation flag.', snippet: excerpt(access,'fn stop(&mut self)', 'Phase::Idle | Phase::Closed')},
        {text: 'A delayed stop only applies to the matching ID.', snippet: excerpt(access,'fn stop(&self, id:',5)},
        {text: 'After a reload the window asks for status. It follows a replacement ID, or returns Home once no work remains. The original caller still waits for the actual suggestion.', snippet: excerpt(form,'const state = await api.editStatus()', 'controls.update(state)')},
        {text: 'Only the stage, stop flag and edit identifier go into the status reply. A late worker cannot change a newer edit or undo a stop.', snippet: excerpt(access,'fn report(', 10)}
      ]}
    },
    {
      id: 'screen', title: 'Review or discard the suggestion',
      what: 'Gauge marks removed and inserted lines and displays the result as ungraded text. Copy suggestion copies the entire replacement. Discard returns to Coding.',
      snippet: excerpt(form, 'const line = document.createElement(mark)', 'add(right.slice(start,'),
      note: 'For the example, check that [0, false, "", null, undefined] becomes [0, false, ""]. Run your own checks before keeping an edit.',
      why: 'The client’s measured success belongs to five fixed problems. A readable suggestion can still be wrong.',
      deeper: {label: 'Which clients returned drafts?', sections: [{
        text: 'On 15 December 2026 the installed Windows MSVC CLI (d7e495b) returned a draft with Qwen4 35B A3B IQ3_XXS and OpenCode. The Linux CLI (4d2c145) used Gemma 4 E4B Q4_K_M and Aider. Both drafts stayed ungraded and unapplied. These runs exercised the command line only.',
        snippet: excerpt(edit, 'let proposal = clients.suggest(', 2)
      }]},
      link: ['#coding/0', 'See how the pair was chosen']
    }
  ]
  return { coding, edit: editPath }
}
