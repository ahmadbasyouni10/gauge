export function activityPath(excerpt) {
  const native = 'native/src/conditions.rs'
  const ui = 'desktop/src/conditions.ts'
  return [
    {
      id:'sensors', title:'What else is running?',
      what:'The operating system gives Gauge a list of processes. Gauge keeps only broad categories such as browser or editor. The list is local.',
      snippet:excerpt('native/sensors/src/host.rs','let mut engine_seen',8),
      note:'A successful scan with no recognized apps and a failed scan are different. On WSL2, Linux processes are visible but ordinary Windows apps can escape this scan.',
      why:'A browser can have a hundred tabs or one. A category is one clue about the load. Saving window titles, file paths or browsing history would reveal too much.'
    },
    {
      id:'runtime',title:'Account for Gauge’s own server',
      what:'The writing test launches llama-server, so one visible engine is expected after loading. Before startup, another engine would make the comparison suspect.',
      snippet:excerpt(native,'pub(crate) fn read(m:',17),
      note:'The existing sampler checks when loading completes, while the prompt runs and at the last reading. A rapid test can finish between periodic samples. Even then the first and last readings bracket writing.',
      why:'Graphics activity can climb above the usual busy limit because of our own test. A high utilization number alone cannot tell us what is running.'
    },
    {
      id:'archive',title:'Choose by time, before looking at speed',
      what:'A repeat keeps the earlier test you chose, even after you close the app. For an ordinary test, SQLite searches outward in both directions, up to seven days away. The first eligible pair wins.',
      snippet:excerpt('native/src/history.rs','let low = at.saturating_sub(span)',15),
      note:'On 15 December 2026 UTC the first Linux Qwen3.5 9B test ended at 11:46:35. The next ended at 11:47:40 with video encoding active. These two were the only eligible pair at that point.',
      why:'A faster earlier result could make the slowdown look bigger. Choosing by time avoids that selection bias. Other settings can fill the first page of history, so this search reads past it.'
    },
    {
      id:'guard',title:'Change the apps, keep the setup',
      what:'Compare the ordered file hashes, CPU, GPU, driver when reported, runtime build, memory capacity, conversation limit, prompt length, cache, layer placement and checks. Reject overlapping trials.',
      snippet:excerpt(native,'let eligible = |other: &Run|',25),
      note:'Browser plus music can be compared with browser alone. Swapping music for voice chat changes two things at once. A partial scan during the writing sample also prevents a match.',
      why:'Matching names alone can mix quantizations. Matching just the amount of free memory can mix different model placements and runtimes.',
      deeper:{label:'Read each setting side by side',sections:[
        {text:'The complete sample checks and the separate recording provide further safeguards after the summary fields match.',snippet:excerpt(native,'fn matches(a: &Run',19)}
      ]}
    },
    {
      id:'screen',title:'Translate speed into time',
      what:'The first pair wrote 54.78 and 54.74 tokens/s. Divide 500 by each rate. Both estimates round to 9.1 seconds after startup, even though the measurements differ.',
      snippet:excerpt(ui,'function finding(',12),
      note:'These were 128-token samples on an RTX 3060 under WSL2. Both missed the same instruction. Neither gets a passing verdict. Across four runs per group the medians were 54.87 and 54.80 tokens/s.',
      why:'A percentage shown to three decimal places would make a tiny difference look decisive. Two observations cannot isolate an app’s effect.',
      deeper:{label:'Why can a nine-second answer take a minute?',sections:[
        {text:'The clock starts well before generation. For a local file, Gauge checks the bytes before passing it to the runtime. See docs/research/storage.md for a separate eight-run experiment on 15 December 2026.',snippet:excerpt('native/src/library/staging.rs','gauge_acquire::hash_file(path, cancel',7)},
        {text:'Under WSL2 on the same 3060, median server startup for this 9B file took 29.619 s from the Windows mount and 1.481 s from Linux storage. Writing stayed close at 53.13 and 53.26 tokens/s. Windows native performance is a separate question.',snippet:excerpt('native/src/session.rs','let load_ms = start.elapsed()',8)},
        {text:'The whole Quick test took 61.710 s and 11.710 s at the median. The temporary Linux copy cost 5.29 GiB and 27.71 seconds to copy and verify once. If you keep a chat open, you pay the load cost only at the start.',snippet:excerpt('native/src/session.rs','run.elapsed_ms = Some',7)}
      ]}
    },
    {
      id:'plan',title:'Review the repeat before it runs',
      what:'After opening or closing a group of apps, choose Review repeat test. Gauge requests the same file and settings with a fresh memory reading and download cost.',
      snippet:excerpt(ui,'export async function repeatQuote(', 'if (sameGroups(m.apps,r.apps))'),
      note:'On the command line, gauge compare-apps ID reads the two records without starting a test. Use gauge history to find the ID.',
      why:'Gauge rechecks the memory capacity, hardware, driver and recording before showing a repeat and again before spending any bytes. A saved test cannot authorize a transfer. A missing baseline cannot be silently replaced by a closer result.',
      deeper:{label:'Follow the baseline into the next launch',sections:[
        {text:'A folder scan can finish after the person changes a setting. Gauge waits for that scan and asks for the current price again. Only a matching test level keeps the earlier baseline.',snippet:excerpt('desktop/src/app.ts','const repeat = expected?.repeat?', 'await repeatQuote(choices,repeat)')},
        {text:'The repeat uses the earlier test ID. Only a test sends it to the worker. Changing the task starts a separate comparison.',snippet:excerpt('desktop/src/bridge.ts','start: (h: Home, job: Job)',9)},
        {text:'Recheck the saved result under the inference lock. The new run records the ID so that reopening it preserves the comparison.',snippet:excerpt('native/src/session.rs','if let Some(id) = offer.repeat_of',13)}
      ]}
    }
  ]
}
