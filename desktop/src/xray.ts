import { esc, number, time } from './format.js'
import { icon } from './icons.js'
import type { Home } from './types.js'

const stages = {
  embedding: ['Embedding', 'The model looks up all prompt tokens together. The next pass adds one token and reuses the saved state.'],
  attention: ['Attention', 'The model compares a token to its context and mixes in information from relevant positions.'],
  normalization: ['Normalization', 'The model adjusts the scale of the numbers to keep later calculations in a useful range.'],
  feedForward: ['Feed-forward network', 'A small network transforms each token’s features independently, using weights learned in training.'],
  recurrent: ['Recurrent state', 'This part of the model carries a compact state forward and updates it as new tokens arrive.'],
  experts: ['Experts', 'A router chooses which specialized networks to use for each token. The model combines their answers.'],
  residual: ['Residual connection', 'The layer adds its changes to the values it received, keeping a path for the original information.'],
  output: ['Output', 'The model prepares its final representation or scores for the next token.'],
  layout: ['Data layout', 'The runtime is arranging data for another operation. Some steps reuse memory that already exists.'],
  other: ['Unlabeled stage', 'The runtime reported the operation without identifying its role in the model.'],
} as const

type Pass = 'prefill' | 'decode'
type Shape = [number, number, number, number]
interface Operation {
  op: string
  stage: keyof typeof stages
  shape: Shape
  layer: number | null
  device: string | null
}
interface Graph { nodes: Operation[], omitted: number }
export interface GraphTrace { promptTokens: number, prefill: Graph, decode: Graph }

const descriptions = new Map(Object.entries({
  GET_ROWS: 'Looks up the requested rows of a table.',
  SET_ROWS: 'Writes selected rows. The output shape covers the destination, even if only a few rows changed.',
  DUP: 'Copies the input into another tensor.',
  CPY: 'Copies values into the destination layout.',
  VIEW: 'Reads part of an existing tensor through a different view. The two can share memory.',
  RESHAPE: 'Changes how values are grouped into dimensions.',
  PERMUTE: 'Changes the order of the dimensions.',
  TRANSPOSE: 'Exchanges the first two dimensions.',
  CONT: 'Packs values together in a contiguous block of memory.',
  MUL: 'Multiplies corresponding values.',
  MUL_MAT: 'Multiplies matrices. Each result combines a row of weights or features with an input vector.',
  MUL_MAT_ID: 'Uses indices to choose which matrices to multiply.',
  ADD: 'Adds corresponding values from two inputs.',
  ADD_ID: 'Uses indices to choose the rows to add.',
  SCALE: 'Adjusts values using a shared scale.',
  RMS_NORM: 'Divides by a scale based on the root mean square of the values.',
  ROPE: 'Rotates pairs of numbers to encode the token’s position.',
  FLASH_ATTN_EXT: 'Combines attention scoring and the weighted sum of values in one graph operation.',
  SOFT_MAX: 'Turns scores into nonnegative weights that sum to one along a row.',
  SWIGLU: 'Uses a smooth gate to control how much of each feature passes through.',
  SILU: 'Multiplies each value by a smooth gate computed from that value.',
  SSM_CONV: 'Combines information from a short window of nearby positions.',
  SSM_SCAN: 'Updates a running state across a sequence of inputs.',
  GATED_DELTA_NET: 'Gates the retained state and adds a correction from the current input.',
  TOP_K: 'Finds the indices of the largest entries in each row.',
  CONCAT: 'Joins tensors along one dimension.',
  FILL: 'Sets the entries of the tensor to the same value.',
  SIGMOID: 'Maps values to a smooth scale between zero and one, often used to control a gate.',
  SOFTPLUS: 'Maps inputs to positive numbers with a smooth bend near zero.',
}))

function explain(node: Operation) {
  if (node.shape.includes(0)) return 'One dimension is zero, so this output has no elements. The runtime still recorded the operation.'
  if (node.stage === 'embedding' && node.op === 'GET_ROWS') {
    return `Each token ID selects a row of ${number(node.shape[0])} values from the embedding table.`
  }
  if (node.stage === 'output' && node.op === 'MUL_MAT') {
    return 'The last matrix multiplication produces scores. The sampler can then choose a token.'
  }
  return descriptions.get(node.op) ?? 'This recording captures the output shape and any buffer label the runtime supplied.'
}

const elements = (shape: Shape) => shape.reduce((n, d) => n * BigInt(d), 1n)
const title = (pass: Pass) => pass === 'prefill' ? 'Prefill' : 'Decode'
const layer = (n: Operation) => n.layer === null ? 'No layer label' : `Layer ${n.layer}`

