import { instrumentPaths } from './instrument.mjs'
import { codingPaths } from './coding.mjs'
import { comparisonPath, rigPath } from './explore.mjs'
import { activityPath } from './activity.mjs'
import { ticketPath } from './ticket.mjs'
import { openChatPath } from './open-chat.mjs'

// Name one unambiguous source line and either the last marker or the number of lines.
export function manual(excerpt) {
  const app = 'desktop/src/app.ts'
  const bridge = 'desktop/src/bridge.ts'
  const plan = 'native/src/plan.rs'
  const evidence = 'native/src/plan/evidence.rs'
  const session = 'native/src/session.rs'
  const shell = 'desktop/src-tauri/src/main.rs'
  const history = 'native/src/history.rs'
  const checks = 'native/src/checks.rs'
  const grade = 'native/src/checks/grade.rs'
  const verdict = 'native/src/verdict.rs'
  const results = 'desktop/src/results.ts'
  const sensors = 'native/sensors/src/lib.rs'
  const instrument = 'desktop/src/instrument.ts'
  const record = 'native/src/trace.rs'
  const meter = 'desktop/src/meter.ts'
  const thermal = excerpt('native/sensors/src/nvidia.rs', 'gpu.temperature = device', 4)

  const system = [
    {
      id: 'sensors', label: 'Sensors', title: 'What can this PC spare?',
      what: 'Gauge looks at free memory before it suggests a model. It can make that first choice offline.',
      why: 'Each GPU gets its own reading. Two cards can have different amounts of free memory and support different runtimes.',
      reject: 'Adding every card together could recommend a file too large for the card that runs it.',
      snippet: excerpt(sensors, 'let primary = nvidia::adapters()', 6),
      note: 'The first call looks for NVIDIA cards. Windows and Linux also check for other GPUs. Apple’s shared memory takes a separate path.'
    },
    {
      id: 'library', label: 'Library', title: 'Is the file already here?',
      what: 'The catalog names exact versions of model files. Gauge looks in linked folders and common model caches for a local copy.',
      why: 'A GGUF file stores learned weights and metadata. Size is a quick first check. Only a matching hash confirms the bytes.',
      reject: 'Trusting a model name would mix different quantizations. Searching the entire drive would touch unrelated folders.',
      snippet: excerpt('native/src/library.rs', 'find(|part| part.name.clone(), false)', 'format!("sha256-{}", part.sha256), split))'),
      note: 'For models stored elsewhere, open Setup details and choose a model folder. All pieces of a split model need to be present.',
      link: ['#explore/0','How Models checks alternatives']
    },
    {
      id: 'plan', label: 'Planner', title: 'Which setup goes first?',
      what: 'The desktop and CLI use one Rust planner. Auto starts with chat. Pick a job to ask a different question of the same pool of models. A selection limits the choice to that file.',
      why: 'The planner estimates space for weights, context and working buffers, then leaves room for other apps. Changing the context changes the budget.',
      reject: 'Testing every candidate up front would spend bandwidth and time before the user had agreed to a download.',
      snippet: excerpt(plan, 'let machine = gauge_sensors::preflight(root)', 6),
      note: 'The choose function returns a proposal. Checking memory or changing preferences never starts a test.',
      deeper: {
        label: 'How one model wins the recommendation',
        sections: [
          {
            text: 'Check fit first. Prefer a setup without a failed answer or a matching speed below 3 tokens/s. Then favor passed answers over unknown ones. On Windows, room to load the file into system memory breaks the next tie.',
            snippet: excerpt(evidence, '        a.blocked', 'Priority::Balanced =>')
          },
          {
            text: 'Balanced then prefers a file on disk and a matching writing sample. Fast starts with at least 15 tokens/s come first. Within each group the higher measured rate wins. Only after a tie do we compare placement and memory pressure.',
            snippet: excerpt(evidence, '        a.installed', 'self.bytes.cmp(&other.bytes)')
          },
          {
            text: 'For untested first downloads using the processor or shared memory, Balanced tries to keep half the available memory free after the reserve. When no file leaves that much, prefer the smallest shortfall. Dedicated graphics gets a different check for memory pressure while loading on Windows.',
            snippet: excerpt(evidence, 'let available = m.ram_available', '        };')
          },
          {
            text: 'Quality gives credit for a deeper chat test that passed. The test you selected stays the same. If two files cover the same questions, Quality tries to keep everything on one device, then prefers a larger file. More bytes cannot establish greater accuracy.',
            snippet: excerpt('native/src/plan.rs', 'fn evidence_level(', '            self.level')
          },
          {
            text: 'Different runs can supply the writing speed and the answer checks. They need the same file and setup. Losing track of the selected GPU during a run disqualifies both for ranking. Speed also needs matching app groups, system and driver information. A failed check still counts when the mix of open apps changes.',
            snippet: excerpt(evidence, 'let matching = runs.iter()', 'let rate = exact')
          },
          {
            text: 'Open Setup details after speed decides between two passing files. The other file has two references, one for the answers and one for writing. They can point to the same test. Click either reading to see the recorded trial. No new grade is created.',
            snippet: excerpt('native/src/plan.rs', 'let alternative = peer.and_then', '    let peer_id')
          },
          {
            text: 'A pass on three arithmetic problems changes the arithmetic pick. It can’t clear a failure on three chat questions. The planner returns both when a failed chat test still matters.',
            snippet: excerpt(evidence, 'let (selected, chat) = if level.is_chat()', '        chat,')
          },
          {
            text: 'The first estimate allows time for file checks, startup, writing and answer checks. Deep budgets one longer prompt. Record lookup budgets three. Downloads take extra time. To use a previous duration, check for a complete graded test at this level with matching settings, app groups and device information.',
            snippet: excerpt('desktop/src/prediction.ts', 'const bytes = s.model.files.reduce', 'const seconds =')
          }
        ]
      },
      link: ['#concepts/retests', 'Can a Quick pass clear a Deep failure?']
    },
    {
      id: 'screen', label: 'Desktop', title: 'Click “Test this model”',
      what: 'The button carries data-action="test". The click handler in app.ts passes that value to start. It shows progress and sends the displayed setup to the native app. This guide runs no model.',
      why: 'TypeScript handles the interaction. Tauri hosts it in the system webview, so a user can start without a terminal or a separate web server.',
      reject: 'A Node dashboard required extra setup. Shipping a second browser engine with Electron cost more disk space in the packaging trial.',
      snippet: excerpt(app, 'async function start(job:', 'await poll(turn, job)'),
      note: 'The turn counter ties the response to this click. An older response must not replace a newer screen.',
      deeper: {
        label: 'From the button to the event handler',
        sections: [
          {
            text: 'A missing model changes the action to Download & test. When only the engine is missing, the button names it. A matching pass can put Open chat first. A slow writing sample can call for Test again. If every matching option failed or ran too slowly, Review tests takes you to the evidence.',
            snippet: excerpt('desktop/src/views.ts', 'const testAction = download ?', "['test',testAction]")
          },
          {
            text: 'The first item sets the action. The second sets the label. The button also points to the file, precision and cost for people using a screen reader.',
            snippet: excerpt('desktop/src/views.ts', 'data-action="${main[0]}', 1)
          },
          {
            text: 'Selecting a job requests a new offer. Returning to Chat restores your last chat depth. A successful tool test opens the harness directory because built-in chat can only answer in text.',
            snippet: excerpt(app, 'function rememberLevel(', "saved && isChat(saved)")
          },
          {
            text: 'The click handler reads data-action. This branch passes the action to start as a job.',
            snippet: excerpt(app, "case 'test': case 'chat': case 'xray':", 1)
          },
          {
            text: 'On a narrow screen the next download can appear under the pointer after a click on Check alternatives. Ignore the second half of a double click, even if the browser replaced the button and reset the click count. Keyboard and Stop still work immediately.',
            snippet: excerpt('desktop/src/activation.ts','const {clientX:x','  }, true)')
          },
          {
            text: 'Switching away from Home stops the expensive drawing. Timed tests need only a small progress view.',
            snippet: excerpt(app, 'function show(page:', 'inspector = undefined')
          }
        ]
      }
    },
    {
      id: 'guard', label: 'Command', title: 'What did the user agree to?',
      what: 'A typed message carries the exact file fingerprints, device, runtime, settings and download sizes from TypeScript to Rust.',
      why: 'The native side checks before a transfer and again before loading. Even if two cards have the same name, the device index, manufacturer, driver and total memory must still match.',
      reject: 'Taking an arbitrary shell command from the interface would let it launch a different executable or spend more bytes than shown.',
      snippet: excerpt(bridge, 'start: (h: Home', '}}),'),
      note: 'A test times writing and checks answers. Chat keeps a conversation open. X-ray records a separate, untimed calculation.'
    },
    {
      id: 'files', label: 'Verification', title: 'Read every byte back',
      what: 'Gauge verifies complete files first. Before moving weights it asks the selected engine which devices it can use and checks memory and free disk space again. A resumed download still needs a full fingerprint.',
      why: 'SHA-256 is a fingerprint of the exact bytes. The catalog pins a fingerprint for every part and the runtime has separate release checks.',
      reject: 'Checking only the last chunk could accept an old corrupt prefix. A successful network response alone proves very little.',
      snippet: excerpt('native/acquire/src/download.rs', 'let actual = hash(&mut file', 5),
      note: 'This reset targets the private partial download. A pre-existing model in another application’s cache is left alone.'
    },
    {
      id: 'runtime', label: 'llama.cpp', title: 'Read, then write',
      what: 'The runtime computes with the weights. It reads the prompt, then writes an answer a token at a time.',
      why: 'The prompt and the reply stress different parts of the machine. A single tokens-per-second number would hide which phase took the time.',
      reject: 'Reporting how quickly the model read the question as its writing speed would wildly understate the wait.',
      snippet: excerpt('native/runner/src/stream.rs', 'let prompt = count(&t[', 4),
      note: 'The runtime reports both rates. Gauge separately times the first nonempty output, which can include reasoning or a tool call.',
      link: ['#xray/0', 'How X-ray captures a forward pass']
    },
    {
      id: 'archive', label: 'History', title: 'Save the evidence locally',
      what: 'The Rust worker grades a test before saving it. SQLite keeps the setup, timing and individual checks, with the recording in a second table. Reading a saved test calculates the verdict again.',
      why: 'Recomputing from the checks keeps an old label from overriding missing evidence. A repeated import cannot insert the same ID twice.',
      reject: 'Seeding personal history with a public sample would make another computer’s speed look like yours.',
      snippet: excerpt(history, 'let mut summary = run.clone()', 'let encoded ='),
      note: 'Open Test history and choose Older tests to read another page. To recover a test from an earlier installation, choose Import earlier Gauge results and pick the original runs folder. Model files alone carry no test history.',
      links: [
        ['#activity/0', 'Compare tests with different apps open'],
        ['#ticket/0', 'Save a kitchen ticket']
      ],
      deeper: {
        label: 'What gets saved and what memory changed',
        sections: [
          {
            text: 'On the recorded 9B run, system memory in use rose by as much as 5.45 GiB during the trial. All 33 layers were offloaded. File-backed pages and other apps can still take up system memory. These samples measure the whole machine. The 384 MiB planning allowance for host buffers would miss that change.',
            snippet: excerpt(record,'pub(crate) fn memory_change(&self)', '.map(|(initial, high)|')
          },
          {
            text: 'One transaction saves the summary and any recording under the same test ID. The planner can read eight older recordings for missing memory and placement, and eight more to correct peaks after missing readings. A GPU recording with no confirmed split cannot decide the winner. The original rows stay intact.',
            snippet: excerpt(history, 'if added && let Some(trace) = trace', 'tx.commit()?')
          },
          {
            text: 'The first 500 rows can hide a file measured long ago. Gauge also asks the SQLite index for older samples of each missing file and device. It can display a speed from the archive without ranking the file by that speed.',
            snippet: excerpt(history, 'fn latest_baselines()', 'ORDER BY recorded_at DESC, id DESC LIMIT 2')
          },
          {
            text: 'Home offered the 9B again when I opened its profile on a processor without the GPU. The same file missed an instruction with the RTX 3060. That is useful context, even though it cannot tell you how fast the processor will write. The link uses the file fingerprints and the job, so a new file under the same name starts fresh.',
            snippet: excerpt('desktop/src/choice.ts', 'export function otherSetup(', 6)
          },
          {
            text: 'Test history must reach every saved test. Each page reads up to 40 records. The next page starts below the last date and ID. Two results can share a date, which is why the ID matters. A damaged record still counts as a place in the list.',
            snippet: excerpt('native/src/history/page.rs', 'fn ordered(after:', 'ORDER BY recorded_at DESC, id DESC LIMIT')
          },
          {
            text: 'Open an older test and press All tests. The app keeps one page in memory and restores focus to your row. If an import finished while you were reading, the page remembers the update. Choose Show updated tests to load the latest records without a surprise jump.',
            snippet: excerpt('desktop/src/history.ts', 'back(id?: string)', 'scrollIntoView')
          },
          {
            text: 'Importing a test refreshes the local list and preserves your search and filters. If you already opened another file or a GitHub check, the new list waits until you close that panel. The import never contacts GitHub.',
            snippet: excerpt('desktop/src/explore.ts', 'historyChanged(history:', 'else void this.load(choices)')
          },
          {
            text: 'A fresh result can already carry the recording. An older result requests just its trace. A missing recording leaves the original speed intact.',
            snippet: excerpt(app, 'const trace = run.trace ||', "show('replay', replayView")
          },
          {
            text: 'Playback chooses the last sample at or before the selected instant. The prompt request starts the reading phase. The first token or chunk received starts writing. A later sensor value must never leak into an earlier frame.',
            snippet: excerpt('desktop/src/playback.ts', 'export function frame(t: Trace', 'placement: t.placement')
          }
        ]
      }
    },
    {
      id: 'verdict', label: 'Verdict', title: 'Did the answers pass?',
      what: 'A chat verdict needs evidence from a single trial. One wrong answer means Cooked. Passing every check lets writing speed and the first reply decide.',
      why: 'A fast model can return invalid JSON. A correct answer can take too long. Each problem calls for a different fix.',
      reject: 'A single average could hide both problems. A speed test alone gets no verdict.',
      snippet: excerpt(verdict, 'let (grade, reason) = if', '(Cooked, Failed)'),
      note: 'A different writing method, prior context or conflicting layer report disqualifies the run before the answers are considered.',
      link: ['#test/18', 'Follow the grading rules']
    },
  ]

  const [hardware, , , screen, command, , runtime, archive, decision] = system
  const test = [
    {...screen,
      what: 'Select Chat, choose Deep and click “Test this model” on the installed file. The button carries data-action="test". The click handler in app.ts passes that value to start. A previous failure can change the label to “Test again”.',
      note: 'This walkthrough uses a synthetic example from the desktop tests. No model runs in this page.'
    },
    command,
    {
      id: 'guard', title: 'Hand the request to Rust',
      what: 'Tauri exposes a short list of native commands to the webview. The start command receives the offer as a Rust structure.',
      why: 'The application decides where its data lives. The message can name a catalog entry but cannot pick an arbitrary executable.',
      snippet: excerpt(shell, 'let offer = if app.smoke == Smoke::Measure', '.start(app.profile.clone()?, offer)'),
      note: 'Read the else branch for an ordinary click. Measure is a separate timing study that skips the answer checks.',
      deeper: {
        label: 'Why Cancel still works',
        sections: [{
          text: 'The controller starts a worker thread and returns. The desktop can keep checking progress or request cancellation while the worker runs.',
          snippet: excerpt(session, 'let worker = progress.clone()', 'worker.finish(result)')
        },{
          text: 'How do we know the installed app reaches a decision? In a fresh profile, the small trial sees the normal recommendation, opens Models and selects one fixed file. The harness requests CPU placement on the second quote. Only one trial may start. The optional Windows default trial accepts the original CPU choice within a separate download limit.',
          snippet: excerpt(shell, 'let permitted = if app.smoke == Smoke::Trial', 'if !permitted')
        },{
          text: 'The test reads the visible verdict, speed and each pass or miss in the window. It follows the run ID back to the worker. A second check reads the actual SQLite record and the installed command line output. A model can fail a question and still prove the installer worked, provided the app tells the truth about the failure.',
          snippet: excerpt('desktop/src/explore-smoke.ts','const rows = body.querySelectorAll','reason.textContent!.includes')
        }]
      }
    },
    {
      id: 'guard', title: 'Reserve the session',
      what: 'The worker holds a lock in the local profile before doing any expensive work. A second Gauge job using this profile cannot start.',
      why: 'Concurrent inference can distort both measurements. A lock in a single browser tab would miss the CLI.',
      snippet: excerpt(session, 'let lock = lease(root)', 'offer.check(&h)?;'),
      note: 'The worker reclaims its own interrupted copies under this lock, pins the file and checks a fresh plan against the offer.'
    },
    {
      id: 'plan', title: 'Did anything change?',
      what: 'The new plan must agree on file, compute backend, device, layer count and runtime. A smaller download is fine. A larger one or more disk use requires a new decision.',
      why: 'An app can occupy GPU memory or a model can disappear between the recommendation and the click. A silent settings change would invalidate the comparison.',
      snippet: excerpt(session, 's.model.id == self.model', 's.local_copy_bytes <= self.local_copy_bytes'),
      note: 'The following checks also compare download origins, reject a busy machine and enforce free space.',
      deeper: {label: 'Why disk and download costs can differ', sections:[
        {text: 'A partial download already uses some disk space. The publisher may ignore a resume request and send the entire file. The download limit stays high while the extra disk allowance shrinks.', snippet: excerpt(plan, 'setup.resumable_bytes =', 'check_disk(&mut setup')},
        {text: 'Gauge compares the approved sources and engine download size. Even if the same filename exists on a different host, a changed URL needs another review.',snippet:excerpt(session, 's.local_copy_bytes <= self.local_copy_bytes', 's.runtime_bytes <= self.runtime_bytes')},
        {text: 'A card can report its temperature even if the engine lacks its driver. If Gauge already knows that, Auto compares processor options from the start. It never rewrites a manual split.',snippet:excerpt(plan,'let issue = prerequisites::graphics_issue(', 'setup.graphics_issue = issue;')},
        {text: 'If a failed setup still fits and needs no download, Home can offer a review beside the next candidate. The planner checks the model and engine are both present and uses the failure for the selected job.',snippet:excerpt(plan,'let file = others','proofs.remove(&file.model.id)')},
        {text: 'Clicking Review asks for a fresh quote. The window compares the ordered file hashes again. If a copy has gone missing, review stops here and no test starts.',snippet:excerpt(app,'if (expected && (!matchesFile', 'showOffer(h,!restoreFocus')},
        {text: 'Closing apps can free memory, up to the amount physically installed. When the selected file needs even more, Rust looks for a smaller reviewed file that fits and has no disqualifying result for this job.',snippet:excerpt(plan,'} else if let Some((bytes, identity)) = &limit',15)},
        {text: 'The button names the smaller model, or its precision if the model name stays the same. It asks for a new price and memory reading. It keeps your job and a processor-only choice. A hand-picked split goes back to Auto because two models can have different numbers of layers. This branch never calls start.',snippet:excerpt(app,"case 'smaller': {",9)}
      ]}
    },
    {
      id: 'guard', title: 'Notice a game mid-test',
      what: 'A worker looks for a game every second while a test, local chat or X-ray is active. It requests a stop on a confirmed match.',
      why: 'A busy graphics card can be a normal consequence of loading the model. GPU usage alone cannot identify a new game.',
      snippet: excerpt('native/src/session/activity.rs', 'pub(super) fn check_game', 'self.check()'),
      note: 'A stop during testing discards that incomplete measurement. Saving an already completed result is a short, non-interruptible step. An automatic chat interruption leaves text in the window to copy.',
      deeper: {label:'What happens to a draft?', sections:[
        {text:'An automatic stop changes the composer to read-only. Focus stays away from the button that clears the conversation. The text clears after ten minutes.',snippet:excerpt(app,'field.hidden = !field.value', 'form.prepend(label)', -2)},
        {text:'When you click Stop, the window clears before waiting for the engine to finish shutting down. A new turn number prevents an old status response from putting it back.',snippet:excerpt(app,"case 'cancel': {",'await poll(turn, job)')},
        {text:'A stop can arrive before the launch request. Ask the current worker to stop now and check again once the launch request settles. Every stop from the window carries the worker’s own session number.',snippet:excerpt(app,'async function requestStop(', '  await requestStop(turn)')},
        {text:'A late request from an earlier session cannot stop a new one. The controller holds the same lock across the check and the stop.',snippet:excerpt(session,'fn stop_matching(', 'job.progress.stop(None)')}
      ]}
    },
    {
      id: 'files', title: 'Verify the local copy',
      what: 'The file is already on disk. Gauge reads it in full and compares its SHA-256 fingerprint with the catalog. Split files require a match for every part.',
      why: 'A file can have the expected name and size yet contain different weights. Failure leaves the existing file in place.',
      snippet: excerpt('native/src/library/staging.rs', 'gauge_acquire::hash_file(path', 'digest == part.sha256,'),
      note: 'For a missing file the download path takes over. It verifies even a resumed transfer from the first byte.',
      deeper: {label: 'See the download path', sections: [
        {text: system[5].what, snippet: system[5].snippet},
        {text: 'A model can span several files. If the last one already on disk has the wrong contents, finding that before fetching the first can save a large transfer. Gauge checks every complete part first. It checks pending parts again after engine setup in case another process finished one.', snippet: excerpt(session, 'let transfer = check_parts()', 'verified.recheck(cancel)?;')},
        {text: 'A file can change while the engine installs or another part downloads. Windows holds the verified files open against other writers. Gauge compares the recorded file metadata before each missing part and again before launch. The last check cannot prevent later writes on Unix.', snippet: excerpt('native/src/library/staging.rs', 'impl VerifiedParts {', 'Ok(())')}
      ]}
    },
    {
      id: 'files', title: 'Choose executable code separately',
      what: 'The runtime is a release of llama.cpp for a particular operating system, processor architecture and compute backend. The model is data.',
      why: 'The release check covers the expected set of files and their contents. A familiar executable name is insufficient.',
      snippet: excerpt('native/acquire/src/runtime.rs', 'let mut contents = Sha256::new()', 9),
      note: 'Gauge hashes each file and compares a digest of the ordered hashes against the pinned bundle. A separate Windows build ships one processor executable and checks its fingerprint directly.',
      deeper: {label: 'What if the engine cannot use the card?', sections: [
        {text: 'For a download or a local copy, first launch the verified engine without weights. Ask for its device list. A missing or ambiguous GPU stops this transfer. The device check does not tell us whether the model fits or answers correctly.',snippet:excerpt(session,'let checked_engine = |transfer:', 'before_transfer()?;')},
        {text: 'The engine might have taken minutes to install. Check the exact split, free memory, other apps, disk and remaining parts again. If approval is stale, stop and show the reason.',snippet:excerpt(session,'self.check_fit(machine, s)?;', 'more disk space than before')},
        {text: 'A GPU failure can lead to a new quote for the same file on the processor. Reviewing that offer cannot start the test. Moving between Live and the preview preserves a manual choice even if the card disappears.',snippet:excerpt('desktop/src/machine.ts','function lostPlacement(', 3)},
        {text: 'A broken graphics engine says nothing about the processor engine. Switching files or engines drops the repair request. The system can also change graphics backends during a reading. If it did, ask for the ordinary price again.',snippet:excerpt('desktop/src/bridge.ts','async function review(choices:',9)},
        {text: 'If the existing engine cannot be used, Review repair quotes one separate location. The command can ask for that location, but it cannot choose a path. No file moves or transfers while reviewing the quote. A later click checks the quote again.', snippet: excerpt('native/acquire/src/runtime.rs', 'if matches!(spare.installed(bundle)', 'let (plan, local) = resolve(', -1)},
        {text: 'A fresh Windows x64 processor choice can use the engine in the installer. A verified CPU engine already on disk can keep its own results. The two executables have separate identities.', snippet: excerpt('native/src/plan/bundled.rs', 'pub(super) fn runtime()', 10)},
        {text: 'The installer carries an exact file in a dedicated folder. Gauge checks this file against a SHA-256 compiled into the program. The engine needs no separate Visual C++ installation.', snippet: excerpt('native/src/plan/bundled.rs','let pin = PIN.context(', 'verify(dir, pin, cancel)')}
      ]}
    },
    {
      id: 'sensors', title: 'Check memory again before loading',
      what: 'After checking a large file the first snapshot can be stale. Gauge repeats the busy check and estimates placement again for the same layer count.',
      why: 'A game launched during verification could have claimed the memory reserved for the test.',
      snippet: excerpt(session, 'let m = gauge_sensors::preflight(root)', 'offer.check_fit(&m, &h.setup)?;'),
      note: 'A new memory estimate is still an estimate. The runtime can reject an allocation even after this check passes.',
      deeper: {label: 'Which placement is checked?', sections: [
        {text: 'Use the approved layer count even when a new Auto choice might be faster. Check the selected driver, file, split and processor thread count.',snippet:excerpt(session,'fn check_fit(', 'check.threads == self.threads,')}
      ]}
    },
    {
      id: 'sensors', title: 'Start a separate recording clock',
      what: 'A worker samples memory and heat during a writing test. Its timeline starts just before loading. Verification and downloads are already over.',
      why: 'Each sample gets its own offset. A delayed driver call would make evenly spaced snapshots misleading.',
      snippet: excerpt(record, 'let sampler = Sampler::start(INTERVAL,', 'Some(Self::new('),
      note: 'The animation pauses. The worker samples at loading boundaries and waits about 750 ms between periodic readings.',
      deeper: {
        label: 'How much does recording cost?',
        sections: [
          {
            text: 'A is the installed CLI with tracing off. B is the installed desktop with recording on. This compares the whole cost of the desktop, polling and recording. Hold the file, hardware, settings, open app categories and 128 output tokens constant. Exclude two warmups. Keep all 80 timed runs in blocks of four.',
            snippet: excerpt('tools/overhead/protocol.mjs', 'export const orders =', 'export const schedule')
          },
          {
            text: 'Each block compares relative writing speed. Resample whole blocks 20,000 times within each order. The entire 95% interval must fall strictly inside −1% to +1% to meet the target. A boundary touch or overlap is inconclusive. A single trace cannot prove the result.',
            snippet: excerpt('tools/overhead/report.mjs', 'const epsilon =', "'inconclusive'")
          },
          {
            text: 'In the Windows study on 15 December 2026, the RTX 3060 wrote 52.40 tokens/s for A and 52.16 for B. The desktop cost about 0.47%. The interval stayed within one percent on that build. Other PCs, models and releases need their own measurements.',
            snippet: excerpt('docs/research/overhead-3060.json','"geometricTokensPerSecond":', '"verdict":')
          },
          {
            text: 'The later Ubuntu build also recorded GPU energy. In WSL the same card wrote 53.201 tokens/s for A and 53.197 for B. This window used software rendering on a virtual display. It measures the cost of that recording path. It cannot tell us the cost of sharing the GPU with a hardware-rendered window.',
            snippet: excerpt('docs/research/overhead-wsl.json','"geometricTokensPerSecond":', '"verdict":')
          },
          {
            text: 'Version 0.4.0 replaced every page, so the study ran again on 22 December. The CLI wrote 56.466 tokens/s and the desktop 56.435, a cost of 0.056%. It used the same virtual display.',
            snippet: excerpt('docs/research/overhead-0.4.json','"geometricTokensPerSecond":', '"verdict":')
          }
        ]
      }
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
      note: 'The message goes to local llama.cpp. Gauge needs one 128-token reply with no prior tokens for a passing chat test.'
    },
    {
      id: 'runtime', title: 'Match arrivals to the recording',
      what: 'The client watches the stream. A pulse can stand for a token only when the server reports every count in order through the final total.',
      why: 'A chunk of output can hold several tokens. Incomplete token counts leave the client with chunk arrival times only.',
      snippet: excerpt('native/runner/src/stream.rs', 'if let (Some(tokens), Some(n))', 7),
      note: 'The trace keeps offsets and sensor readings. It discards the words, paths and logs.',
      deeper: {label: 'Check the final count', sections: [{
        text: 'The end-of-stream count catches a missing suffix even if every earlier counter arrived in order.',
        snippet: excerpt('native/runner/src/stream.rs', 'times.tokens = times.tokens.take()', 1)
      }]}
    },
    {
      id: 'runtime',
      title: 'End the writing sample',
      what: 'The server reports reading and writing rates. Gauge times the first output from the request. Even reasoning text can end that wait.',
      snippet: runtime.snippet,
      why: runtime.why,
      note: 'The recording ends here. The model stays loaded for the answer checks.',
      deeper: {label: 'When the reply ends and how much energy it took', sections: [{
        text: 'The HTTP worker stamps the end as soon as it parses the final marker. The window can still be processing a queue of progress updates. That last wait does not extend writing time.',
        snippet: excerpt('native/runner/src/stream.rs', 'let mut arrivals = arrivals.map', 'tokens: times.tokens')
      },{
        text: 'The final sample uses whole-machine counters. Finishing the recording consumes the arrival times before the first answer check.',
        snippet: excerpt(session, 'let after = gauge_sensors::sample(root)', '.and_then(|(r, times)|')
      },{
        text: 'When supported, NVIDIA reports a cumulative energy counter. Gauge checks one consistent device, takes the difference across the request and discards the raw counters. Delays, a counter reset, a missing sample or an unconfirmed GPU split can suppress the result.',
        snippet: excerpt('native/src/trace/energy.rs', 'let energy = Self {', 'then_some(energy)')
      },{
        text: 'Separate RTX 3060 run, 15 December 2026 UTC. One Qwen3.5 9B reply took 2,550 ms and the counter rose by 403,159 millijoules. Divide by 3,600 and by 128 to get about 0.87 Wh per 1,000 output tokens. The sample includes reading 45 input tokens and other work on that GPU. A short reading can miss a counter update.',
        snippet: excerpt('desktop/src/playback.ts', 'const wh = t.energy.mj', 'measured: t.energy.mj')
      },{
        text: 'These four tests used one prompt and two files in reverse order. The numbers are counter differences for a 128-token writing sample. They never affect the verdict.',
        snippet: excerpt('docs/research/energy.json', '"mj": 403159', 1)
      }]}
    },
    {
      id: 'runtime', title: 'Start a separate clock for checks',
      what: 'Rust sends fresh prompts to the same server. The desktop shows “Checking answers” and a count.',
      why: 'A fluent paragraph about bicycles says little about following an instruction or returning valid JSON.',
      snippet: excerpt(session, 'let level = offer.choices.level;', '        )'),
      note: 'A wrong answer counts as a miss. A broken stream or cancellation ends the job without a partial score.',
      deeper: {label: 'See both sides of the progress update', sections: [
        {text: 'The worker reports attempted checks out of the original total.', snippet: excerpt(checks, 'progress(done, total)', 'break;')},
        {text: 'The window turns the fraction back into a count for the selected level.', snippet: excerpt('desktop/src/views.ts', 'export function progress(', "if (job.stage === 'check')")}
      ]}
    },
    {
      id: 'runtime', title: 'Ask up to six questions',
      what: 'Quick asks the first three. Standard adds a tool call and a calculation. Deep also asks for two codes from a long register.',
      why: 'Each level repeats the earlier questions in order. The same suite makes a retest comparable. Public questions can be memorized.',
      snippet: excerpt(checks, 'const SUITE:', '];'),
      note: 'The last column limits output tokens. Temperature is zero, the seed is 123 and prompt caching is off. Previous answers never feed the next prompt.',
      deeper: {label: 'Compare the chat test with a test for one job', sections: [
        {text: 'The first prompt includes a previous turn. The second asks for just two words.', snippet: excerpt(checks, 'Task::Chat => json!', 'Bread, Tea, Rice, Water')},
        {text: 'Every request gets the same sampling settings and its own output limit.', snippet: excerpt(checks, 'body["temperature"]', 'body["max_tokens"]')},
        {text: 'For a single job, the first question comes from chat. Two more target the same skill. Arithmetic checks integer answers in JSON. You can pick it even if the chat test stopped before asking about numbers.', snippet: excerpt(checks, 'fn suite(self)', 'Self::Recall => &focused::RECALL')},
        {text: 'Tools asks for an item, a lookup and a direct answer. The last question tests restraint. No lookup actually runs. In the table, SUITE[3] refers to the fourth chat question because Rust counts from zero.', snippet: excerpt('native/src/checks/focused.rs', 'pub(super) const TOOLS', '];')},
        {text: 'Record lookup creates three lists. These are bounded examples, never a claim that the model can use an entire book. The grader records the actual prompt length and row count for each one.', snippet: excerpt(checks, 'fn record_count(', '    }')}
      ]}
    },
    {
      id: 'verdict', title: 'Check the answer locally',
      what: 'The first two answers must be “oak” and “tea/water”. The third describes 17 green folders without labels. All three JSON fields must match.',
      why: 'A small rule can identify a specific miss. Asking a second model to judge would add another source of uncertainty.',
      snippet: excerpt(grade, 'Task::Extract => {', 'grade_json(&reply.text, packing_note)'),
      note: 'This synthetic test passes the shelf question and misses instructions and JSON. It provides outcomes only.',
      deeper: {label: 'Check the exact rules', sections: [
        {text: 'A reply cut off at the limit fails, even if the beginning looks right.', snippet: excerpt(grade,'if reply.finish == "length"', 3)},
        {text: 'A plain answer can have whitespace around it. The order and slash still have to match.', snippet: excerpt(grade,'let text = reply.text.trim()', 'Task::Instructions => Err(')},
        {text: 'The dictionary moved to maple. The atlas stayed on oak. A complete one-word answer can identify the wrong shelf. A longer explanation that mentions both cannot. Gauge saves a fixed hint and discards the reply.', snippet: excerpt(grade,'fn shelf_miss(', 'The reply didn’t match the required one-word')},
        {text: 'Typed fields reject extra or duplicate keys and wrong types. The parser also requires an object, excluding arrays.', snippet: excerpt(grade, 'fn object<T:', 'serde_json::from_str(text)')},
        {text: 'The stock tool is only a declaration. The grader checks the name, shape and arguments without executing the call.', snippet: excerpt(grade,'let fields: Stock', '"Requested the right item')}
      ]}
    },
    {
      id: 'verdict', title: 'Count the missed answers',
      what: 'Chat starts with all three Quick questions. Once the worker has three answers, two or more misses stop further checks. A test for one job always asks its three questions. This Deep test stops at three.',
      why: 'Another answer cannot repair a failed check. Keeping the original total makes the skipped questions visible.',
      snippet: excerpt(checks, 'fn stop_early(', 3),
      deeper: {label: 'Watch the worker apply the rule', sections: [
        {text: 'The worker counts misses as they arrive. It records completed questions without adding empty attempts.', snippet: excerpt(checks, 'failures += usize::from(!passed)', '        }')},
        {text: 'On reload, reject a damaged record if the worker would have stopped earlier or the questions came back in the wrong order.', snippet: excerpt(checks, 'pub(crate) fn valid_sequence(', '    checks.len() == total')}
      ]},
      note: 'One passed, two failed, three skipped. Each stored check contains its name, outcome and explanation. The reply stays out of history.'
    },
    {
      id: 'verdict', title: 'Grade this run',
      what: 'The synthetic Deep test earns Cooked because an answer was wrong. A speed test alone earns no grade. Missing evidence can also prevent a verdict.',
      snippet: excerpt(session, 'run.check_ms = Some(', 'run.grade();'),
      why: decision.why,
      note: 'After a complete pass, under 3 tokens/s means Cooked. At least 15 tokens/s with first output in 2 seconds or less earns Cooking. Other complete passes earn Simmering. Check time is separate. Never borrow a missing answer or time from another run.',
      deeper: {label: 'Follow the Rust verdict rules', sections: [
        {text: 'Run.grade checks the questions for the selected test. Speed-only history has no stored verdict.', snippet: excerpt(history, 'pub(crate) fn grade(&mut self)', '.then(|| crate::verdict::assess(self))')},
        {text: decision.note, snippet: decision.snippet},
        {text: 'A pass needs every named check in order and one complete 128-token sample. The grader uses unrounded rates and milliseconds.', snippet: excerpt(verdict, 'pub(crate) const OUTPUT:', 'const FIRST_MS:')},
        {text: 'The same speed limits apply to the common writing sample for chat and single jobs. Below 3 tokens/s means Cooked. At least 15 tokens/s and a first output within 2 seconds earn Cooking after all answer checks pass.', snippet: excerpt(verdict, 'pub(crate) fn timing(', '        Timing::Usable')},
        {text: 'Other complete passes earn Simmering, including fast ones with no first-token time. The grader uses only the timing recorded in this trial.', snippet: excerpt(verdict, '} else if !complete_sample(run)', 'Timing::Usable => (Simmering, Late)')}
      ]},
      link: ['#concepts/retests', 'Try a shorter retest']
    },
    {
      id: 'archive', title: 'Release the model before saving',
      what: 'The worker drops the server, checks for cancellation and writes a record. The ID uses the time and a prefix of the file fingerprint.',
      why: 'The model need not occupy memory while you read. Opening chat starts a separate session.',
      snippet: excerpt(session, 'drop(server);', 'db.store_observed(&run, reported.get())'),
      note: 'A cancellation before Saving prevents the write. Once saving starts, a late stop cannot erase the result.',
      deeper: {label: 'See the cutoff for Cancel', sections: [{
        text: 'The controller flags a running job for cancellation. It leaves completed jobs and in-progress writes alone.',
        snippet: excerpt(session, 'fn stop(&self, reason:', 's.interruption = reason;')
      }]}
    },
    { ...archive, note: 'A failed database operation stops the test from claiming a saved result.' },
    {
      id: 'screen', title: 'Cross back into the desktop',
      what: 'The window polls Rust for progress. This failed test returns its own checks. If all the answers pass, Rust checks for an unresolved failure on the same setup, even when writing was too slow.',
      why: 'A newer Quick pass covers only three checks. It cannot clear a Deep failure for the same setup.',
      snippet: excerpt(app, "if (!state.run) return fail(", "show('result', result(last,"),
      note: 'The worker reads history again before showing a pass. A CLI test could have finished since Home opened. The saved date comes from the machine reading after the reply, before the answer checks. The recording has its own marker for the end of the reply.',
      deeper: {label: 'How Home keeps an unresolved failure', sections: [
        {text: 'Rust saves this run first. If the grader recognized the test and all answers passed, the desktop and CLI receive any earlier failure that still matters.', snippet: excerpt(session, 'fn previous_failure(', '.map(Box::new))')},
        {text: 'Use the same file, computer, runtime, placement and settings. Changing open apps affects the speed comparison. It cannot erase a bad answer.', snippet: excerpt(evidence, 'fn same_setup(', 'r.quant == s.model.quant')},
        {text: 'The planner reads answer checks even beyond the latest 500 results. It keeps the latest graded attempt at each level, then starts at Deep. Only a strictly newer complete pass at the same level or deeper clears a miss. When you select Deep, a newer Quick pass cannot replace a valid Deep pass. If both clear your requested level, the newer pass wins.', snippet: excerpt(evidence, 'fn decisive(self, required: u32)', 20)},
        {text: 'A retest can run second and still have an earlier timestamp if the clock went backward. A tie also preserves the failure. The desktop can open the deciding result even when a different process saved it.', snippet: excerpt(plan, 'pub(crate) fn unresolved_failure(', 12)},
        {text: 'The synthetic retest uses a first output at 150 ms. The failed test misses just its last check.', snippet: excerpt('native/src/plan/tests.rs', 'trial.first_ms = Some(150)', 'trial.checks.last_mut()')},
        {text: 'The planner test tries nine pairs of levels and three timestamp orders. It checks both possible reading orders for every pair.', snippet: excerpt('native/src/plan/tests.rs', 'let levels = [Level::Quick', 'let picked = winner(rows)')},
        {text: 'If a Quick pass leaves a Deep failure unresolved, “Deep needs a retest” leads to the earlier miss. A successful test for one job cannot settle an earlier chat failure. The result names both. A tie in time keeps the failure. When a pass is dated earlier or the two times match, the result shows both UTC times to the millisecond. Check the clock before repeating the test.', snippet: excerpt(results, 'const earlier = previousFailure', 'const retest =')},
        {text: 'This branch decides which explanation to show. The link opens the failed test and its saved check outcomes.', snippet: excerpt(results, '? (clockConflict', 'See the earlier failure')}
      ]}
    },
    {
      id: 'verdict', title: 'Cooked · Two answers failed',
      what: 'This synthetic Deep result opens the two misses, “Follow instructions” and “Extract JSON”, and offers “Check alternatives”.',
      snippet: excerpt(results, 'export function summary(r:', 'return `${count}. Missed'),
      why: 'A named failure gives you a reason to choose another setup. A writing rate alone cannot answer this question.',
      note: 'One pass, two misses and three skips. The example ends here. To see actual model results, open the measured Deep trials below.',
      deeper: {label: 'Check the example against the desktop test', sections: [
        {text: 'The browser test supplies the Deep result. Its assertions cover both failed names, three skips and the action.', snippet: excerpt('desktop/spec/checks.spec.mjs', "checked('cooked','deep'))", 'getAttribute(\'data-action\')')},
      ]},
      link: ['#concepts/trials', 'Inspect Deep trials on Windows and Linux']
    }
  ]

  const sensor = [
    {
      id: hardware.id, title: 'Ask the NVIDIA driver',
      what: 'Follow one temperature from the graphics card to the desktop. This path uses NVML, NVIDIA’s management library.',
      why: 'The driver reports degrees Celsius. A missing sensor gives None. A stale reading would obscure the failure.',
      snippet: thermal,
      note: 'The Rust call converts a successful reading to a number. An error takes the empty branch.',
      deeper: {label:'Why a hot GPU can still be running at full speed',sections:[
        {text:'The temperature alone cannot tell us whether the GPU slowed down. Look for active heat-related events that this device reports as supported. A power limit alone does not count.',snippet:excerpt('native/sensors/src/nvidia.rs','fn thermal_slowdowns(','(observed(hw), observed(sw))')},
        {text:'Either thermal event can confirm a slowdown. To report a negative sample Gauge needs both to be supported and inactive. A brief event could occur between samples.',snippet:excerpt('native/src/trace/energy.rs','pub(super) fn thermal_slowdown',7)}
      ]}
    },
    {
      id: hardware.id, title: 'Check the unit and range',
      what: 'Each optional reading is checked independently. An implausible temperature disappears while a valid fan reading remains usable.',
      why: 'A zero fan target can be real on a cool GPU. A missing fan sensor needs a different display.',
      snippet: excerpt('native/sensors/src/gpu.rs', 'self.temperature = self.temperature', 3),
      note: 'These are broad input sanity checks. They do not specify safe operating temperatures.',
      deeper: {
        label: 'Why an NVIDIA fan can read above 100%',
        sections: [
          {
            text: 'The NVIDIA driver reports its requested fan speed as a percentage of a noise-limited reference. It can request more than that reference.',
            snippet: excerpt('native/sensors/src/gpu.rs', 'self.fan = self.fan.filter', '});')
          },
          {
            text: 'The animation follows the request and caps the drawing at full speed. The number preserves the reported percentage. Zero means a zero request. Missing fan data leaves the rotor still.',
            snippet: excerpt(meter, 'this.fan = sensor?.fan', 'this.element.dataset.fan =')
          }
        ]
      }
    },
    {
      id: 'guard', title: 'Preserve the missing value',
      what: 'Rust stores this sample as a Gpu field inside Machine. The object carries its capture time in Unix milliseconds.',
      why: 'Serde converts None to JSON null. The desktop can distinguish an absent reading from a numeric zero.',
      snippet: excerpt(sensors, 'pub temperature:', 5),
      note: 'Thermal limit and fan are separate fields. NVIDIA reports a target percentage. Actual rotations per minute (RPM) require a different reading.'
    },
    {
      id: 'guard', title: 'Read counters away from the UI',
      what: 'The sample command obtains the local profile and reads hardware counters on a blocking worker. Tauri returns the resulting Machine to the webview.',
      why: 'A driver may respond slowly. The worker keeps that wait away from rendering and input handling.',
      snippet: excerpt(shell, 'async fn sample(app:', 6),
      note: 'The JavaScript side gets serializable fields. It has no need for a driver handle.'
    },
    {
      id: hardware.id, title: 'Let a slow reading expire',
      what: 'A periodic poll has a 500 ms deadline. Each request has its own reply channel. A late reply cannot become the next reading.',
      why: 'A stuck driver should cost at most one sensor worker. Starting another worker for every poll could exhaust system resources.',
      snippet: excerpt('native/sensors/src/timeout.rs', 'let remaining = deadline.checked_duration_since', 'then_some(snapshot)'),
      note: 'A timeout marks the snapshot unavailable. The live view pauses on the last sample. Missing values in the replay stay empty. Startup checks have a separate time allowance.',
      deeper: {label:'Check the deadline', sections:[
        {text:'The regular polling limit lives in the sensors crate.', snippet:excerpt(sensors,'const POLL_WAIT:',1)},
        {text:'An expired reading and a failed worker use the same explicit unavailable state.',snippet:excerpt('native/sensors/src/timeout.rs', 'pub(super) fn read(root:', '.unwrap_or_else(unavailable)')}
      ]}
    },
    {
      id: 'screen', title: 'Refresh the active view',
      what: 'The desktop requests a snapshot while Home is visible. Only the current recommendation gets the update.',
      why: 'Another screen may have opened while the worker was reading hardware counters. That snapshot would now belong to the wrong view.',
      snippet: excerpt(app, 'async function sampleHome(', 'panel = instrumentPanel(origin)'),
      note: 'Home and Machine make separate requests. If a game starts, the memory budget fails or Gauge loses the reading, Home withdraws the old offer. A recovery doesn’t authorize a new one.',
      deeper:{label:'What changes between readings?',sections:[
        {text:'At high zoom a shorter decision can put the new reason above the screen. When the person was on the action, keep the explanation and the retry together.',snippet:excerpt(app,'if (sheet.open) withdrawOffer(home,message)','if (above < 0) window.scrollBy')},
        {text:'A saved writing speed may arrive a few seconds later. Gauge updates the measurement for that exact file, leaving the sensor and the reviewed price alone.',snippet:excerpt(app,'function importedSample(', 'sample.innerHTML = evidence(h,false)')},
        {text:'Home estimates how much a setup needs. The meter shows current use. On Windows the loader can briefly need extra space, so the warning can change while the test button stays focused.',snippet:excerpt(app,'const warning = loadWarning(snapshot,machine)','panel.pause(!!paused)')},
        {text:'Find exactly one matching card. Then compare the same visible device details as the first reading. Free space can change between samples.',snippet:excerpt('desktop/src/format.ts','export function findGpu(', 'origin.unified === machine.unified')},
        {text:'The app sends the public device fields with the offer. It does not collect a hardware serial number. Two cards identical in every reported field remain indistinguishable.',snippet:excerpt(bridge,'function quotedAdapter(', 'return { index, vendor, driver, total }')},
        {text:'A late change can happen after the screen refresh. Rust independently checks the offer before a transfer and just before the model loads.',snippet:excerpt('native/src/session.rs','match (&self.gpu, &self.adapter)', 'The graphics device or driver changed.')}
      ]}
    },
    {
      id: 'screen', title: 'Show a number or a reason',
      what: 'The instrument formats the selected GPU’s temperature for reading. The underlying snapshot retains its original precision.',
      why: 'The missing state stays visible. A made-up zero would suggest a perfectly cold card.',
      snippet: excerpt(instrument, "write('degrees'", "write('power'"),
      note: 'The display is only as fresh as the timestamp on that sample.'
    },
    {
      id: 'screen', title: 'What makes the part glow?',
      what: 'The measured temperature warms the vents and slots. Bubbles follow GPU use. When the driver reports a slowdown threshold, getting closer to it makes the signal stronger.',
      why: 'If the threshold is missing, the scale stays at half strength or below. A missing temperature removes the heat effect entirely.',
      snippet: excerpt(meter, 'export function warmth(', 'return clamp(1 - (limit'),
      note: 'A hot reading alone cannot establish that a GPU reduced its clocks.',
      link: ['#machine/0','Follow the memory slider']
    }
  ]

  const cli = [
    {
      id: 'plan', title: 'Get the same proposal from the CLI',
      what: 'With the CLI installed, run “gauge recommend” to print local hardware, the selected model and proposed settings as JSON.',
      why: 'The desktop remembers your choices. To match them on the command line, use --priority balanced, speed, quality or quiet. Add --reserve to leave more room for other apps. Keep those flags on both the recommendation and the test.',
      snippet: excerpt('native/src/main.rs', 'Command::Recommend(selection) => {', 'Ok(report)'),
      note: 'The command reads the profile and machine without starting the model. For a damaged engine folder, use --model with the chosen ID and --repair-engine on both commands to review a separate copy. The original stays on disk.'
    },
    {
      id: 'guard', title: 'Start the same worker',
      what: '“gauge test” runs Quick. Choose --level standard or --level deep for more chat checks. For one job, use --level json, tools, math or recall. Use --speed-only for a writing sample without a verdict.',
      why: 'The CLI can print progress separately from its JSON result. Sharing the worker keeps the lock, file checks and database rules consistent.',
      snippet: excerpt('native/src/main.rs', 'let offer = Offer::from_home(&home, job)', 'controller.start('),
      note: 'Run gauge recommend with the same options first. Review the transfer and pass its quote to --accept. A different file, publisher revision, configuration or cost requires a new decision.'
    },
    {
      id: 'archive', title: 'Where did the 9B test go?',
      what: 'The old dashboard looked for runs beside its own checkout. A second copy on the same PC could see the model and still miss its measurements.',
      why: 'Each file contributes exactly one validated SHA-256 digest. The two lists must match in order and length. Checking a single joined string could mistake a damaged file list for a complete model.',
      snippet: excerpt(history, 'v.files.iter().map(|p| &p.sha256).eq(&hashes)', 4, -2),
      note: 'Use “gauge import” with the old results folder to bring in compatible tests. Use “gauge link” with the weights folder to find model files.'
    }
  ]

  const edits = [
    {
      label: 'CLI help', title: 'Say what a recommendation costs',
      what: 'Explain that a recommendation does not download weights. This change needs no GPU or model.',
      snippet: excerpt('native/src/main.rs', 'Recommend(Selection),', 2, -1),
      edit: 'Replace the documentation line above Recommend with this line.',
      patch: '    /// Suggest a setup from memory and local tests without downloading model files.',
      check: 'cargo run --manifest-path native/Cargo.toml -- --help',
      expect: 'Look for the new sentence beside recommend. Leave the options and JSON output unchanged.'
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
      patch: '        let mut extra = wrong.clone();\n        extra["meta"]["shardSha256"] = serde_json::json!([wrong["meta"]["sha256"], "0".repeat(64)]);\n        assert!(legacy(extra, &cat).is_err());',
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
      edit: 'Replace the message. Keep the condition. Run the following commands from the repository root.',
      patch: "    case 'memoryUnknown': return 'At the last check, Gauge couldn’t read free system memory. Check available RAM in your system monitor, then choose “Check again”.'",
      check: "pnpm --dir desktop run check\npnpm --dir desktop run build\n$env:GAUGE_BROWSER = 'msedge'\nnode --test --test-name-pattern='missing sensors' desktop/spec/home.spec.mjs",
      expect: 'The first command checks types. The build copies your change into the app. The browser check opens Home at 320 px with a missing reading. It checks the system monitor advice, the visible “Check again” button and the absence of a launch. To pin the new wording too, add /available RAM/ to the copy checks in that test. The inspector uses different text.'
    }
  ]
  system[3].link = ['#conversation/0', 'Open chat after a test']
  return { system, test, sensor, cli, edits, conversation:openChatPath(excerpt), explore:comparisonPath(excerpt), rigs:rigPath(excerpt),
    activity:activityPath(excerpt), ticket:ticketPath(excerpt), ...instrumentPaths(excerpt), ...codingPaths(excerpt) }
}
