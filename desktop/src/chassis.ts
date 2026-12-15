const repeated = (n: number, draw: (i: number) => string) => Array.from({length: n}, (_, i) => draw(i)).join('')

function fan(x: number): string {
  return `<g transform="translate(${x} 159)">
    <circle r="112" fill="#15191a" stroke="#adb2ae" stroke-width="1.3"/>
    <circle r="109" fill="#292e30" stroke="#090b0c" stroke-width="2"/>
    <circle r="104" fill="url(#fins)" stroke="#5b5e5f"/>
    <g class="rotor">
      ${repeated(11, i => `<use href="#blade" transform="rotate(${360*i/11})"/>`)}
      <circle r="31" fill="#0f1213" stroke="#858a8b" stroke-width="1.3"/>
      <circle r="27" fill="url(#hub)" stroke="#565c5e"/>
      <circle r="21" fill="none" stroke="#6e7372" stroke-width=".7"/>
      <path d="M-10 5a11 11 0 1 1 20 0H6a7 7 0 1 0-12 0ZM-2 3l8-7-4 10a2.5 2.5 0 1 1-4-3" fill="#989e9e"/>
    </g>
  </g>`
}

const shell = 'M36 31H548L590 73V246L551 285H36Z'
function card(): string {
  return `<svg viewBox="0 0 610 320" class="device" aria-hidden="true">
  <defs>
    <linearGradient id="rim" x2=".25" y2="1">
      <stop stop-color="#959c9b"/><stop offset=".25" stop-color="#53595c"/>
      <stop offset=".8" stop-color="#282d2d"/><stop offset="1" stop-color="#878e8f"/>
    </linearGradient>
    <linearGradient id="shroud" x2=".65" y2="1">
      <stop stop-color="#393f41"/><stop offset=".55" stop-color="#282d2f"/><stop offset="1" stop-color="#171a1b"/>
    </linearGradient>
    <linearGradient id="blade-metal" x1=".2" x2=".85" y2="1">
      <stop stop-color="#252b2e"/><stop offset=".5" stop-color="#43484b"/><stop offset="1" stop-color="#212528"/>
    </linearGradient>
    <linearGradient id="hub" x2="1" y2=".65"><stop stop-color="#4f575b"/><stop offset=".5" stop-color="#252b2d"/><stop offset="1" stop-color="#111314"/></linearGradient>
    <pattern id="fins" patternUnits="userSpaceOnUse" width="5" height="8">
      <rect width="5" height="8" fill="#0b0d0d"/><path d="M2 0v8" stroke="#43474a" stroke-width="1.2"/>
    </pattern>
    <pattern id="edge" patternUnits="userSpaceOnUse" width="6" height="10">
      <rect width="4" height="10" rx=".8" fill="#be8850"/>
    </pattern>
    <pattern id="punch" width="8" height="9" patternUnits="userSpaceOnUse"><circle r="1.3" cx="4" cy="4" fill="#080b0b"/></pattern>
    <g id="blade">
      <path d="M-10 -27C-33 -54 -26 -86 -7 -99Q19 -102 43 -90C14 -87 3 -57 9 -29Q0 -24 -10 -27" fill="url(#blade-metal)" stroke="#858d8e" stroke-width=".95"/>
      <path d="M-12 -34C-26 -59 -22 -84 -7 -95" fill="none" stroke="#6b7274" stroke-width="1"/>
    </g>
    <g id="bolt"><circle r="5" fill="#141718" stroke="#73787b"/><path d="m-2 -2 4 4m0 -4-4 4" stroke="#83898b"/></g>
  </defs>
  <path d="M5 8H37V310H27v-20H15V16H5Z" fill="url(#shroud)" stroke="#8e9696" stroke-width="1.6"/>
  <path d="M9 61H15V88H9ZM9 119H15V148H9ZM9 178H15V207H9ZM9 232H15V259H9Z" fill="#727879"/>
  <path d="M73 285H121V300H73ZM128 285H373V300H128Z" fill="#4f3b29"/>
  <path d="M74 290H121V300H74ZM129 290H373V300H129Z" fill="url(#edge)"/>
  <path d="M454 31V24H535V31" stroke="#6b6e71" fill="url(#fins)"/>
  <path d="${shell}" fill="url(#shroud)" stroke="url(#rim)" stroke-width="5"/>
  <path d="M42 38H544L583 77V242L547 278H42Z" fill="none" stroke="#505657"/>
  <path d="M59 44H107L59 96ZM59 274H108L59 223ZM246 43H351L299 91ZM243 274H356L299 229ZM532 62L567 96V221L532 257Z" fill="url(#punch)"/>
  <path d="M65 50H120L143 37M240 40L296 98V219L244 275M351 41L301 98V218L355 275M486 39L548 101V218L490 277" fill="none" stroke="#555d60" stroke-width="1.2"/>
  ${fan(177)}${fan(421)}
  ${[[50,47],[50,269],[537,47],[537,269],[299,50],[299,267]].map(([x,y]) => `<use href="#bolt" x="${x}" y="${y}"/>`).join('')}
  <path d="${shell}" fill="none" stroke="url(#rim)" stroke-width="2"/>
  <path d="M557 88H582V230H557Z" fill="#0e1112" fill-opacity=".72" stroke="#565c5d"/>
  ${repeated(21, i => `<path d="M578 ${95+i*6.4}h${i%5===0?-16:-8}" stroke="${i%5===0?'#e2e4de':'#969f9f'}" stroke-width="1.4"/>`)}
  </svg>`
}