// Each plate is a row. Group wide columns and fold the two slow axes
// into depth. The four numbers below the illustration always remain exact.
function tensor([width, rows, planes, batches]: Shape) {
  if (!width || !rows || !planes || !batches) return '<span>Empty dimension</span>'
  const columns = Math.min(24,width)
  const lines = Math.min(8,rows)
  const depth = Math.min(6,planes*batches)
  const w = Math.min(216, 24+Math.log2(width)*16)
  const rise = 16 + 6*depth
  const run = 1.5*rise
  const x = (320-w-run)/2
  const y = (196+rise-16*lines)/2
  let grid = ''
  for (let col=1; col < columns; col++) grid += `M${(w*col/columns).toFixed(1)} 8V0l${run} -${rise}`
  for (let i=1; i < depth; i++) grid += `M${run*i/depth} -${rise*i/depth}h${w}v8`
  const plate = `<path class="xr-side" d="M${w} 0l${run} -${rise}v8l-${run} ${rise}Z"/>
    <path class="xr-top" d="M0 0l${run} -${rise}h${w}l-${run} ${rise}Z"/>
    <rect class="xr-face" width="${w}" height="8"/>
    <path class="xr-grid" d="${grid}"/>`
  const stack = Array.from({length:lines},(_,i) =>
    `<g transform="translate(${x} ${y+16*(lines-i-1)})">${plate}</g>`).join('')
  return `<svg viewBox="0 0 320 188" aria-hidden="true" focusable="false">${stack}</svg>`
}

function selector(graph: Graph, mode: 'stage' | 'layer') {
  const label = mode === 'stage' ? 'Stage' : 'Layer'
  const locations = new Map<string,number>()
  graph.nodes.forEach((node, index) => {
    if (mode === 'layer' && node.layer === null) return
    const name = mode === 'stage' ? stages[node.stage][0] : layer(node)
    if (!locations.has(name)) locations.set(name,index)
  })
  if (locations.size < 2) return ''
  return `<label class="xr-jump">${label} ${icon('down')}
    <select data-jump="${mode}" aria-label="Jump to first operation by ${mode}">
      <option disabled selected value="">Jump to ${mode}</option>
      ${[...locations].map(([name,i]) => `<option value="${i}">${name}</option>`).join('')}
    </select></label>`
}

function operationMap(graph: Graph) {
  const heights = graph.nodes.map(n => Math.log2(1 + Number(elements(n.shape))))
  const scale = Math.max(1, ...heights)
  const path = heights.map((height,i) => `M${i+.5} 64V${(64-64*height/scale).toFixed(1)}`).join('')
  return `<svg viewBox="0 0 ${heights.length} 64" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path}" stroke="currentColor" fill="none"/>
  </svg>`
}

export function xrayView(h: Home, data: GraphTrace): string {
  const {model, runtimeId} = h.setup
  const now = Date.now()
  return `<section class="xray">
    <div class="toolbar">
      <div><button class="link" data-action="home">${icon('back')}Home</button>
        <h1>X-ray <span>${esc(model.title)} · ${esc(model.quant)}</span></h1></div>
      <div class="segments" role="group" aria-label="Pass to inspect">
        <button data-pass="prefill" aria-pressed="true">Read prompt</button>
        <button data-pass="decode" aria-pressed="false">Next token</button>
      </div>
    </div>
    <div class="origin">Untimed run<span>Received <time datetime="${new Date(now).toISOString()}">${time(now)}</time></span></div>
    <div class="xr-inside">
      <article class="xr-stage"></article>
      <figure class="xr-shapes">
        <div class="xr-pair"></div>
        <figcaption>Output shapes · Illustration with compressed axes</figcaption>
      </figure>
    </div>
    <div class="xr-bar">
      <h3 class="xr-counter"></h3><div class="xr-jumps"></div>
      <div class="xr-actions">
        <button class="icon-only" aria-label="Previous operation" data-step="-1">${icon('back')}</button>
        <button class="primary" data-step="1">Next operation ${icon('next')}</button>
      </div>
    </div>
    <div class="xr-track">
      <div class="xr-signal"></div>
      <input type="range" min="1" step="1" value="1" aria-describedby="xr-scale" aria-label="Recorded operation">
    </div>
    <div class="xr-scale" id="xr-scale"></div>
    <p class="xr-omitted"></p>
    <p role="status" class="sr"></p>
    <details>
      <summary>How to read this run</summary>
      <p>llama.cpp (${esc(runtimeId)}) read a fixed phrase in ${number(data.promptTokens)} tokens, chose the highest scoring next token and ran that token with the saved state. Each mark follows one completed graph operation, including views of existing data. X-ray collects no timings.</p>
      <p>Each plate in the illustration represents a row. Long dimensions are compressed. The drawing shows up to eight rows, with the last two dimensions folded into depth. The four numbers give the actual dimensions in GGML order, fastest changing first. Multiply them for the number of elements. A view can share storage with another tensor.</p>
      <p>Both passes show the same operation number. Their steps can differ. The stage comes from a label or operation type. Layers start at zero. A missing label means the layer could not be identified. The buffer tells us where the result was stored. The recording cannot identify the processor that ran a kernel.</p>
    </details>
  </section>`
}

