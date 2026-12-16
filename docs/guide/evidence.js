// Keep the protocol name in the data and use the same wording as the desktop.
const questionLabel = name => name === 'Call a tool' ? 'Write a tool request' : name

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
      const question = questionLabel(names[counts[failed]-1])
      const status = (level, i, miss) => i >= counts[level] ? 'Outside test'
        : miss && i === counts[level]-1 ? '<strong class="fault">Failed</strong>' : 'Passed'
      const clock = when === 1 ? 'The timestamps tie. The failure takes precedence in either reading order.'
        : 'The clock went backward. The retest ran second but has an earlier timestamp.'
      const action = resolved
        ? 'The newer pass covers the entire failed level. Both records stay in history.'
        : (when === 0 ? `The newer ${levels[passed]} test never asked “${question}”.` : clock) +
          ` The retest earns Cooking on its own. The result says “${when === 0 ? levels[failed]+' needs a retest' : 'Check the test dates'}” and links to the failure. ` +
          (when === 0 ? '' : 'Check the computer clock before retesting.')
      return metric(resolved ? 'Failure cleared' : 'Failed a check',
        resolved ? 'Home uses the '+levels[passed]+' pass' : 'Home keeps the '+levels[failed]+' failure') +
        `<p>${action}</p>
        <table class="attempts"><thead><tr><th scope="col">Check</th>
          <th scope="col">${levels[failed]} · ${counts[failed]-1}/${counts[failed]}</th>
          <th scope="col">${levels[passed]} · ${counts[passed]}/${counts[passed]}</th>
        </tr></thead><tbody>${names.slice(0,Math.max(counts[failed],counts[passed])).map((name,i)=>
          `<tr><th scope="row">${esc(questionLabel(name))}</th><td>${status(failed,i,true)}</td><td>${status(passed,i,false)}</td></tr>`).join('')}</tbody></table>`
    },
    takeaway: 'Only a strictly newer, complete pass at the same level or deeper clears the failure. A short writing sample, conflicting placement or speed alone cannot clear it. Auto can recommend a different file.',
    refs: '<a href="#test/18">Grading code</a> · <a href="#test/21">History lookup</a> · ' +
      link('native/src/plan/tests.rs','Planner fixtures') + ' · ' + link('docs/research/verdict.md','Chat verdicts')
  }
}

// A null in the public export is an unasked question, never a failed answer.
function chatTrials(data) {
  const {trials} = data
  const [q4,q5] = book.variants.slice(0,2).map(v => trials.findLast(run => run.modelSha256 === v.sha256))
  const test = data.commit ? 'test/windows-checks.test.mjs' : 'test/chat-summary.test.mjs'
  const findings = data.commit ? 'docs/research/windows-checks.md' : 'docs/research/chat-results.md'
  const reasons = {
    wordsOrFormat: 'Expected “tea/water”.',
    wrongCount: 'Expected 10 full packs and 5 loose cards.',
    invalidObject: 'Expected a single JSON object with no other text.',
    toolCallCount: 'Expected exactly one tool call.',
  }
  const outcome = code => code === null ? 'Skipped' : code === 'pass' ? 'Passed'
    : '<strong class="fault">Failed</strong> · '+esc(reasons[code])
  return {
    label: data.commit ? 'Windows · Installed CLI' : 'Linux under WSL2',
    source: 'Measured · '+date(data.dateUtc)+' UTC · '+data.gpu+' · '+trials.length+' trials',
    controls: select('trial','Trial',trials.map(run => {
      const repeated = trials.some(other => other !== run && other.modelSha256 === run.modelSha256)
      return run.title+' '+run.quant+(repeated ? ' · '+run.atUtc.slice(11,16) : '')
    }),trials.indexOf(q4)),
    render({trial}) {
      const run = trials[trial]
      const {grade, passed, expected} = run.verdict
      const attempted = run.outcomes.filter(code => code !== null).length
      const lesson = run === q5 || run.modelSha256 === q4.modelSha256
        ? `${q5.quant} adds ${size(q5.bytes-q4.bytes)} over ${q4.quant}. Both 9B files missed the same instruction and gave the wrong count.`
        : run.outcomes[4] === 'invalidObject' ? 'The totals reply failed the JSON check. We cannot tell whether the arithmetic was right.'
        : run.outcomes[4] === null ? 'The second miss stopped the test before it could ask for totals.'
        : 'This file wrote fastest in this study. It missed the same two checks as both 9B files.'
      return metric(grade[0].toUpperCase()+grade.slice(1),
        `${run.title} · ${run.quant} · ${size(run.bytes)} · ${run.atUtc.slice(11,19)} UTC`) +
        `<p>Writing reached ${num(run.tokensPerSecond,1)} tokens/s. First output took ${num(run.firstMs)} ms. The answer checks then took ${num(run.checkMs/1000,3)} s.</p>
        <table class="attempts"><caption>${passed} of ${attempted} attempted checks passed · ${expected-attempted} skipped</caption>
        <thead><tr><th scope="col">Deep check</th><th scope="col">Outcome</th></tr></thead>
        <tbody>${book.questions.map((name,i) => `<tr><th scope="row">${esc(questionLabel(name))}</th><td>${outcome(run.outcomes[i])}</td></tr>`).join('')}</tbody></table>
        <p>${esc(lesson)}</p>
        <details><summary>Measured setup and file</summary>
          <p>${esc(data.environment)}${data.commit ? ' · Installed MSVC CLI '+esc(data.commit.slice(0,7)) : ''} · ${esc(data.build)} · ${data.threads} threads · ${num(data.context)} tokens of context · ${esc(data.cache.toUpperCase())} cache. The loader confirmed ${run.reportedLayers} of ${run.requestedLayers} requested GPU layers.</p>
          <p>The writing sample used ${run.promptTokens} prompt tokens and ${data.output} output tokens. The timestamp comes from the machine reading after writing. Background load is unknown.</p>
          <p>${link(book.catalogFile,'Catalog file size')} matched by SHA-256</p><pre>${esc(run.modelSha256)}</pre>
          <p>Check the table from the repository root. The export omits replies, so this cannot regrade them.</p><pre>node --test ${test}</pre>
        </details>`
    },
    refs: '<a href="#test/17">Stopping rule</a> · <a href="#concepts/quant">Weight formats</a> · ' +
      link(data.file,'Public measurements')+' · '+link(findings,'Findings')+' · '+link(test,'Validation code'),
  }
}

