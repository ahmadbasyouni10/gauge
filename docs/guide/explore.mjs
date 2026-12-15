export function comparisonPath(excerpt) {
  const guard = 'desktop/src-tauri/src/explore.rs'
  const ranking = 'desktop/src/explore-data.ts'
  const refresh = 'native/src/index/refresh.rs'
  return [
    {
      id:'library', title:'Open Explore without a transfer',
      what:'Explore starts with the index on disk. It clears a hand-picked layer count so every file gets its own automatic fit check.',
      snippet:excerpt('native/src/plan/explore.rs','choices.layers = None;','let machine = gauge_sensors::preflight(root)'),
      note:'The CLI path is gauge explore. The desktop sends the same request through the browse command.',
      why:'One reading keeps the comparison still. Measuring a file requires permission later, on Home.',
      link:['#rigs/0','Compare a public report with this machine']
    },
    {
      id:'plan', title:'Keep evidence attached to its file',
      what:'The list uses the same fit checks as Home. All files puts local copies first, including failed trials. The chat verdict and the test for a specific job come from separate sets of questions.',
      snippet:excerpt('native/src/plan/explore.rs','let (answer, focused)','setup: c.setup,'),
      note:'An answer check belongs to a specific runtime, device, quantization, placement, conversation limit and ordered list of hashes.',
      why:'A different set of bytes can change the generated answer. A score for one file cannot stand in for another file.'
    },
    {
      id:'screen', title:'Separate the question from the grade',
      what:'For you checks fit and the job you chose. A single chat question gives a clue only until this file has a separate test for that job. A focused pass needs all three answers and usable speed.',
      snippet:excerpt(ranking,'export function success(',12),
      note:'As soon as a focused test exists for this job, Top drops the single-question clues. It compares writing speed for passing trials with the same app categories open. Coding uses separate evidence.',
      why:'A valid tool request proves neither that the tool was executed nor that the model can edit a repository.',
      deeper:{label:'Why a question and a chat grade can have different dates',sections:[
        {text:'Suppose a Deep test misses the document question. A later Quick test can pass JSON but it never asks the document question. Explore can show the new JSON pass. The Deep miss still counts against chat.', snippet:excerpt('native/src/plan/explore.rs','fn record(&mut self, r: &Run','let trial = saved.get_or_insert_with')},
        {text:'For that earlier clue the desktop follows the recorded run ID for the question. If both readings come from the same test there is no extra copy. A question skipped because a test stopped early has no new answer.',snippet:excerpt(ranking,'export function answerFor(',8)},
        {text:'This branch selects the full test for a job whenever the file has one. An unrelated or later chat result cannot replace it.', snippet:excerpt(ranking,'export function trialFor(',4)}
      ]},
      link:['#coding/0','How a file and coding tool are paired']
    },
    {
      id:'files', title:'Ask GitHub for one revision',
      what:'Check for updates fetches the reviewed index. A commit identifier pins the three core files and the optional Rigs file during the check.',
      snippet:excerpt(refresh,'let rev = head.object.sha;','.context("Unrecognized tools index.")?'),
      note:'The index can describe support. It cannot replace the executable, start the worker or approve a download.',
      why:'If a maintainer edits the catalog during the request, following a moving branch could mix a new model with old documentation.'
    },
    {
      id:'archive', title:'Keep the last good snapshot',
      what:'The app checks the model files and their notes together. Popularity observations arrive separately. A missing activity update leaves the earlier data available.',
      snippet:excerpt(refresh,'let reports = crate::rigs::update','db.write_index('),
      note:'The update checks cancellation before saving. A later Cancel cannot undo a completed write.',
      why:'A failed popularity request should never erase usable measurements or the last valid catalog.',
      link:['#rigs/0','How results from other computers stay separate']
    },
    {
      id:'archive', title:'Count seven days, even with gaps',
      what:'Hot looks up a second saved date exactly seven days earlier. It compares increases in likes for a model or stars for a project.',
      snippet:excerpt('native/src/index/activity.rs','let start = parse_day(&latest.day)?','out.stars = changes('),
      note:'If the matching date is missing, there is no ranking. New uses the original release date. Neither changes the local verdict.',
      why:'Seven observations could span weeks. A popularity trend also says nothing about speed on this computer.'
    },
    {
      id:'guard', title:'Return one file to Home',
      what:'A file choice takes the current job back to Home. Within Chat, a missed Deep question prompts a Deep retest. The model is still unloaded.',
      snippet:excerpt(ranking,'export function reviewLevel(',8),
      note:'Review the new estimate before accepting the test. A changed fingerprint withdraws the action.',
      why:'A Quick pass can leave a failed Deep question untested. Home offers the deeper test again.',
      deeper:{label:'Two checks at the boundary',sections:[
        {text:'A source link must be in the validated local index. The only separate destination is a fixed blank GitHub submission form.',snippet:excerpt(guard, 'pub(crate) async fn open_source(',15)},
        {text:'Home compares the requested file with the new quote. An old selection cannot quietly turn into a new download.',snippet:excerpt('desktop/src/app.ts','if (expected && !matchesFile','showOffer(h,')}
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
      note:'The local command gauge rig --preview ID produces the same JSON. The identifier is only used for lookup.',
      why:'Using the text on screen would lose the exact file and could round the measurements twice.',
      deeper:{label:'Check timing before sharing', sections:[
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
