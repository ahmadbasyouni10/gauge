import { instruments } from './monitor.mjs'
import { trialForm } from './batch.mjs'

export function examples(root, { icon, snapshot }) {
  const cards = [
    [
      'coding',
      'git-compare-arrows',
      'Coding clients',
      'Compare edits, test outcomes and time for two clients and two models on the same five tasks.',
    ],
    [
      'coding/review',
      'layers',
      'Second pass',
      'See what changed when another agent reviewed the first draft with the remaining budget.',
    ],
    [
      'coding/transfer',
      'brain-circuit',
      'Repository repair',
      'Inspect the fix for a cache validation bug, including the case that caught a nearly correct answer.',
    ],
    [
      'lab',
      'activity',
      'Cache reuse',
      'Replay measured pairs with a shared prompt prefix and see how much reading time changed.',
    ],
    [
      'guide/read',
      'book-open',
      'Reading a benchmark',
      'Follow one measurement from a timing sample to tokens per second.',
    ],
    [
      'guide/patch',
      'git-compare-arrows',
      'Contributing upstream',
      'Walk through a proposed regression test for llama-bench and the original code.',
    ],
  ]
  root.innerHTML = `<div class="heading"><h1>Examples</h1><p>Recorded on one RTX 3060 system. These studies are separate from your results.</p></div>
  <div class="case-links">${cards.map(([slug, img, name, desc]) => `<a href="#${slug}">${icon(img)}<h2>${name} ${icon('arrow-up-right')}</h2><p>${desc}</p></a>`).join('')}</div>
  <div class="between wrap footlinks"><a class="btn" href="#guide">Open guide ${icon('book-open')}</a>${snapshot ? '' : `<a class="btn" href="#research">Search public sources ${icon('globe')}</a>`}</div>`
}

export function progressLabel(p) {
  const phase = p?.phase
  const names = {
    loading: 'Loading weights',
    warmup: 'Warmup',
    depth: 'Preparing context',
    prefill: 'Reading the prompt',
    decode: 'Generating tokens',
  }
  const message = Object.hasOwn(names, phase) ? names[phase] : 'Checking the runtime'
  return [
    message,
    p?.total ? 'test ' + p.step + ' of ' + p.total : '',
    p?.repeats ? 'trial ' + p.repeat + ' of ' + p.repeats : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function benchmarks(root, ctx) {
  const { state, snapshot, icon, esc, launch, newRun } = ctx
  let previous = ''
  function draw(machine) {
    if (!machine && !snapshot) {
      const scope = root.querySelector('#scope')
      if (scope) instruments(scope, null)
      else root.innerHTML = '<h1>Benchmarks</h1><p>Waiting for the local server…</p>'
      return
    }
    const running = machine?.task?.state === 'running'
    const support = !snapshot && machine?.capabilities?.benchmark
    const available = machine?.models || []
    const queue = !snapshot && machine?.capabilities?.series && !running
    const key = JSON.stringify([
      running,
      support,
      available,
      queue ? '' : machine?.chat,
      queue,
      machine?.task?.state,
    ])
    if (previous !== key) {
      previous = key
      root.innerHTML = `<div class="workbench"><div class="between wrap workhead"><h1>Benchmarks</h1>
      <a class="btn" href="#history">${icon('history')}Results</a></div>
      ${snapshot ? '' : '<section class="decks" id="scope"></section>'}
      <div id="batch" ${queue ? '' : 'hidden'}></div>
      <div class="bench-layout" ${queue ? 'hidden' : ''}>
      <section class="panel"><div class="between"><h2>${running ? 'Test in progress' : 'Inference speed'}</h2>${running ? '<span class="now"><i></i>Running</span>' : ''}</div>
      ${
        running
          ? `<p id="activeFile"></p><div id="runsteps" class="runsteps">${['Prepare', 'Prefill', 'Decode'].map((label) => `<span>${label}</span>`).join('')}</div>
        <b id="phases"></b><div class="activitybar"></div>
        <p id="elapsed"></p><p>GPU readings include all applications. The runner reports model loading and measurement stages. Individual layer timings are unavailable.</p><button data-do="cancel">${icon('square')}Cancel benchmark</button>`
          : `<p>Time how quickly a model reads 512 tokens and writes 128. A quick run starts with empty context. A full run also tests 4K, 8K and 16K prior tokens.</p>
      ${
        snapshot
          ? `<p>Run <code>node server/app.mjs</code> on the target computer to use live controls. This offline viewer can import a saved result.</p>${launch}`
          : machine?.preview
            ? '<p>Preview mode disables benchmark controls. Run the standard app to start tests, or import a saved result below.</p>'
            : !support
              ? `<p>The integrated runner requires Windows, PowerShell and a local llama-bench runtime. Use the Rust CLI with your own build, then import the result.</p>`
              : !available.length
                ? `<p>Place a GGUF file in the LocalAI folder beside the project to enable the runner.</p><a href="#models" class="btn">Explore models</a>`
                : `<label>Local model<select id="targetModel">${available.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label><button class="primary" id="configure">${icon('sliders-horizontal')}Configure test</button>`
      }
      <button data-do="import">${icon('upload')}Import result</button>`
      }
      </section>
      <section class="panel"><h2>How to compare</h2>
      <ol><li>Keep the same apps open for each model. Record the desktop profile.</li><li>Compare generation speed at the same context depth. Inspect individual samples in Results.</li><li>Check quality separately using tasks that matter to you. Speed alone cannot establish correctness.</li></ol>
      <a class="link" href="#guide/evaluate">How to evaluate coding quality ${icon('arrow-right')}</a>
      </section></div></div>`
      const button = root.querySelector('#configure')
      if (button) button.onclick = () => newRun(root.querySelector('#targetModel').value)
      if (queue) trialForm(root.querySelector('#batch'), machine, ctx)
    }
    const progress = machine?.progress
    if (running && progress) {
      const bar = root.querySelector('.activitybar')
      if (progress.step && progress.total) {
        const fraction =
          (progress.step - 1 + (progress.repeat ? (progress.repeat - 1) / progress.repeats : 0)) /
          progress.total
        bar.classList.add('observed')
        bar.style.setProperty('--tested', fraction * 100 + '%')
        bar.title = 'Completed trials out of the scheduled tests. Trial duration varies.'
      }
      const part = progress.count ? 'Trial ' + progress.index + ' of ' + progress.count + ' · ' : ''
      root.querySelector('#phases').textContent =
        part + (progress.phase === 'loading' ? progress.message : progressLabel(progress))
      root.querySelector('#activeFile').textContent = progress.model ?? ''
      const current = progress.phase === 'decode' ? 2 : progress.phase === 'prefill' ? 1 : 0
      root
        .querySelectorAll('#runsteps span')
        .forEach((v, i) => v.classList.toggle('active', i === current))
    }
    const t = root.querySelector('#elapsed')
    if (t)
      t.textContent =
        Math.max(0, Math.round((Date.now() - machine.task.start) / 1000)) + ' seconds elapsed'
    const scope = root.querySelector('#scope')
    if (scope) instruments(scope, machine)
  }
  draw(state)
  return draw
}
