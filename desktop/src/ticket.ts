import { api } from './bridge.js'
import { duration, esc, number, rate } from './format.js'
import { gaugeMark, icon } from './icons.js'
import { sheet } from './panels.js'
import { question, testName } from './prediction.js'
import { grades } from './results.js'
import type { Grade, Level, Verdict } from './types.js'

export type Source = {kind:'run', id:string} | {kind:'coding', id:string, row:number}
export interface Ticket {
  day: string
  title: string
  quant: string | null
  device: string
  runtime: string
  context: number | null
  requested: number | null
  confirmed: number | null
  cpuExperts: number | null
  kind: 'chat' | 'task' | 'speed' | 'coding'
  grade: Grade
  reason: Verdict['reason'] | null
  level: Level | null
  passed: number
  attempted: number
  expected: number
  missed: string[]
  decode: number | null
  firstMs: number | null
  temperature: number | null
  client: string | null
  medianMs: number | null
  repairs?: {reliable:number, tasks:number, rounds:number}
  sample?: {benchmark:boolean, depth:number, repeats:number, output:number}
}

function finding(t: Ticket): string {
  if (t.kind === 'coding') {
    if (t.grade === 'simmering') return 'The median attempt took over a minute.'
    if (t.grade === 'cooking') return 'Every attempt passed. Median within a minute.'
    return 'One miss rules out unattended work.'
  }
  switch (t.reason) {
    case 'passed': return 'Checks passed. The reply started within 2 seconds.'
    case 'failed': return 'Missed ' + new Intl.ListFormat('en').format(t.missed.map(name => `“${question(name)}”`)) + '.'
    case 'late': return 'Checks passed. The reply took over 2 seconds to start.'
    case 'firstUnknown': return 'Checks passed. Its start wasn’t timed.'
    case 'slow': return 'Checks passed. Wrote under 15 tokens/s.'
    case 'verySlow': return 'Checks passed. Wrote under 3 tokens/s.'
    case 'placement': return t.confirmed == null ? 'GPU layer count unconfirmed.' : 'Layer placement differed from the plan.'
    case 'speedOnly': return 'Answer quality wasn’t tested.'
    default: return 'The test record is incomplete.'
  }
}

function readings(t: Ticket): [string,string][] {
  const rows: [string,string][] = []
  if ((t.kind === 'chat' || t.kind === 'task') && t.reason !== 'incomplete') {
    rows.push(['Checks passed', `${t.passed} of ${t.attempted}`])
    if (t.expected > t.attempted) rows.push(['Skipped', number(t.expected - t.attempted)])
  }
  if (t.kind === 'coding') {
    const median = t.medianMs
    rows.push(['Attempts solved',`${t.passed} of ${t.attempted}`])
    rows.push(['Median per attempt', median && median > 60000 && median < 60050 ? 'over 60 s' : duration(median)])
  } else {
    const measured = t.decode == null ? 'Not recorded' : rate(t.decode) + ' tokens/s'
    if (t.sample?.benchmark) {
      rows.push(['Prior tokens',number(t.sample.depth)],
        ['Mean writing speed', measured],['Repetitions',number(t.sample.repeats)])
    } else rows.push(['Writing',measured],['Reply starts after',duration(t.firstMs)])
  }
  rows.push([t.sample && !t.sample.benchmark ? 'GPU after writing' : 'GPU temperature',
    t.temperature === null ? 'Not recorded' : number(t.temperature) + ' °C'])
  rows.push(['Hardware', t.device], ['Engine', t.runtime])
  const requested = t.requested
  if (t.confirmed != null && (t.confirmed !== 0 || requested !== 0)) {
    rows.push(['GPU layers reported',number(t.confirmed)])
  }
  if (requested != null && requested !== t.confirmed && (requested || t.confirmed)) {
    rows.push(['GPU layers requested',t.sample?.benchmark && requested === 99 ? 'All (legacy)' : number(requested)])
  }
  if (t.cpuExperts) rows.push(['CPU expert layers requested',number(t.cpuExperts)])
  if (t.context) rows.push(['Context limit', number(t.context) + ' tokens'])
  return rows
}

