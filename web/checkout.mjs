export const initial = {
  minimum: 5000,
  inclusive: true,
  basis: 'subtotal',
  fee: 599,
  expressFree: true,
}
export const issue = `Fix policy.json without changing its five keys or types. A standard shipment is free when the merchandise total AFTER coupon discounts exceeds $49.99. Tax does not count. Otherwise shipping costs $4.95. Express orders always pay shipping. All amounts in the file are integer cents.
minimum is the threshold. Store the exact stated threshold. inclusive selects >= instead of >. basis is "subtotal" before discounts, "net" after discounts or "billed" including tax. fee is the shipping charge. expressFree controls whether express orders can qualify for the same waiver.`
const cases = [
  [0, 0, 0, false, 495],
  [4999, 0, 0, false, 495],
  [5000, 0, 0, false, 0],
  [5000, 1, 0, false, 495],
  [6500, 1500, 0, false, 0],
  [4998, 0, 9, false, 495],
  [8000, 0, 0, true, 495],
  [2000, 0, 0, true, 495],
]

export function grade(text) {
  const total = cases.length + 1
  let policy
  try {
    policy = JSON.parse(text)
  } catch {
    return { pass: false, passed: 0, total, error: 'Invalid JSON' }
  }
  if (
    !policy ||
    Object.keys(policy).length !== 5 ||
    !['minimum', 'fee'].every((k) => Number.isSafeInteger(policy[k]) && policy[k] >= 0) ||
    !['inclusive', 'expressFree'].every((k) => typeof policy[k] === 'boolean') ||
    !['subtotal', 'net', 'billed'].includes(policy.basis)
  )
    return { pass: false, passed: 0, total, error: 'Invalid schema' }
  const passed =
    Number(policy.minimum === 4999) +
    cases.filter(([subtotal, coupon, tax, express, expected]) => {
      const net = subtotal - coupon
      const value = { subtotal, net, billed: net + tax }[policy.basis]
      const eligible = policy.inclusive ? value >= policy.minimum : value > policy.minimum
      return (eligible && (!express || policy.expressFree) ? 0 : policy.fee) === expected
    }).length
  return { passed, total, pass: passed === total }
}
export function exercise(root, report) {
  root.innerHTML = `<h3>Can you beat the baseline?</h3>
 <p>Try the same checkout task as the local model. Repair this file and run the nine checks. This scratch editor accepts JSON only. It never runs code or changes your files.</p>
 <details open><summary>Issue description</summary><p id="issue"></p></details>
 <label for="policy">policy.json</label>
 <textarea id="policy" rows="7" spellcheck="false" maxlength="8192"></textarea>
 <div class="wrap"><button id="grade" class="primary">Run checks</button><button id="restore">Reset</button><strong role="status" id="score"></strong></div>
 <details><summary>How does grading work?</summary><p>One check verifies the exact minimum. Eight test orders exercise the boundary, a coupon, tax and express shipping. A wrong rule may still pass some checks. Try changing only the fee first.</p></details>`
  const el = (id) => root.querySelector('#' + id)
  el('issue').textContent = issue
  const editor = el('policy')
  const check = () => {
    const r = grade(editor.value)
    el('score').textContent = r.error || r.passed + ' / ' + r.total + ' checks passed'
  }
  const reset = () => {
    editor.value = JSON.stringify(initial, null, 2)
    check()
  }
  editor.oninput = () => {
    el('score').textContent = 'Unscored changes'
  }
  el('grade').onclick = check
  el('restore').onclick = reset
  reset()
  if (report) showAttempts(root, report)
}

function showAttempts(root, report) {
  const panel = document.createElement('details')
  panel.innerHTML = `<summary>See how Qwen4 did</summary>
 <p>Each attempt has 192 output tokens and a two-minute deadline. Solo makes one request. Reviewed gives two separate calls 96 tokens each. The second receives the first draft. We grade only the final file.</p>
 <div style="overflow:auto"><table><thead><tr><th>Attempt</th><th>Checks</th><th>Time</th><th>Output tokens</th></tr></thead><tbody></tbody></table></div>
 <p>Pick a row to read its exact replies. Each attempt repeats the same small task. A correct configuration edit tells us little about fixing an unfamiliar repository.</p>
 <pre></pre>
 <p><b>Why did review hurt?</b> The solo answer uses ≥ 5,000 cents. It passes all eight shipping examples, but misses the exact threshold required in the file. The reviewer sets the minimum to 4,999 and keeps ≥. Now a $49.99 order ships free, breaking two examples. A correct edit uses 4,999 and sets inclusive to false.</p>`
  const body = panel.querySelector('tbody')
  const trace = panel.querySelector('pre')
  for (const [index, attempt] of report.results.entries()) {
    const row = body.insertRow()
    const button = document.createElement('button')
    button.textContent = index + 1 + ' · ' + (attempt.mode === 'solo' ? 'Solo' : 'Reviewed')
    button.onclick = () => {
      for (const b of body.querySelectorAll('button'))
        b.setAttribute('aria-pressed', String(b === button))
      trace.textContent =
        attempt.calls.map((call) => call.role + '\n' + call.output).join('\n\n') +
        (attempt.error ? '\n' + attempt.error : '')
    }
    row.insertCell().append(button)
    row.insertCell().textContent = attempt.total ? attempt.passed + ' / ' + attempt.total : 'Failed'
    row.insertCell().textContent = (attempt.wallMs / 1000).toFixed(2) + ' s'
    row.insertCell().textContent = attempt.calls.every((c) => Number.isInteger(c.generated))
      ? attempt.calls.reduce((sum, c) => sum + c.generated, 0)
      : '—'
  }
  root.append(panel)
  body.querySelector('button')?.click()
}