function focusedJobs({file, day, hardware, runtime, jobs, models, trials, revision}) {
  const labels = ['JSON extraction', 'Tool requests', 'Arithmetic', 'Record lookup']
  const seconds = ms => num(ms/1000,3)+' s'
  return {
    id: 'jobs', label: 'Job trials', title: 'What does one right answer prove?',
    intro: 'Start with Qwen3.5 4B. Why did its list of open orders fail when the values were right? Try Tool requests on the same file.',
    source: `Measured · ${date(day)} UTC · ${hardware.gpu} · ${hardware.environment}`,
    controls: select('file','Model file',models.map(m => m.title+' '+m.quant),models.findIndex(m => m.id === 'q35-4')) +
      select('job','Job',labels),
    render({file,job}) {
      const model = models[file]
      const key = Object.keys(jobs)[job]
      const runs = trials.filter(r => r.model === model.id && r.job === key)
      const row = (name, cell) => `<tr><th scope="row">${esc(name)}</th>${runs.map(r => `<td>${cell(r)}</td>`).join('')}</tr>`
      const checks = jobs[key].map((name,i) => {
        const notes = runs.map(run => run.checks[i].detail)
        const reason = new Set(notes).size === 1 ? esc(notes[0]) :
          notes.map((note,j) => `Run ${runs[j].round} · ${esc(note)}`).join('<br>')
        return row(questionLabel(name), run => run.checks[i].passed ? 'Passed' : '<strong class="fault">Failed</strong>') +
          `<tr class="reason"><td colspan="3">${reason}</td></tr>`
      }).join('')
      return `<table class="attempts"><thead><tr><th scope="col">${labels[job]}</th>
        ${runs.map(r => `<th scope="col">Run ${r.round}</th>`).join('')}</tr></thead>
        <tbody>${row('Verdict', r => `<strong>${r.grade[0].toUpperCase()+r.grade.slice(1)}</strong> <span class="unit">${r.checks.filter(c => c.passed).length}/3 passed</span>`)}
        ${checks}
        </tbody><tbody class="times">
        ${row('Writing', r => num(r.decode,2)+' tokens/s')}
        ${row('First output', r => r.firstMs+' ms')}
        ${row('Answer checks', r => seconds(r.checkMs))}
        ${row('Whole test', r => seconds(r.elapsedMs))}</tbody></table>
        <p>Writing speed and first output come from a separate ${runtime.output}-token sample. Gauge then checked three answers.${key === 'tools' ? ' No tool ran.' : ''} The whole test includes file checks and loading.</p>
        <details><summary>Grading rules and setup</summary>
          <p>One miss or a rate below 3 tokens/s means Cooked. Cooking takes three passes, at least 15 tokens/s and first output within 2 seconds. Other complete runs would earn Simmering.</p>
          <p>${esc(model.title)} ${esc(model.quant)} · ${model.gpuLayers} GPU layers · Driver ${esc(hardware.driver)} · llama.cpp ${esc(runtime.build)} · ${runtime.threads} threads · ${num(runtime.context)} tokens of context · ${esc(runtime.cache.toUpperCase())} cache.</p>
          <p>${runs.map(r => `Run ${r.round} · Reading after writing at <span class="unit">${new Date(r.at).toISOString().slice(11,19)} UTC</span> · <span class="unit">Load ${seconds(r.loadMs)}</span>`).join('<br>')}</p>
          <p>Run 2 reversed the order of the file and job pairs. Other work continued on the PC, so treat the times as a guide. The grader saved explanations and omitted the replies.</p>
          <p>Gauge ${esc(revision.slice(0,7))} · File SHA-256</p><pre>${model.sha256.join('\n')}</pre>
        </details>`
    },
    takeaway: 'Only the first question comes from Deep chat. Even a perfect run covers just these three checks. It cannot clear a chat failure or count toward another job.',
    refs: '<a href="#concepts/trials">Deep trials</a> · <a href="#test/15">Question sets</a> · <a href="#test/18">Grading code</a> · ' +
      link(file,'Public measurements') + ' · ' + link('docs/research/tasks.md','Findings')
  }
}

