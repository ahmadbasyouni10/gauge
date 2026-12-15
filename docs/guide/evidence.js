// This is the two-run matrix in native/src/plan/tests.rs. The failed
// fixture misses the last question at its level. Both runs are synthetic.
function retests(names) {
  const levels = ['Quick', 'Standard', 'Deep']
  const counts = [3, 5, 6]
  return {
    id: 'retests', label: 'Retests', title: 'Does a Quick pass clear a Deep failure?',
    intro: 'A chat test misses its last question. The same setup passes a retest at 35 tokens/s with first output in 150 ms. Change the levels and the timestamp on the pass. What if the computer clock went backward?',
    source: 'Synthetic records · Planner tests',
    controls: select('failed','Failed test', levels, 2) +
      select('passed','Passing test', levels) +
      select('when','Pass timestamp', ['After the failure','At the same time','Before the failure']),
    render({ failed, passed, when }) {
      const resolved = when === 0 && passed >= failed
      const question = names[counts[failed]-1]
      const status = (level, i, miss) => i >= counts[level] ? 'Outside test'
        : miss && i === counts[level]-1 ? '<strong class="fault">Failed</strong>' : 'Passed'
      const clock = when === 1 ? 'The timestamps tie. The failure takes precedence in either reading order.'
        : 'The clock went backward. The retest ran second but has an earlier timestamp.'
      const action = resolved
        ? 'The newer pass covers the entire failed level. Both records stay in history.'
        : (when === 0 ? `The newer ${levels[passed]} test never asked “${question}”.` : clock) +
          ' The retest earns Cooking on its own. The result says “More to check” and links to the failure. ' +
          (when === 0 ? '' : 'Check the computer clock before retesting.')
      return metric(resolved ? 'Failure cleared' : 'Failed a check',
        resolved ? 'Home uses the '+levels[passed]+' pass' : 'Home keeps the '+levels[failed]+' failure') +
        `<p>${action}</p>
        <table class="attempts"><thead><tr><th scope="col">Check</th>
          <th scope="col">${levels[failed]} · ${counts[failed]-1}/${counts[failed]}</th>
          <th scope="col">${levels[passed]} · ${counts[passed]}/${counts[passed]}</th>
        </tr></thead><tbody>${names.slice(0,Math.max(counts[failed],counts[passed])).map((name,i)=>
          `<tr><th scope="row">${esc(name)}</th><td>${status(failed,i,true)}</td><td>${status(passed,i,false)}</td></tr>`).join('')}</tbody></table>`
    },
    takeaway: 'Only a strictly newer, complete pass at the same level or deeper clears the failure. A short writing sample, conflicting placement or speed alone cannot clear it. Auto can recommend a different file.',
    refs: '<a href="#test/17">Grading code</a> · <a href="#test/20">History lookup</a> · ' +
      link('native/src/plan/tests.rs','Planner fixtures') + ' · ' + link('docs/research/verdict.md','Chat verdicts')
  }
}

