export function comparisonPath(excerpt) {
  const guard = 'desktop/src-tauri/src/explore.rs'
  const ranking = 'desktop/src/explore-data.ts'
  const refresh = 'native/src/index/refresh.rs'
  const publisher = 'native/src/index/publisher.rs'
  const finder = 'desktop/src/publisher.ts'
  return [
    {
      id:'library', title:'Start with files Gauge knows how to test',
      what:'For new files, choose New → Find on Hugging Face. For coding tools, open a harness and check GitHub releases. Both work without a single community report.',
      snippet:excerpt('native/src/plan/explore.rs','choices.layers = None;','let machine = gauge_sensors::preflight(root)'),
      note:'The desktop browse command and gauge explore start with a reviewed list that works offline. Sources & updates can check GitHub daily. Each publisher list has its own refresh setting.',
      why:'Explore takes one new reading and clears any manual layer count. Each file gets its own automatic fit check under the same conditions. Starting a test requires permission on Home.',
      deeper:{label:'Where new releases come from',sections:[
        {text:'Imagine installing Gauge three months from now. Home can still price a file from this build. When that list is more than 30 days old, a date appears with a shortcut to new listings. Checking GitHub today and finding the same list leaves its original date alone.',snippet:excerpt('desktop/src/views.ts','!h.publisherCheckedAt && olderIndex(h.catalogDate)',4)},
        {text:'The app can ask publishers directly, even if nobody submits a test or updates the project. With New selected, open Find on Hugging Face to see newly created repositories. Use Trending models for the site’s own trends. Each list has its own optional daily check when opened. Only submitting the search sends your words.',snippet:excerpt(finder,'if (optedIn && !this.input && current()',3)},
        {text:'Try gauge discover --recent --online. Then disconnect and repeat without --online. Both responses show the same last successful check. Gauge verifies the creation order before saving the list. A new repository might package an old model. New in the reviewed index uses the original release date.',snippet:excerpt('native/src/index/publisher/projects.rs','pub(super) fn creation_order(',14)},
        {text:'The latest repository and one reviewed commit have different addresses. A commit is a particular version of a repository. A publisher might have changed only the README since the review.',snippet:excerpt('native/acquire/src/publisher.rs','Self::HubFiles(repo) => Ok((',11)},
        {text:'The project checks new repositories even when nobody runs the desktop. A maintainer can inspect the exact revision from the issue. The review example checks one precision, its own file length and the original settings. Only a person can check what the license allows and decide whether the evidence merits a review.',snippet:excerpt('native/src/index/publisher/estimate/review.rs','let request = Listing::HubRevision',13)}
      ]},
      link:['#rigs/0','Compare a public report with this machine']
    },
    {
      id:'plan', title:'Keep evidence attached to its file',
      what:'The list uses the same fit checks as Home. All files puts local copies first, including failed trials. The chat verdict and the test for a specific job come from separate sets of questions.',
      snippet:excerpt('native/src/plan/explore.rs','let (answer, focused)','setup: c.setup,'),
      note:'An answer check belongs to a specific runtime, device, quantization, placement, conversation limit and ordered list of hashes.',
      why:'A different set of bytes can change the generated answer. A score for one file cannot stand in for another file.',
      deeper:{label:'Why the 9B can show a speed without a grade',sections:[
        {text:'The older llama-bench report for Qwen3.5 9B Q4_K_M says 52.4 tokens/s. Its job was to time writing. It asked no questions. Even an identical device name leaves the computer that ran an imported test uncertain.',snippet:excerpt(ranking,'export function importedSpeed(',10)},
        {text:'Run gauge recommend. The measured count includes files with a saved speed. The optional imported count is the subset for which the evidence comes only from an import. A chat test on this computer takes priority if you have both.',snippet:excerpt('native/src/plan.rs','let mut measured = 0;',20)},
        {text:'Compare the file in All files and its details. When a specific task has no test, both can show a local chat result as a clue. The task stays ungraded. You can still inspect the older measurement in Test history.',snippet:excerpt('desktop/src/explore-view.ts','const sample = setup.last && importedSpeed',6)}
      ]}
    },
    {
      id:'screen', title:'Separate the question from the grade',
      what:'For you checks fit and the job you chose. A single chat question gives a clue until this file has a separate test for that job. All three answers must then pass. If the driver changed, measure speed again before ranking it.',
      snippet:excerpt(ranking,'export function success(',12),
      note:'As soon as a focused test exists for this job, Top drops the single-question clues. It compares writing speed for passing trials with the same app categories open. Coding uses separate evidence.',
      why:'A valid tool request proves neither that the tool was executed nor that the model can edit a repository.',
      deeper:{label:'Why a question and a chat grade can have different dates',sections:[
        {text:'Suppose a Deep test misses the document question. A later Quick test can pass JSON but it never asks the document question. Explore can show the new JSON pass. The Deep miss still counts against chat.', snippet:excerpt('native/src/plan/explore.rs','fn record(&mut self, r: &Run','let trial = saved.get_or_insert_with')},
        {text:'On 16 December the 0.5B processor run wrote at 102.7 tokens/s. It missed all three questions. Explore puts 0 of 3 passed first. When a separate trial supplies the writing speed, look for a date on each line.',snippet:excerpt('desktop/src/explore-view.ts',"if (missed && !single && answer.verdict.reason==='failed')",6)},
        {text:'For that earlier clue the desktop follows the recorded run ID for the question. If both readings come from the same test there is no extra copy. A question skipped because a test stopped early has no new answer.',snippet:excerpt(ranking,'export function answerFor(',8)},
        {text:'This branch selects the full test for a job whenever the file has one. An unrelated or later chat result cannot replace it.', snippet:excerpt(ranking,'export function trialFor(',4)}
      ]},
      link:['#coding/0','How a file and coding tool are paired']
    },
    {
      id:'files', title:'Ask GitHub for one revision',
      what:'In Sources & updates, choose Check GitHub to fetch the reviewed list. A commit identifier pins the three core files and the optional Rigs file during the check.',
      snippet:excerpt(refresh,'let rev = head.object.sha;','.context("Unrecognized tools index.")?'),
      note:'The index can describe support. It cannot replace the executable, start the worker or approve a download.',
      why:'If a maintainer edits the catalog during the request, following a moving branch could mix a new model with old documentation.',
      deeper:{label:'Why an update does not move the row you are reading',sections:[
        {text:'The reviewed list and two Hugging Face lists each have their own switch. With permission, Gauge checks on opening that view after 24 hours. If it can’t record the attempt, it leaves the network alone. You can still check manually.',snippet:excerpt('desktop/src/daily.ts','export function beginDaily(','return recorded')},
        {text:'Suppose you went offline during the last check. A later attempt time without a new saved response can also mean you stopped the check. Gauge gives you the next opening time and keeps the last successful date separate.',snippet:excerpt('desktop/src/daily.ts','function lastCheck(',7)},
        {text:'Two checks can be due together. The daily publisher check waits for GitHub before reserving its turn. Keeping the space above the saved list steady matters. At a width of 390 pixels, adding a status line after the pointer landed used to turn a click on the second result into a request for the first.',snippet:excerpt(finder,'const pending = optedIn && this.waitForIndex(true)','await pending')},
        {text:'Suppose the publisher moves a model up one row while you are reaching for a different one. The existing rows keep their original order until you choose Show updates. The new list is already here. Applying it costs no extra request.',snippet:excerpt(finder,'private compareList(',12)},
        {text:'A completed GitHub review waits while you read. The next search uses it. Gauge replaces the counts, choices and dates together, keeping the cursor in your search field. Opening another list or closing the index details also accepts the review.',snippet:excerpt('desktop/src/explore.ts','const next = this.index.take()',8)},
        {text:'A review can arrive years after a model’s release. On 16 December we added Qwen’s 0.6B and 1.7B Q8_0 files for Qwen3, released in April 2025. Count ordered file fingerprints by precision. For a new tool, check the ID and repository. Neither a renamed project nor another personal copy counts as a new release.',snippet:excerpt('desktop/src/index-check.ts','export function additions(','return [...models,...tools]')},
        {text:'Try opening a second file in Inspect memory. If a split model’s second part changes while the picker is open, even an identical title, precision and size can hide a new file. Rust now includes the fingerprints for every choice. The window compares them in order before accepting the estimate.',snippet:excerpt('desktop/src/machine.ts','function matchesPreview(',6)},
        {text:'Try Qwen/Qwen3-0.6B-GGUF. This file is now in the review. If you saw the file before, the original time on the saved Hugging Face listing stays put. The current catalog supplies the action. A review tells you which bytes can be tested. It cannot tell you how fast your computer can run them.',snippet:excerpt('native/src/index/publisher/choices.rs','pub(super) fn list(files:',20)},
        {text:'A separate GitHub job samples public activity and checks the files. It runs independently of the app. If a provider asks for a pause, the reader and publisher share that limit. A skipped page remains a gap.',snippet:excerpt('tools/catalog/refresh.mjs','const session = { send','const asOf = now()')},
        {text:'What if GitHub saves the issue but loses the reply? A small comment in the issue contains the public review data. The collector compares it with the last saved version before asking for more models. A stale close on the wrong version cannot settle a newer review.',snippet:excerpt('tools/catalog/delivery.mjs','export function reconcile(',17)},
        {text:'The collector can recover a file that has already dropped off Trending. In a replay with three files in one interrupted delivery, the retry used its daily checks on the two newly arrived repositories. Take out the recovery and those slots go to files it already checked.',snippet:excerpt('test/signals.test.mjs',"test('recovery reserves daily discovery slots",17)}
      ]}
    },
    {
      id:'archive', title:'Keep a copy for offline use',
      what:'The app checks the model files and their notes together. Popularity observations arrive separately. A missing activity update leaves the earlier data available.',
      snippet:excerpt(refresh,'let reports = crate::rigs::update','db.write_index('),
      note:'The update checks cancellation before saving. A later Cancel cannot undo a completed write.',
      why:'A failed popularity request should never erase usable measurements or the last valid catalog.',
      link:['#rigs/0','How results from other computers stay separate']
    },
    {
      id:'archive', title:'Count seven days, even with gaps',
      what:'Hot looks up a second saved date exactly seven days earlier. It compares increases in likes for a model or stars for a project.',
      snippet:excerpt('native/src/index/activity.rs','let start = parse_day(&latest.day)?','out.earlier_stars ='),
      note:'If the latest week has no comparable likes, Gauge can show a clearly dated earlier week. Stars have their own dates. A flat or falling count is a comparison and takes priority over an older gain.',
      why:'Seven observations could span weeks. A popularity trend also says nothing about speed on this computer.',
      deeper:{label:'What happens if a day goes missing?',sections:[
        {text:'The first public observations were on 15 and 16 December 2026. That made 22 December the earliest possible week for a source seen on the 15th. If only stars came back on the first day, likes would have to wait. Each section uses the dates for its own entries.',snippet:excerpt('desktop/src/explore-data.ts','export function observedPeriod(', 'return {first,through}')},
        {text:'The reader looks for the newest pair of dates exactly seven days apart with at least one matching source. It never fills in a row with data from a different week.',snippet:excerpt('native/src/index/activity.rs','for last in self.days.iter().rev().skip(1)',12)},
        {text:'New looks at the last 90 UTC dates. It checks both the release and the review date. At midnight the heading and rows change together without an extra request.',snippet:excerpt(ranking,'export function releaseWindow(',5)}
      ]}
    },
    {
      id:'screen', title:'Ask the publisher directly',
      what:'Open Explore → Find on Hugging Face. Type unsloth/Qwen3.5-0.8B-GGUF and choose Check files. Until you submit, those words stay here.',
      snippet:excerpt(finder,'const report = await api.discover(',9),
      note:'This fetch reads at most 1 MiB of public metadata. From a tool’s page you can also check its latest GitHub release. If a listing offers Estimate memory, checking the original model takes up to 128 KiB more. None of these steps installs anything.',
      why:'A reviewed index can fall behind. Live lookup lets you see what exists without waiting for other people to run Gauge.',
      deeper:{label:'What if the source goes away?',sections:[
        {text:'Opening a saved list needs no connection. A search query and its results are never saved. A repository you open and its validated file list can be saved.',snippet:excerpt(publisher,'if matches!(query, Query::Search',9)},
        {text:'The publisher cache reserves separate spaces for up to 32 review listings and 16 latest listings. They share a two MiB limit with tool releases and Trending. The first files dropped under pressure are the oldest unpinned listings. Verified files and their test history live separately.',snippet:excerpt('native/src/index/publisher/cache.rs','fn insert(&mut self, item: Record)',7)},
        {text:'A GitHub repository can publish more than one product. Qwen Code releases a command-line client, a desktop app and a software development kit. Gauge checks one page of releases and compares the publication dates of stable command-line versions.',snippet:excerpt('native/src/index/publisher/projects.rs','let window = Listing::GitHubRelease(expected)',12)},
        {text:'A publisher might leave a file out of a partial reply. More complete data at the same commit may add it later, even if it sorts first. Every old file still needs the same ordered parts and hashes. If two files now claim one precision, Gauge can withdraw that choice.',snippet:excerpt('native/src/index/hub.rs','pub(super) fn preserves_groups(',17)},
        {text:'Suppose a review removes a file but the publisher still offers it next to a supported one. This profile remembers the fingerprint. The same bytes can’t come back as an extra precision. The original result stays readable. A new installation cannot remember reviews it never saw.',snippet:excerpt('native/src/index/publisher.rs','let withdrawn = retained::withdrawn(db)?',10)},
        {text:'Older revisions and contradictory metadata cannot replace good results. A refusal from a provider gives Gauge a time to try again. The waiting period survives a restart.',snippet:excerpt('native/src/index/publisher/cache.rs','let seconds = until.saturating_sub',16)}
      ]}
    },
    {
      id:'library', title:'Find out which bytes belong together',
      what:'One repository can contain dozens of sizes, image adapters and incomplete files. A file can even appear under two names. Each complete set needs the correct names, byte counts and SHA-256 fingerprints.',
      snippet:excerpt('native/src/index/hub.rs',"fn confirmed<'a>(",17),
      note:'The reviewed Qwen4 file uses a separately named lookup table. Gauge can match that exact pair. It cannot guess which table goes with an unfamiliar file.',
      why:'The repository’s total size can refer to a different precision. Using it to quote a smaller download would overstate the cost.',
      deeper:{label:'What if two sources disagree?',sections:[
        {text:'Try bartowski/Qwen2.5-1.5B-Instruct-GGUF. Estimate memory compares the parameter count in the GGUF listing with the original weights. A match lets Gauge read config.json at the original model’s exact commit. The one exception below also needs that configuration.',snippet:excerpt('native/src/index/publisher/estimate.rs','let original: Original =','let (layers, bytes) = shape::cache_layout')},
        {text:'Disk is where you save a file. RAM is where the processor works with it. Give a test computer 512 MiB of disk and 2 GiB of available RAM. The smallest download in our example is 601,054,816 bytes. Two files may fit in memory, but even the smallest needs another 62 MiB on disk.',snippet:excerpt('desktop/src/publisher-view.ts','function listingLimit(',10)},
        {text:'Try unsloth/Qwen3-0.6B-GGUF. Its original model shares a table between reading and predicting tokens. The two published parameter counts differ by exactly 151,936 token slots × 1,024 values each. Gauge checks the full model and the size of that shared table. One extra parameter would rule out this estimate.',snippet:excerpt('native/src/index/publisher/shape.rs','if let Some(extra) = extra_parameters',9)},
        {text:'Open How this was estimated. Original settings on Hugging Face points to the exact configuration Gauge used. Following a moving branch like main could explain a different number next week.',snippet:excerpt('native/src/index/publisher.rs','fn settings_link(&self)',9)},
        {text:'For a dense Qwen2 model, two 16-bit vectors per KV head need 4 bytes per position in that head. Multiply by 28 layers, 2 KV heads per layer and 128 values per head. That is 28,672 bytes per token. The published Qwen3 4B Instruct 2507 head width is 128 even though dividing hidden width by head count gives 80.',snippet:excerpt('native/src/index/publisher/shape.rs','let d = c.head_dim',15)},
        {text:'At 4,096 tokens the 1.5B Qwen2.5 conversation cache takes 112 MiB. Add 512 MiB for engine workspace and the 986,048,768-byte Q4_K_M file. The result is about 1.53 GiB, plus room for other apps. This estimates processor memory. It can’t prove the actual file layout, speed or quality.',snippet:excerpt('desktop/src/publisher-view.ts','const positions = Math.ceil(context/256)',10)},
        {text:'On 16 December 2026 two Qwen3.5 9B Q8_0 files both showed 8.9 GiB. Their sizes differed by 832 bytes and their hashes differed too. Gauge can point to another publisher’s reviewed copy. A test stays with the exact file.',snippet:excerpt('desktop/src/publisher-view.ts','const alternatives = data.rows.filter',10)},
        {text:'The Qwen4 table is called ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf at the source. The loader needs numbered parts. The two names in File identifiers describe the same bytes. On 16 December the publisher had eight sets with gaps in the numbering. Gauge could confirm both parts of one, IQ3_XXS.',snippet:excerpt('desktop/src/panels.ts','export function fileIdentifiers(',5)},
        {text:'The Qwen3.8 Flash Next listing had a different problem. Three six-part sets shared parts two and three, then diverged. Gauge lists the conflict separately and leaves those three sets out. A file larger than system memory triggers a size comparison. How much of it the operating system would keep in memory is a different question.',snippet:excerpt('native/src/index/hub.rs','let conflicting_splits = duplicates',5)},
        {text:'A publisher can write BF16 as bf16 or use a dot before Q4_K_M. Compare only that final label without regard to case. Keep the rest of the filename exact. A different name might belong to a different model.',snippet:excerpt('native/src/index/publisher/choices.rs',"fn stem<'a>(",7)},
        {text:'The latest files and a reviewed commit are separate requests. If they refer to the same commit, Gauge checks the ordered files in both replies. It can learn that a name is ambiguous and remove the offer. It also checks a verified copy even when the old listing has left the cache.',snippet:excerpt('native/src/index/publisher/cache.rs','pub fn check_update(',22)},
        {text:'Even an older app can write a new date. Suppose it missed a second name for the same bytes. When you return to this version, Gauge checks all saved replies for the same repository and commit before offering the file. The retired copy can’t authorize a new test, even if you had verified it earlier.',snippet:excerpt('native/src/index/publisher/cache/copies.rs','fn withdraw(rows:',19)},
        {text:'A file can move without changing its contents. The proof for an unusual split includes each path, length and digest in order. A later edit cannot put a new path on an old reading.',snippet:excerpt('native/src/index/hub.rs','pub(super) fn confirmation(',12)}
      ]}
    },
    {
      id:'plan', title:'Try a precision outside Auto',
      what:'Choose Q4_K_S. Gauge can estimate another precision if it can verify the same publisher, revision, original model, architecture and license. The fit estimate is separate from the test.',
      snippet:excerpt('native/src/index/publisher/choices.rs','if list.repo != base.repo',12),
      note:'This selection changes one quote. On 16 December 2026 the installed Ubuntu app tested that Q4_K_S file on a processor. It wrote 72.3 tokens/s and passed one of three Quick checks. Auto kept its existing list.',
      why:'A compatible name does not prove the bytes match. The app checks the actual file again before the engine can load it.',
      deeper:{label:'What happens on Test?',sections:[
        {text:'Suppose the metadata changes the required memory by 144 MiB while you read the offer. Even if it still fits, the new amount needs your approval. Ordinary changes to free memory only matter when the allocation no longer fits.',snippet:excerpt('native/src/session.rs','fn same_memory(',7)},
        {text:'The downloaded bytes must match the fingerprint. For an extra precision Gauge then checks the file header, including the declared architecture, layer count, context and expert count.',snippet:excerpt('native/src/session.rs','let check_layout = |path:',14)},
        {text:'Looking at a long list of other models can push the old listing out of the browsing cache. A verified choice keeps its exact evidence separately and checks it against the reviewed layout on every return.',snippet:excerpt('native/src/index/publisher/retained.rs','pub(crate) fn verified(',12)}
      ]}
    },
    {
      id:'guard', title:'Return one file to Home',
      what:'A file choice takes the current job back to Home. Within Chat, a missed Deep question prompts a Deep retest. The model is still unloaded.',
      snippet:excerpt(ranking,'export function reviewLevel(',8),
      note:'Review the new estimate before accepting the test. A changed fingerprint withdraws the action.',
      why:'A Quick pass can leave a failed Deep question untested. Home offers the deeper test again.',
      deeper:{label:'Two checks at the boundary',sections:[
        {text:'A source link must match a validated index link, a saved public listing or the fixed blank GitHub submission form.',snippet:excerpt(guard, 'pub(crate) async fn open_source(',15)},
        {text:'Home compares the requested file with the new quote. An old selection cannot quietly turn into a new download.',snippet:excerpt('desktop/src/app.ts','if (expected && (!matchesFile','showOffer(h,')}
      ]}
    }
  ]
}

