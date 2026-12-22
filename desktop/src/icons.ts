export const gaugeMark = ['M2 18a10 10 0 1 1 20 0h-4a6.6 6.6 0 1 0-12 0z', 'm10 16 7-6-3 8a2.3 2.3 0 1 1-4-2']

const strokes = {
  home: '<path d="M4 10.5 12 4l8 6.5V20h-5.5v-5.5h-5V20H4Z"/>',
  models: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  results: '<path d="M4 20v-6M9.3 20V9.5M14.7 20v-8M20 20V4"/>',
  coding: '<path d="m8 8-4.5 4L8 16M16 8l4.5 4-4.5 4M13.8 5.5l-3.6 13"/>',
  machine: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M10 3v3.5M14 3v3.5M10 17.5V21M14 17.5V21M3 10h3.5M3 14h3.5M17.5 10H21M17.5 14H21"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  external: '<path d="M6 18 18 6M7 6h11v11"/>',
  play: '<path d="M6 4V20L20 12Z" fill="currentColor"/>',
  pause: '<path d="M7 5V19M17 5V19" stroke-width="4"/>',
  rewind: '<path d="M6 5V19M18 5L8 12L18 19Z"/>',
  step: '<path d="M18 5V19M6 5L16 12L6 19Z"/>',
  gauge: gaugeMark.map(d => `<path d="${d}" fill="currentColor" stroke="none"/>`).join(''),
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M12 20V4m-7 7 7-7 7 7"/>',
  heat: '<path d="M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0M12 9v9"/><circle cx="12" cy="17" r="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  sliders: '<path d="M3 7h5m4 0h9m-18 10h10m4 0h4"/><circle cx="10" cy="7" r="2.2"/><circle cx="15" cy="17" r="2.2"/>',
  check: '<path d="m4 12 5 5 11-11"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H4v13h1"/>',
  refresh: '<path d="M5 10a7.5 7.5 0 1 1 1 7M5 4v6h6"/>',
  back: '<path d="M20 12H4m7 7-7-7 7-7"/>',
} as const

export function icon(name: keyof typeof strokes): string {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${strokes[name]}</svg>`
}