// This study and the Windows speed recording have different runtimes.
// A null in the public export is an unasked question, never a failed answer.
function chatTrials(data) {
  const trials = data.files.flatMap(file => file.runs.map(run => ({file, run})))
  const selected = trials.findLastIndex(({file}) => file.modelSha256 === book.variants[0].sha256)
  const reasons = {
    wordsOrFormat: 'Expected “tea/water”.',
    wrongCount: 'Expected 10 full packs and 5 loose cards.',
    invalidObject: 'Expected a single JSON object with no other text.',
    toolCallCount: 'Expected exactly one tool call.',
  }
  const outcome = code => code === null ? 'Skipped' : code === 'pass' ? 'Passed'
    : '<strong class="fault">Failed</strong> · '+esc(reasons[code])
  return {
    id: 'trials', label: 'Deep trials', title: 'Which answers failed in a real test?',
    intro: 'The walkthrough uses a synthetic result. These seven Deep tests ran on five files. Compare the two Qwen3.5 9B formats. Did the larger file fix a miss?',
    source: 'Measured · '+date(data.dateUtc)+' UTC · '+data.gpu+' · WSL2',
    controls: select('trial','Trial',trials.map(({file,run}) =>
      file.title+' '+file.quant+' · '+run.atUtc.slice(11,19)),selected),
    render({trial}) {
      const {file,run} = trials[trial]
      const {grade, passed, expected} = run.verdict
      const attempted = run.outcomes.filter(code => code !== null).length
      return metric(grade[0].toUpperCase()+grade.slice(1),
        `${file.title} · ${file.quant} · ${size(file.bytes)} · ${run.atUtc.slice(11,19)} UTC`) +
        `<p>Writing reached ${num(run.tokensPerSecond,1)} tokens/s. First output took ${num(run.firstMs)} ms. The answer checks then took ${num(run.checkMs/1000,3)} s.</p>
        <table class="attempts"><caption>${passed} of ${attempted} attempted checks passed · ${expected-attempted} skipped</caption>
        <thead><tr><th scope="col">Deep check</th><th scope="col">Outcome</th></tr></thead>
        <tbody>${data.checks.map((name,i) => `<tr><th scope="row">${esc(name)}</th><td>${outcome(run.outcomes[i])}</td></tr>`).join('')}</tbody></table>
        <details><summary>Measured setup and file</summary>
          <p>${esc(data.environment)} · ${esc(data.build)} · ${data.threads} threads · ${num(data.context)} tokens of context · ${esc(data.cache.toUpperCase())} cache. The loader confirmed ${file.reportedLayers} of ${file.requestedLayers} requested GPU layers.</p>
          <p>The writing sample used ${file.promptTokens} prompt tokens and ${data.output} output tokens. The timestamp marks the end of writing. Background load is unknown.</p>
          <p>Model SHA-256</p><pre>${esc(file.modelSha256)}</pre>
          <p>Check the table from the repository root. The public data contains outcomes only, so this cannot regrade replies.</p><pre>node --test test/chat-summary.test.mjs</pre>
        </details>`
    },
    takeaway: 'Deep requires six passes. Every run stopped after two misses. None reached “Find two records”, so retrieval remains untested. The Windows replay is a separate speed test.',
    refs: '<a href="#test/16">Stopping rule</a> · <a href="#concepts/replay">Windows replay</a> · ' +
      link(data.file,'Public measurements')+' · '+link('docs/research/chat-results.md','Findings')+' · '+
      link('test/chat-summary.test.mjs','Validation code'),
  }
}