function memoryChip(): string {
  const frame = 'M195 40H409L425 56V280H185V50Z'
  return `<svg viewBox="0 0 610 320" class="device" aria-hidden="true">
    <g transform="translate(305 160)">${repeated(4, i => `<g transform="rotate(${90*i})">
      ${repeated(23, j => `<path d="M${-99+j*9} 120v16" stroke="#b78b50" stroke-width="4"/>`)}
    </g>`)}</g>
    <path d="${frame}" stroke="#969f9f" fill="#282d2f" stroke-width="2"/>
    <rect x="204" y="59" width="202" height="202" rx="4" stroke="#626969" fill="#1b1e20"/>
    ${repeated(8, i => `<rect x="226" y="${82+i*20}" width="158" height="16" rx="2" fill="#33393a" stroke="#646967"/>`)}
    </svg>`
}

function dimm(): string {
  return `<svg viewBox="0 0 460 320" class="device" aria-hidden="true">
    <defs>
      <linearGradient id="dimm" x2=".2" y2="1">
        <stop stop-color="#454b4d"/><stop offset=".46" stop-color="#262b2d"/><stop offset="1" stop-color="#181c1e"/>
      </linearGradient>
      <linearGradient id="silicon" x2=".85" y2="1"><stop stop-color="#393f42"/><stop offset=".66" stop-color="#242728"/><stop offset="1" stop-color="#17191c"/></linearGradient>
      <pattern id="contacts" width="5" height="15" patternUnits="userSpaceOnUse">
        <rect width="3" height="15" rx=".8" fill="#be8850"/>
      </pattern>
      <g id="dram">
        <rect x="1" y="3" width="40" height="93" rx="3" fill="#090a0b"/>
        <rect width="40" height="93" rx="3" fill="url(#silicon)" stroke="#656b6b"/>
        <path d="M4 12v77h16" stroke="#404449" fill="none"/>
        <circle cx="7" cy="7" r="2.1" fill="#15191b"/>
        <path d="M12 44h16m-16 4h13m-13 4h15" stroke="#5e6364"/>
      </g>
    </defs>
    <path d="M16 72H74V64H205V72H253V64H390V72H444V112H438V124H444V181H438V194H444V251H248V242H238V251H16V194H22V181H16V124H22V112H16Z" stroke="#868e8d" stroke-width="2" fill="url(#dimm)"/>
    <path d="M21 236H234V251H21ZM252 236H439V251H252Z" fill="url(#contacts)"/>
    <path d="M29 80H431V229H29Z" stroke="#949b9a" stroke-width="1.5" fill="#15191a"/>
    <path d="M30 82H430V102H30ZM30 204H430V228H30Z" fill="url(#dimm)"/>
    ${repeated(8,i => `<g transform="translate(${38+48*i+(i>3?8:0)} 106)">
      <use href="#dram"/>
      ${repeated(6,j => `<path d="M${j*6+5} -5v-8m0 113v10l4 4" stroke="#646a6b" fill="none"/>`)}
      <path d="M3 -18h8m7 0h8m6 0h5M3 112h8m11 0h4m5 0h4" stroke="#93928a" stroke-width="3"/>
    </g>`)}
    <path d="M224 82V227M236 82V227" stroke="#525758"/>
    ${repeated(16,i => `<rect x="227" y="${87+i*9}" width="6" height="4" rx="1" fill="#818582"/>`)}
  </svg>`
}

export const chambers = {
  card: {view: [610,320], glass: [36,31,554,254], cut: 'polygon(0 0, 92.42% 0, 100% 16.54%, 100% 84.65%, 92.96% 100%, 0 100%)', draw: card},
  chip: {view: [610,320], glass: [185,40,240,240], cut: 'polygon(0 4.17%, 4.17% 0, 93.33% 0, 100% 6.67%, 100% 100%, 0 100%)', draw: memoryChip},
  dimm: {view: [460,320], glass: [29,80,402,149], cut: 'inset(0)', draw: dimm},
} as const

export type Shape = keyof typeof chambers

export function bevel(shape: Shape) {
  if (shape === 'card') return {
    floor: (x: number) => Math.max(0, (x*554 - 515) / 254),
    roof: (x: number) => 1 - Math.max(0, (x*554 - 512) / 254),
  }
  if (shape === 'chip') return {
    roof: (x: number) => 1 - Math.max(0, 10 - x*240, x*240 - 224)/240,
  }
  return {}
}

export function assembly(shape: Shape, id = 'liquid'): string {
  const {view: [w,h], glass: [x,y,width,height], cut, draw} = chambers[shape]
  const bounds = `left:${100*x/w}%;top:${100*y/h}%;width:${100*width/w}%;height:${100*height/h}%`
  return `<div class="assembly" data-shape="${shape}" aria-hidden="true">
    ${draw()}
    <div class="chamber" id="${id}" style="${bounds}" visibility="hidden">
      <canvas class="medium" style="clip-path:${cut}"></canvas>
      <canvas class="spray"></canvas>
    </div>
  </div>`
}
