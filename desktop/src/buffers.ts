import { esc, number, time } from './format.js'
import type { BufferReading, ContextMemory, Home, Trace } from './types.js'

const mib = 2 ** 20
const precision = new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
const show = (value?: number) => value == null ? 'Unknown' : value > 0 && value < .005 ? '<0.01' : precision.format(value)

function table(title: string, rows: string, shared = false, separate = true) {
  return `<table class="buffers">
    <caption>${title}</caption>
    <thead><tr><th scope="col">MiB</th><th scope="col">${shared?'Shared':'System'}</th>${separate?'<th scope="col">GPU</th>':''}</tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

export function estimateTable(h: Home) {
  const memory = h.projection.points[0]?.contextMemory
  if (!memory) return ''
  const shared = h.machine.unified
  const separate = !shared && h.projection.points.length > 1
  const row = (name: string, host: keyof ContextMemory, device: keyof ContextMemory) =>
    `<tr><th scope="row">${name}</th><td data-bytes="${host}"></td>${separate?`<td data-bytes="${device}"></td>`:''}</tr>`
  const rows = row('KV cache','hostKv','deviceKv') +
    (memory.hostState ? row('Recurrent state','hostState','deviceState') : '')
  const review = h.setup.cacheProfileDate
  const basis = review ? `Cache layout checked ${time(review,true)}.` : 'Assumes each model layer stores the same share.'
  return table(`Estimated conversation memory · ${number(h.setup.context)} tokens`,rows,shared,separate) +
    `<p>${separate?'The first step toward the GPU moves only the output. Conversation memory moves with the layers that store it. ':''}Conversation memory (the KV cache) holds the text so far.${memory.hostState?' Other layers update a fixed-size summary called recurrent state.':''} ${basis}</p>`
}

// Only the cells change during a drag. Keep the table and its reading order.
export function showSplit(host: HTMLElement, memory: ContextMemory) {
  for (const cell of host.querySelectorAll<HTMLTableCellElement>('.buffers td[data-bytes]')) {
    const value = show(memory[cell.dataset.bytes as keyof ContextMemory] / mib)
    if (cell.textContent !== value) cell.textContent = value
  }
}

export function measuredTable(t: Trace) {
  if (t.unified || !t.placement?.gpuLayers) return ''
  const row = (name: string, r?: BufferReading) => r ?
    `<tr><th scope="row">${name}</th><td>${esc(show(r.hostMib))}</td><td>${esc(show(r.deviceMib))}</td></tr>` : ''
  const rows = row('Model',t.modelBuffers) + row('KV cache',t.kvBuffers) + row('Recurrent state',t.recurrentBuffers)
  if (!rows) return ''
  return table('Buffers reported by the loader', rows) +
    '<p>These are allocations at startup. An unknown value means the loader didn’t report a size for that side.</p>'
}