function repairs(data) {
  const clients = {opencode: 'OpenCode', aider: 'Aider'}
  const names = {intervals:'Merge intervals', lru:'Expire cache entries', pages:'Sync pages',
    pool:'Cancel queued work', csv:'Parse streamed CSV'}
  const { policy, runtime, hardware, models, tasks } = data
  const seconds = ms => num(ms/1000,1)+' s'
  const records = data.results.map(pair => {
    const problems = tasks.map(task => {
      const tries = pair.attempts[task.id].map(([state, visible, hidden, ms]) => ({
        state, visible, hidden, ms,
        solved: state === 'changed' && visible === task.public && hidden === task.heldOut
      }))
      return { task, tries }
    })
    const tries = problems.flatMap(p => p.tries)
    const misses = tries.filter(t => !t.solved)
    const times = tries.map(t => t.ms).sort((a,b) => a-b)
    return { model:pair.model, client:pair.client, problems,
      both:problems.filter(p => p.tries.every(t => t.solved)).length,
      solved:tries.length-misses.length, count:tries.length,
      median:(times[4]+times[5])/2, total:times.reduce((a,b) => a+b),
      lost:misses.reduce((ms,t) => ms+t.ms,0) }
  })
  const best = records.toSorted((a,b) => b.both-a.both || b.solved-a.solved || a.total-b.total)[0]
  const cases = records.flatMap(row => row.problems)
  const visible = cases.flatMap(p => p.tries.filter(t => t.visible === p.task.public))
  const missed = cases.flatMap(p => p.tries.filter(t =>
    t.visible === p.task.public && t.hidden < p.task.heldOut)).length

  function outcome(t, task) {
    const limit = t.state === 'tokenLimit'
    const label = limit ? 'Token limit' : t.state === 'unchanged' ? 'No edit' : t.solved ? 'Solved' : 'Missed'
    const score = limit ? 'Ungraded' :
      `${t.visible}/${task.public}<span class="sr-only"> visible</span> · ${t.hidden}/${task.heldOut}<span class="sr-only"> held out</span>`
    return `<td><div><strong>${label}</strong><span>${score}</span><span>${seconds(t.ms)}</span></div></td>`
  }
  return {
    id: 'repairs', label: 'Harnesses', title: 'Which pair would you try first?',
    intro: 'A harness chooses the prompt, tools and edit format. Switch the 35B from OpenCode to Aider. What changes on the paging task?',
    source: 'RTX 3060 · '+date(data.dateUtc)+' UTC · Measured',
    controls: select('file','Model',models.map(m=>m.title),models.findIndex(m=>m.id===best.model)) +
      select('tool','Harness',Object.values(clients)),
    render({file,tool}) {
      const model = models[file], client = Object.keys(clients)[tool]
      const r = records.find(pair => pair.model === model.id && pair.client === client)
      const unattended = r.solved < r.count ? 'Cooked' : r.median <= 60_000 ? 'Cooking' : 'Simmering'
      return metric(r.both+' / '+tasks.length+' fixed twice', r.solved+' / '+r.count+' attempts solved · '+seconds(r.median)+' median') +
        `<p><strong>${r === best ? 'First for assisted repairs. ' : ''}${unattended} for unattended work.</strong> Misses took <span class="unit">${seconds(r.lost)}</span> of <span class="unit">${seconds(r.total)}</span>.</p>
        <table class="attempts"><caption>Checks passed · Visible · Held out</caption>
        <thead><tr><th scope="col">Repair</th><th scope="col">Round 1</th><th scope="col">Round 2</th></tr></thead>
        <tbody>${r.problems.map(({task,tries}) => `<tr data-task="${task.id}"><th scope="row">${names[task.id]}</th>${tries.map(t=>outcome(t,task)).join('')}</tr>`).join('')}</tbody></table>
        <p>A solve needs a changed file and every check passing. Across six pairs, ${missed} of ${visible.length} attempts that passed all visible checks failed a held-out case.</p>
        <details><summary>Measured setup · ${esc(model.quant)} · ${clients[client]} ${esc(data.clients[client])}</summary>
          <p>${esc(model.title)} ${esc(model.quant)} · ${model.gpuLayers} GPU layers.${model.cpuExpertLayers ? ' The recipe requested CPU placement for experts in '+model.cpuExpertLayers+' layers. The loader did not confirm individual experts.' : ''} ${client === 'opencode' ? 'OpenCode used Build mode with file tools.' : 'Aider rewrote whole files.'}</p>
          <p>${esc(hardware.environment)} · ${esc(hardware.gpu)} · Driver ${esc(hardware.driver)} · Browser open. llama.cpp ${esc(runtime.build)}, ${runtime.threads} threads, ${num(runtime.context)} tokens of context, ${esc(runtime.cache.toUpperCase())} cache. The ${runtime.workingSetMiB/1024} GiB server memory limit could cause disk rereads.</p>
          <p>Each attempt had ${policy.maxCalls} calls, ${num(policy.maxGeneratedTokens)} output tokens and ${policy.maxSeconds} seconds. Temperature ${policy.temperature}, seed ${policy.seed}. Client time includes retries and losses. Verification, loading and grading are separate.</p>
          <p>File SHA-256 in load order</p><pre>${model.sha256.join('\n')}</pre>
          <p>Gauge ${esc(data.gauge.revision.slice(0,7))} · ${link('docs/research/coding-protocol.md','Protocol')} · ${link('coding/tasks/README.md','Task definitions')} · ${link('coding/README.md','Run a comparison')} · ${link('coding/INSTALL.md','Install the isolated clients')}</p>
        </details>`
    },
    takeaway: 'Assisted work favors repairs solved twice, then total solves. Unattended work requires a perfect record. Five fixed problems cannot predict success on your own code.',
    refs: '<a href="#coding/0">Trace the study</a> · <a href="#edit/0">Trace an optional edit</a> · ' +
      link(data.file,'Public measurements') + ' · ' + link('docs/research/paired-results.md','Findings')
  }
}

function evidenceLessons(data, names) {
  return [chatTrials(book.chat), retests(names), repairs(data)]
}