export class Xray {
  private readonly listeners = new AbortController()
  private readonly root: HTMLElement
  private readonly range: HTMLInputElement
  private pass: Pass = 'prefill'
  private index = 0

  constructor(root: HTMLElement, _home: Home, private data: GraphTrace) {
    this.root = root.querySelector<HTMLElement>('.xray')!
    this.range = this.get<HTMLInputElement>('.xr-track input')
    const options = {signal:this.listeners.signal}
    this.range.addEventListener('input', () => this.select(this.range.valueAsNumber-1), options)
    this.root.querySelectorAll<HTMLButtonElement>('[data-step]').forEach(button =>
      button.addEventListener('click', () => this.select(this.index + Number(button.dataset.step)), options))
    this.root.querySelectorAll<HTMLButtonElement>('[data-pass]').forEach(button =>
      button.addEventListener('click', () => this.switch(button.dataset.pass as Pass), options))
    this.get('.xr-jumps').addEventListener('change', e => {
      const select = e.target as HTMLSelectElement
      this.select(Number(select.value))
      select.selectedIndex = 0
    }, options)
    this.switch(this.pass)
  }

  dispose() { this.listeners.abort() }

  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.root.querySelector<T>(selector)!
  }

  private switch(pass: Pass) {
    this.pass = pass
    const graph = this.data[pass]
    this.root.querySelectorAll<HTMLButtonElement>('[data-pass]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.pass === pass)))
    this.get('.xr-jumps').innerHTML = selector(graph,'stage') + selector(graph,'layer')
    this.get('.xr-signal').innerHTML = operationMap(graph)
    this.range.max = String(graph.nodes.length)
    this.range.disabled = graph.nodes.length < 2
    const scale = 'Drag to inspect · Elements on a log scale'
    this.get('.xr-scale').innerHTML = `<span>1</span><span>${scale}</span><span>${number(graph.nodes.length)}</span>`
    this.get('.xr-omitted').textContent = (['prefill','decode'] as const)
      .filter(p => this.data[p].omitted)
      .map(p => `${title(p)} recording ended early. ${number(this.data[p].omitted)} ${this.data[p].omitted === 1 ? 'operation' : 'operations'} omitted.`).join(' ')
    this.select(Math.min(this.index, graph.nodes.length-1))
  }

  private select(index: number) {
    const {nodes} = this.data[this.pass]
    const item = nodes[index]
    if (!item) return
    this.index = index
    this.range.value = String(index+1)
    const [stage, why] = stages[item.stage]
    const current = `Operation ${number(index+1)} of ${number(nodes.length)}`
    const value = `${title(this.pass)}. ${current}. ${stage}. ${item.op}. ${layer(item)}. Output shape ${item.shape.join(' by ')}. Buffer ${item.device ?? 'unknown'}.`
    this.range.setAttribute('aria-valuetext',value)
    if (document.activeElement !== this.range) this.get('[role="status"]').textContent = value
    this.get('.xr-counter').textContent = current
    this.get('[data-step="-1"]').setAttribute('aria-disabled',String(index === 0))
    this.get('[data-step="1"]').setAttribute('aria-disabled',String(index === nodes.length-1))
    this.get('.xr-stage').innerHTML = `<p class="kicker">${title(this.pass)}${item.layer === null ? '' : ' · '+layer(item)}</p>
      <h2>${stage}</h2>
      <p class="xr-why">${why}</p>
      <div class="xr-op"><code>${esc(item.op)}</code></div>
      <p class="xr-description">${explain(item)}</p>`
    this.get('.xr-signal').style.setProperty('--cursor', `${100*(index+.5)/nodes.length}%`)
    this.get('.xr-pair').innerHTML = (['prefill','decode'] as const).map(pass => {
      const node = this.data[pass].nodes[index]
      const tokens = pass === 'prefill' ? `${number(this.data.promptTokens)} tokens` : '1 token'
      const active = pass === this.pass
      return `<div class="xr-tensor" data-active="${active}">
        <h3>${title(pass)} <span>· ${tokens}</span></h3>
        <div class="xr-art">${node ? tensor(node.shape) : ''}</div>
        ${node ? `<code>${esc(node.op)}</code><strong>${node.shape.map(number).join(' × ')}</strong>
          <span>${elements(node.shape).toLocaleString('en-US')} ${elements(node.shape) === 1n ? 'element' : 'elements'}</span><span>Output buffer · ${esc(node.device ?? 'Unknown')}</span>` : '<span>No operation recorded here</span>'}
      </div>`
    }).join('')
  }
}
