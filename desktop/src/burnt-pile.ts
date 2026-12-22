import { contains, day } from './explore-data.js'
import { esc, rate } from './format.js'
import { icon } from './icons.js'
import { repairStudy } from './repair-study.js'

export function studyLink(search: string) {
  const title = 'The Burnt Pile'
  const finding = 'Qwen3.5 9B wrote faster than Qwen4 35B and fixed nothing in 10 tries with each tool.'
  const pairs = repairStudy.rows.flatMap(row=>[row.client, row.model, row.quant])
  if (!contains([title,finding,'Coding JavaScript RTX 3060',...pairs],search)) return ''
  return `<button class="catalog-row tool-row study-link" data-index="study">
    <span class="logo" aria-hidden="true">${icon('coding')}</span><span><strong>${title}</strong><small>Project study · ${day(repairStudy.firstDate)}</small></span>
    <span>${finding}</span>${icon('next')}</button>`
}

function byClient(client: 'OpenCode' | 'Aider') {
  const rows = repairStudy.rows.filter(row => row.client === client)
  return `<tbody>
    <tr class="compact-tool"><th scope="rowgroup" colspan="3">${client}</th></tr>
    ${rows.map((row,i) => `<tr>
    ${i===0 ? `<th scope="rowgroup" class="tool-name" rowspan="${rows.length}">${client}</th>` : ''}
    <th scope="row">${esc(row.model)} <span>${esc(row.quant)}</span></th>
    <td>${rate(1000 * row.tokens / row.writingMs)}<span class="reading-unit"> tokens/s</span></td>
    <td><span class="tries" aria-hidden="true">${Array.from({length:row.attempts},(_,i) => `<i ${i < row.solved ? 'data-on' : ''}></i>`).join('')}</span>${row.solved} of ${row.attempts}</td>
  </tr>`).join('')}</tbody>`
}

function rerun() {
  const tools = ['OpenCode','Aider'].map(client => {
    const counts = repairStudy.rows.filter(r=>r.client===client)
      .map(r=>`${r.model} solved ${r.followupSolved} of ${r.followupAttempts}`)
    return `<dt>${client}</dt><dd>${counts.map(n=>`<span>${n}</span>`).join(' ')}</dd>`
  })
  return `<h3>Attempts solved on ${day(repairStudy.secondDate)}</h3>
    <dl>${tools.join('')}</dl>
    <p>The second study added a third model,
    set placement per model and limited the server’s working memory. We can’t tell which change mattered.</p>`
}

export function burntPile() {
  return `<article class="study" aria-labelledby="study-title">
    <h2 id="study-title" tabindex="-1">The Burnt Pile</h2>
    <p class="study-source">Project measurement · RTX 3060 12 GiB · <time>${day(repairStudy.firstDate)} UTC</time></p>
    <p class="study-result">Qwen3.5 9B wrote faster than Qwen4 35B.
      The 9B solved <span>0 of 10</span> attempts with each tool.</p>
    <p>Each tool tried five JavaScript repairs twice per model.
      A fix had to pass every check, including the ones the tool couldn’t see.</p>
    <table>
      <caption class="sr">First study, attempts solved and model writing speed</caption>
      <thead><tr>
        <th scope="col" class="tool-name">Tool</th><th scope="col">Model</th>
        <th scope="col">Writing<span class="column-unit"> (tokens/s)</span></th>
        <th scope="col">Attempts <span class="outcome-label">solved</span></th>
      </tr></thead>
      ${byClient('OpenCode')}${byClient('Aider')}
    </table>
    <p class="study-note">Writing speed counts tokens per second while the model replies. It leaves out time spent reading files and running tools.</p>
    <section>
      <h3>Example: merging meetings</h3>
      <p>The task was to merge overlapping meetings without changing the original list.
        With OpenCode, both models passed all three examples they could see.</p>
      <details>
        <summary>See the test Qwen3.5 9B failed</summary>
        <p>The hidden check gave both models a read-only list, out of order.</p>
        <dl>
          <dt>Meetings</dt><dd><code>[[11, 13], [3, 5], [4, 7]]</code></dd>
          <dt>Expected</dt><dd><code>[[3, 7], [11, 13]]</code></dd>
        </dl>
        <p><strong>9B</strong> kept <code>ranges.sort(…)</code> and tried to rearrange the original list.
          It missed this check both times. The other four hidden checks passed.</p>
        <p><strong>35B</strong> used <code>[...ranges].sort(…)</code> to sort a copy. It passed all five hidden checks both times.</p>
      </details>
      <p>On ${day(repairStudy.secondDate)}, with different settings, the same 9B with OpenCode fixed this calendar twice.
        Give a model one of your own repairs and keep a tricky example for the final check.</p>
    </section>
    <details>
      <summary>Test settings and the second study</summary>
      <p>On Windows 11, llama.cpp b13171 used CUDA 12.4, a 16,384-token context and Q8_0 cache.
        The 35B requested CPU experts in 29 layers. OpenCode 1.19.6 and Aider 0.86.2 ran in Ubuntu on WSL2.</p>
      <p>Each attempt allowed eight calls, 2,048 generated tokens and 180 seconds.
        Each rate divides all generated tokens by total writing time for that pairing.</p>
      ${rerun()}
    </details>
  </article>`
}