export function rigPath(excerpt) {
  const collection = 'native/src/rigs.rs'
  const entries = 'native/src/rigs/report.rs'
  const store = 'native/src/rigs/store.rs'
  const guards = 'native/src/rigs/hardware.rs'
  return [
    {
      id:'archive', title:'Keep public evidence in its own collection',
      what:'The five Windows reports started as published project trials. They can guide a choice without turning into five community users or five runs in your history.',
      snippet:excerpt(store,'fn trusted(',15),
      note:'The reviewed JSON pins the file hashes and approach to testing. A project trial cannot be relabeled as a community submission during refresh.',
      why:'A changed label would make the same result look like independent corroboration. A later withdrawal can remove a community row.'
    },
    {
      id:'plan', title:'Ask what actually matches',
      what:'A 12 GiB graphics card and a computer with 12 GiB of system memory can place very different files. Match the kind of memory first.',
      snippet:excerpt(guards,'pub fn similarity(',13),
      note:'For example, a 12 GiB card and a 13 GiB card are close in capacity. The difference is within one eighth of the smaller total. A 16 GiB card misses that cutoff.',
      why:'Summing multiple cards assumes that the loader can place the model across all of them. This planner uses one.',
      deeper:{label:'When a model name also matches', sections:[
        {text:'An approved chip family and equal rounded capacity give a closer match. Check the driver and open apps separately.',snippet:excerpt(guards,'let mut best = Match::Other;',19)}
      ]}
    },
    {
      id:'archive', title:'Notice a suspicious reading',
      what:'Outliers sit apart from normal comparisons. Start with basic bounds. For a group of at least five other matching measurements, compare the speed with the median.',
      snippet:excerpt(collection,'let mut rates: Vec<_> = self',17),
      note:'A rate under a quarter or over four times the median deserves another look. Reports count trials, so they may come from one person.',
      why:'A faster computer is a poor reason to call a report wrong. Use a review flag and keep all shared results out of local grades.'
    },
    {
      id:'guard', title:'Start from one recording',
      what:'Preview my result sends a test identifier to Rust. It reads the checked result and its separate recording, including older trials that still matter on Home.',
      snippet:excerpt(collection,'pub fn preview(',17),
      note:'In Test history, open the recording and expand Local test ID and file hashes. Copy the ID. Run gauge rig --preview ID to see the same JSON, or gauge replay ID for the recording.',
      why:'Using the text on screen would lose the exact file and could round the measurements twice.',
      deeper:{label:'Check timing before sharing', sections:[
        {text:'Two repeats can round to the same minute and writing speed. Compare the seconds on those rows. Only the private result shows a command-line identifier. The report omits it.',snippet:excerpt('desktop/src/local-identities.ts','export function localTestId(', 'if (run.id === id) return id')},
        {text:'The recorded first reply and the summary come from the same event. Flooring two separate offsets can introduce a millisecond of difference.',snippet:excerpt('native/src/history.rs','let first = trace.delta_ms',10)}
      ]}
    },
    {
      id:'files', title:'Choose every public field',
      what:'Rust constructs a smaller object with the UTC day, rounded hardware, file, engine, settings, timings and pass or miss for each attempted check.',
      snippet:excerpt(entries,'let report = Self {',22),
      note:'The report can still distinguish a rare setup. Read it before copying. A skipped answer has no entry in checks.',
      why:'Removing private fields from a full record would expose new fields by default. Building the report from an explicit list avoids that.',
      link:['#concepts/trials','Compare the actual misses in the Windows study']
    },
    {
      id:'screen', title:'Stop at the clipboard',
      what:'Copy report writes the exact preview to the clipboard. The GitHub button opens a blank form. Posting there exposes the report and your GitHub account.',
      snippet:excerpt('desktop/src/rigs.ts','await navigator.clipboard.writeText(payload)',11),
      note:'A maintainer can check consistency and duplicates with gauge rig --check FILE, built from the current catalog. A reviewed change to the repository makes the result available to others.',
      why:'Review can catch impossible settings or a broken test sequence. It cannot prove a stranger ran the test or independently grade a reply without the answer text.'
    }
  ]
}
