const icons = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z"/>',
  next: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
}
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`
const repeat = (n, path) => Array.from({ length:n }, (_, i) => path(i)).join('')

// Parallel projection keeps edges of chips, layers and traces on the same axes.
const point = (x, y, z) => [56 + (x-y)*.875, 44 + (x+y)*.4375 - z].join(',')
function plate(x, y, w, d, z, h) {
  const face = height => [[x,y], [x+w,y], [x+w,y+d], [x,y+d]].map(([a,b]) => point(a,b,height))
  const [,b,c,e] = face(z)
  const top = face(z+h)
  return `<path class="solid" d="M${b}L${c} ${e} ${top[3]} ${top[2]} ${top[1]}ZM${c}L${top[2]}"/>
    <path class="shade ink" d="M${top.join('L')}Z"/>`
}
const stroke = (x, y, z, dx, dy) => `<path d="M${point(x,y,z)}L${point(x+dx,y+dy,z)}"/>`

const parts = {
  sensors: () => plate(-34,-18,68,36,0,6) + repeat(12,i=>stroke(-24+4*i,18,2,0,5)) +
    `<g transform="matrix(.875 .4375 -.875 .4375 56 38)">
      ${repeat(2, i=>`<g transform="translate(${i?16:-16} 0)">
        <circle class="solid ink" r="15"/><circle r="4"/>
        ${repeat(9, k=>`<path transform="rotate(${k*40})" d="M4 0Q11 -5 14 0Q9 -2 3 2"/>`)}
      </g>`)}
    </g>`,
  library: () => repeat(3, i => plate(-16,-22,32,44,i*9-3,4)) +
    repeat(3, i=>stroke(-11,-14+i*6,19,20-i*3,0)),
  plan: () => plate(-24,-16,48,32,0,3) +
    repeat(6,i=>plate(-22+8*i,-11,5,22,3,[8,13,6,18,12,24][i])),
  screen: () => `<path class="solid" d="M36 65h40L64 60v-8H48v8Z"/>
    <rect class="shade ink" x="16" y="8" width="80" height="46" rx="4"/>
    <path d="M16 18H96M22 13h1m4 0h1m4 0h1M24 27H54M24 32H45"/>
    <rect class="solid" x="24" y="38" width="32" height="8" rx="2"/>
    <path class="solid ink" d="M47 42l6 20 4-7 7 5 3-4-7-4 7-4Z"/>`,
  guard: () => plate(-24,-16,48,32,-3,4) +
    `<path d="M42 30V20a14 14 0 1 1 28 0v10M48 30V20a8 8 0 0 1 16 0v10"/>
      <rect class="shade ink" x="36" y="28" width="40" height="26" rx="4"/>
      <circle class="solid" cx="56" cy="39" r="4"/><path d="M56 43v5"/>`,
  files: () => plate(-26,-18,52,36,-3,8) + plate(-26,-18,52,36,8,4) +
    repeat(6,i=>stroke(-22+4*i,10,12,0,4)) +
    `<path class="solid ink" d="M52 3h8v17h9L56 33 43 20h9Z"/>`,
  runtime: () => plate(-23,-23,46,46,0,5) + plate(-16,-16,32,32,5,7) +
    repeat(9, i=>stroke(-20+i*5,23,3,0,6) + stroke(23,-20+i*5,3,6,0)) +
    repeat(9, i=>plate(-12+i%3*9, -12+Math.floor(i/3)*9,6,6,12,1)),
  archive: () => repeat(3,i=>`<g transform="translate(0,${54-i*15})">
    <path class="solid" d="M29 -12h54V0a27 9 0 1 1-54 0Z"/><ellipse class="shade ink" cx="56" cy="-12" rx="27" ry="9"/>
    <path d="M72 1l5-2M67 2h1"/></g>`),
  verdict: () => `<path class="shade ink" d="M24 53a34 34 0 1 1 64 0Z"/>
    ${repeat(13, i=>`<path transform="rotate(${20*i-120} 56 41)" d="M56 12v${i%3===0?6:3}"/>`)}
    <path class="solid ink" d="M53 38l20-12-14 18Z"/><circle class="solid" cx="56" cy="41" r="5"/>
    <path d="M36 53v6h40v-6M44 65h24"/>`
}

function part(id, index) {
  const direction = [2,5].includes(index) ? 'down' : [3,4].includes(index) ? 'flip' : ''
  const wire = `<svg class="wire ${direction}" aria-hidden="true">
    <line x1="0" x2="100%" y1="8" y2="8"/><svg x="100%" overflow="visible"><path d="M-4 4l4 4-4 4"/></svg>
  </svg>`
  return `<svg viewBox="0 0 112 76" class="part" aria-hidden="true">${parts[id]()}</svg>${index === 8 ? '' : wire}`
}