const width = 360, scale = 3, edge = 8, inset = edge + 20
const right = width - inset, column = right - inset

function draw(t: Ticket) {
  const palette = getComputedStyle(document.documentElement)
  const color = (name:string) => palette.getPropertyValue('--' + name).trim()
  const ink = color('print-ink'), soft = color('print-soft')
  const backing = document.createElement('canvas')
  backing.width = width * scale
  backing.height = 800 * scale
  const ctx = backing.getContext('2d',{alpha:false})!
  ctx.scale(scale,scale)
  ctx.fillStyle = color('graphite')
  ctx.fillRect(0,0,width,800)
  ctx.fillStyle = color('paper')
  ctx.fillRect(edge,edge,width-edge*2,800)
  const spoken: string[] = []
  let y = edge + 24
  const font = (size:number,weight=550) => {
    ctx.font = `${weight} ${size}px Inter, system-ui, sans-serif`
  }
  function line(value:string, size:number, weight:number, height:number, tint=ink) {
    font(size,weight)
    ctx.fillStyle = tint
    ctx.textAlign = 'left'
    spoken.push(value)
    let text = ''
    for (const word of value.split(' ')) {
      const next = text ? text + ' ' + word : word
      if (text && ctx.measureText(next).width > column) {
        ctx.fillText(text,inset,y+size,column)
        y += height
        text = word
      } else text = next
    }
    ctx.fillText(text,inset,y+size,column)
    y += height
  }

  ctx.save()
  ctx.translate(inset,y)
  ctx.fillStyle = color('print-accent')
  for (const path of gaugeMark) ctx.fill(new Path2D(path))
  ctx.restore()
  const day = new Date(t.day + 'T00:00:00Z')
  const date = Number.isFinite(day.getTime()) ? day.toLocaleDateString('en-GB',
    {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}) + ' UTC' : 'Date missing'
  font(16,620)
  ctx.fillStyle = ink
  ctx.fillText('Gauge',inset+32,y+18)
  ctx.textAlign = 'right'
  font(12)
  ctx.fillStyle = soft
  ctx.fillText(date,right,y+16)
  spoken.push('Gauge',date)
  y += 24 + 16
  ctx.fillStyle = color('print-line')
  ctx.fillRect(inset,y,column,1)
  y += 16
  font(26,620)
  const titleSize = ctx.measureText(t.title).width > column ? 20 : 26
  line(t.title,titleSize,620,titleSize === 20 ? 24 : 32)
  y += 4
  const scope = t.kind === 'coding' ? t.client + ' · JavaScript repairs'
    : t.level ? testName(t.level)
    : t.sample?.benchmark ? 'Imported llama-bench' : 'Writing sample'
  line([t.quant ?? 'Unknown precision',scope].join(' · '),14,550,20,soft)
  y += 24
  line(t.kind === 'speed' ? 'Speed only' : grades[t.grade],36,620,44,
    t.grade === 'cooked' ? color('print-fault') : ink)
  y += 4
  if (t.repairs) {
    const {reliable,tasks,rounds} = t.repairs
    const repeat = rounds === 2 ? 'both rounds' : `all ${rounds} rounds`
    line(`${reliable} of ${tasks} repairs passed ${repeat}.`,14,550,20)
  }
  line(finding(t),14,440,20)
  if (t.sample && t.sample.output !== 128) {
    line(`Wrote ${number(t.sample.output)} of 128 tokens. Speed excluded from comparisons.`,14,440,20)
  }
  y += 24
  ctx.fillStyle = soft
  for (let x = inset; x < right; x += 8) ctx.fillRect(x,y,4,1)
  y += 16
  for (const [name,value] of readings(t)) {
    spoken.push(name + ' ' + value)
    ctx.fillStyle = soft
    ctx.textAlign = 'left'
    font(14,440)
    const labelWidth = ctx.measureText(name).width
    ctx.fillText(name,inset,y+16)
    ctx.fillStyle = ink
    ctx.textAlign = 'right'
    font(16)
    if (ctx.measureText(value).width + labelWidth + 16 > column) y += 20
    ctx.fillText(value,right,y+16,column)
    y += 20 + 8
  }
  const base = y + 16, height = base + edge
  if (height * scale > backing.height) throw new Error('Ticket too tall')
  ctx.fillStyle = color('graphite')
  ctx.fillRect(0,base,width,edge)
  for (const [top,direction] of [[edge,1],[base,-1]] as const) {
    ctx.beginPath()
    ctx.moveTo(edge,top)
    for (let x=edge; x<width-edge; x+=8) {
      ctx.lineTo(x+4,top+direction*4)
      ctx.lineTo(x+8,top)
    }
    ctx.fill()
  }
  const image = document.createElement('canvas')
  image.width = backing.width
  image.height = height * scale
  image.getContext('2d',{alpha:false})!.drawImage(backing,0,0)
  return {image,alt:spoken.join('. ').replaceAll('..','.')}
}

