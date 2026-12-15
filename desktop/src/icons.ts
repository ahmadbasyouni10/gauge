export const gaugeMark = ['M2 18a10 10 0 1 1 20 0h-4a6.6 6.6 0 1 0-12 0z', 'm10 16 7-6-3 8a2.3 2.3 0 1 1-4-2']

const strokes = {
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