function repairs(data) {
  const clients = {opencode: 'OpenCode', aider: 'Aider'}
  const names = {intervals:'Merge intervals', lru:'Expire cache entries', pages:'Sync pages',
    pool:'Cancel queued work', csv:'Parse streamed CSV'}
  const { policy, runtime, hardware, models, tasks, windows } = data
  const settings = windows
    ? `A browser was open. The ${runtime.workingSetMiB/1024} GiB server working set limit could cause disk rereads.`
    : 'No server working set cap. WSL2 could not see Windows foreground apps. A browser check overlapped some Q5 attempts.'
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
      median:(times[times.length/2-1]+times[times.length/2])/2, total:times.reduce((a,b) => a+b),
      lost:misses.reduce((ms,t) => ms+t.ms,0) }
  })
  const best = records.toSorted((a,b) => b.both-a.both || b.solved-a.solved || a.total-b.total)[0]
  const cases = records.flatMap(row => row.problems)
  const visible = cases.flatMap(p => p.tries.filter(t => t.visible === p.task.public))
  const missed = cases.flatMap(p => p.tries.filter(t =>
    t.visible === p.task.public && t.hidden < p.task.heldOut)).length

  const stops = {tokenLimit:'Token limit', budget:'Budget spent', truncated:'Cut off', syntaxError:'Syntax error'}
  function outcome(t, task) {
    const label = stops[t.state] || (t.state === 'unchanged' ? 'No edit' : t.solved ? 'Solved' : 'Missed')
    const score = stops[t.state] ? 'Ungraded' :
      `${t.visible}/${task.public}<span class="sr-only"> visible</span> · ${t.hidden}/${task.heldOut}<span class="sr-only"> held out</span>`
    return `<td><div><strong>${label}</strong><span>${score}</span><span>${seconds(t.ms)}</span></div></td>`
  }
  function comparison({model,client}) {
    if (model === 'q4-35') return 'Both clients passed every visible paging check. Aider finished sooner but missed one hidden case each round.'
    if (model === 'gemma4-e4') return client === 'aider'
      ? 'Aider fixed the cache twice. On paging it retried when the flag was “yes”. The task required the Boolean true.'
      : 'Both cache edits failed to parse. Switch to Aider to see the same file solve this repair twice.'
    if (model === 'q25-coder') return 'OpenCode left every starter unchanged. Aider changed the files, but every edit missed a hidden check.'
    if (model === 'q35-4') return 'Switch clients on intervals. OpenCode passed the visible checks but still missed a hidden case.'
    if (windows) return 'OpenCode fixed intervals twice. It reached the token limit on queue cancellation and CSV in both rounds.'
    return client === 'opencode'
      ? 'Frozen, unsorted input separated the 9B files on intervals. Q4_K_M passed twice. Q5_K_M missed twice. One case cannot rank formats in general.'
      : 'Neither 9B file solved a repair with Aider. Try both with OpenCode on intervals.'
  }
  return {
    label: windows ? 'Windows + WSL2' : 'Linux under WSL2',
    source: 'Measured · '+date(data.dateUtc)+' UTC · '+hardware.gpu+' · '+records.length+' pairs',
    controls: select('file','Model file',models.map(m=>m.title+' '+m.quant),models.findIndex(m=>m.id===best.model)) +
      select('tool','Harness',Object.values(clients),Object.keys(clients).indexOf(best.client)),
    render({file,tool}) {
      const model = models[file], client = Object.keys(clients)[tool]
      const r = records.find(pair => pair.model === model.id && pair.client === client)
      const unattended = r.solved < r.count ? 'Cooked' : r.median <= 60_000 ? 'Cooking' : 'Simmering'
      return metric(r.both+' / '+tasks.length+' fixed twice', r.solved+' / '+r.count+' attempts solved · '+seconds(r.median)+' median') +
        `<p><strong>${r === best ? 'First for assisted repairs. ' : ''}${unattended} for unattended work.</strong> Misses took <span class="unit">${seconds(r.lost)}</span> of <span class="unit">${seconds(r.total)}</span>.</p>
        <p>${esc(comparison(r))}</p>
        <table class="attempts"><caption>Checks passed · Visible · Hidden</caption>
        <thead><tr><th scope="col">Repair</th><th scope="col">Round 1</th><th scope="col">Round 2</th></tr></thead>
        <tbody>${r.problems.map(({task,tries}) => `<tr data-task="${task.id}"><th scope="row">${names[task.id]}</th>${tries.map(t=>outcome(t,task)).join('')}</tr>`).join('')}</tbody></table>
        <p>In this study, ${missed} of ${visible.length} attempts that passed all visible checks failed a hidden case. A solve requires an edit and every check passing. Ungraded attempts count as losses.</p>
        <details><summary>Measured setup · ${esc(model.quant)} · ${clients[client]} ${esc(data.clients[client])}</summary>
          <p>${esc(model.title)} ${esc(model.quant)} · ${model.gpuLayers} GPU layers.${model.cpuExpertLayers ? ' The recipe requested CPU placement for experts in '+model.cpuExpertLayers+' layers. The loader did not confirm individual experts.' : ''} ${client === 'opencode' ? 'OpenCode used Build mode with file tools.' : 'Aider rewrote whole files.'}</p>
          <p>${esc(hardware.environment)} · Driver ${esc(hardware.driver)} · llama.cpp ${esc(runtime.build)} · CUDA ${esc(runtime.cuda)} · ${runtime.threads} threads · ${num(runtime.context)} tokens of context · ${esc(runtime.cache.toUpperCase())} cache. ${settings}</p>
          <p>Each attempt allowed up to ${policy.maxCalls} calls, ${num(policy.maxGeneratedTokens)} output tokens and ${policy.maxSeconds} seconds. Temperature ${policy.temperature}, seed ${policy.seed}. Client time includes retries and losses. Verification, loading and grading are separate.</p>
          <p>File SHA-256 in load order</p><pre>${model.sha256.join('\n')}</pre>
          <p>Gauge ${esc(data.revision.slice(0,7))} · ${link(data.recipe,'Recipe')} · ${link('docs/research/coding-protocol.md','Protocol')} · ${link('coding/tasks/README.md','Tasks')} · ${link('coding/README.md','Run a comparison')} · ${link('coding/INSTALL.md','Client setup')} · ${link('docs/research/coding-use.md','CLI drafts')}</p>
        </details>`
    },
    refs: '<a href="#coding/0">Trace the Windows study</a> · <a href="#edit/0">Trace an edit</a> · ' +
      link(data.file,'Public measurements') + ' · ' + link(windows ? 'docs/research/paired-results.md' : 'docs/research/linux-repairs.md','Findings')
  }
}

function evidenceLessons() {
  return [{
    id: 'trials', label: 'Deep trials', title: 'Which answers failed in a real test?',
    intro: 'The walkthrough uses a synthetic result. Try both Qwen3.5 9B formats in one measured study. Did the larger file fix a miss?',
    studies: book.chat.map(chatTrials),
    takeaway: 'Deep requires six passes. Every run in this study stopped after at least two misses, before “Find two records”. Retrieval remains untested here. With background load unknown, the timings cannot tell us which operating system was faster.'
  }, focusedJobs(book.jobs), retests(book.questions), {
    id: 'repairs', label: 'Harnesses', title: 'Which pair would you try first?',
    intro: 'A harness controls the prompt and tools. OpenCode can edit in steps. Aider asks for whole files. Switch clients on one file, then compare both 9B formats with OpenCode on Linux.',
    studies: book.paired.map(repairs),
    takeaway: 'Assisted work favors repairs solved twice, then total solves. Unattended work requires a perfect record. Keep the studies separate. The files, runtime and memory limits changed.'
  }]
}
