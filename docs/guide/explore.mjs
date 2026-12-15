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
      why:'One reading keeps the comparison still. Measuring a file requires permission later, on Home.'
    },
    {
      id:'plan', title:'Keep evidence attached to its file',
      what:'The list uses the same fit checks as Home. All files puts local copies first, including failed trials. A measured writing speed alone earns no chat verdict.',
      snippet:excerpt('native/src/plan/explore.rs','let (recent, mut answers)','setup: c.setup,'),
      note:'An answer check belongs to a specific runtime, device, quantization, placement, conversation limit and ordered list of hashes.',
      why:'Ignoring another quantization can be worse than showing no score. A different set of bytes can change the generated answer.'
    },
    {
      id:'screen', title:'Separate the question from the grade',
      what:'For you filters by fit and evidence for the selected task. Passing the tool check can qualify a file for that one task even when it failed another question.',
      snippet:excerpt(ranking,'export function success(',8),
      note:'The full grade stays on the file. Top sorts passing writing tests by speed with the same app categories open. Code repairs use a different comparison.',
      why:'A valid tool request proves neither that the tool was executed nor that the model can edit a repository.',
      link:['#coding/0','How a file and coding tool are paired']
    },
    {
      id:'files', title:'Ask GitHub for one revision',
      what:'Check for updates fetches the reviewed index. A commit identifier pins all three files during the check.',
      snippet:excerpt(refresh,'let rev = head.object.sha;','.context("Unrecognized tools index.")?'),
      note:'The index can describe support. It cannot replace the executable, start the worker or approve a download.',
      why:'If a maintainer edits the catalog during the request, following a moving branch could mix a new model with old documentation.'
    },
    {
      id:'archive', title:'Keep the last good snapshot',
      what:'The app checks the model files and their notes together. Popularity observations arrive separately. A missing activity update leaves the earlier data available.',
      snippet:excerpt(refresh,'let previous = old.activity.filter','db.write_index('),
      note:'The update checks cancellation before saving. A later Cancel cannot undo a completed write.',
      why:'A failed popularity request should never erase usable measurements or the last valid catalog.'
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
      what:'Choosing a file sends the requested test depth back to Home. A failed Deep test prompts a Deep retest. The model is still unloaded.',
      snippet:excerpt(ranking,'export function reviewLevel(',7),
      note:'Review the new estimate before accepting the test. A changed fingerprint withdraws the action.',
      why:'A Quick pass can leave a failed Deep question untested. Home offers the deeper test again.',
      deeper:{label:'Two checks at the boundary',sections:[
        {text:'The browser cannot open an arbitrary source. The requested page must be present in the validated local index.',snippet:excerpt(guard, 'pub(crate) async fn open_source(',15)},
        {text:'Home compares the requested file with the new quote. An old selection cannot quietly turn into a new download.',snippet:excerpt('desktop/src/app.ts','if (reviewed &&','home = h')}
      ]}
    }
  ]
}