function saveError(error:unknown):string {
  switch (error) {
    case 'busy': return 'Finish saving the other ticket first.'
    case 'preview': return 'Couldn’t read the image. Reopen this ticket.'
    case 'location': return 'Choose a local file name ending in .png.'
    case 'write': return 'Check free space for the ticket PNG or choose another folder.'
    case 'conflict': return 'A file already has that name. Save the ticket under a new name.'
    default: return 'Couldn’t save the ticket PNG. Try again or choose another folder.'
  }
}

export async function ticket(dialog: HTMLDialogElement, source:Source) {
  const back = source.kind === 'run' ? `data-action="record" data-id="${esc(source.id)}"`
    : `data-action="attempts" data-value="${source.row}"`
  sheet('Kitchen ticket',`<div class="ticket">
    <div class="ticket-window"></div>
    <div class="ticket-bar">
      <p role="status">Checking the saved result…</p>
      <div class="record-actions">
        <button class="link" ${back}>${icon('back')} Back</button>
        <button class="primary" disabled>Save PNG</button>
      </div>
    </div>
  </div>`)
  const body = dialog.querySelector<HTMLElement>('.ticket')!
  const paper = body.querySelector<HTMLElement>('.ticket-window')!
  const status = body.querySelector('p')!
  const save = body.querySelector<HTMLButtonElement>('.primary')!
  const current = () => dialog.open && dialog.contains(body)
  try {
    const [data] = await Promise.all([api.previewTicket(source),document.fonts.ready])
    if (!current()) return
    const {image,alt} = draw(data)
    // The WebView samples a scaled live canvas without a proper reduction
    // filter. A static image preserves the same pixels and smooths the text.
    const preview = new Image()
    preview.alt = alt
    preview.src = image.toDataURL()
    await preview.decode()
    if (!current()) return
    paper.append(preview)
    let showHint = true
    function hint() {
      if (!current()) return size.disconnect()
      const bottom = paper.scrollHeight - paper.clientHeight
      paper.tabIndex = bottom > 1 ? 0 : -1
      if (!showHint) return
      const text = paper.scrollTop + 1 < bottom ? 'Scroll to review the full ticket.' : 'Only the ticket image goes into the PNG.'
      if (status.textContent !== text) status.textContent = text
    }
    const size = new ResizeObserver(hint)
    size.observe(paper)
    paper.onscroll = hint
    hint()
    save.disabled = false
    save.onclick = async () => {
      if (!current() || save.disabled) return
      showHint = false
      save.disabled = true
      status.textContent = 'Choose where to save the ticket PNG.'
      try {
        const {data} = image.getContext('2d')!.getImageData(0,0,image.width,image.height)
        const saved = await api.saveTicket(new Uint8Array(data.buffer,data.byteOffset,data.byteLength))
        if (current()) status.textContent = saved ? 'Ticket saved.' : 'Save cancelled.'
      } catch (error) {
        if (current()) status.textContent = saveError(error)
      } finally {
        if (current()) {
          save.disabled = false
          if (document.activeElement===document.body) save.focus({preventScroll:true})
        }
      }
    }
  } catch {
    if (current()) {
      status.textContent = 'Couldn’t prepare the ticket preview. Go back and reopen the ticket.'
      save.remove()
    }
  }
}
