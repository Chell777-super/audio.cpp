const paths = {
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16M6 8h.1M6 12h.1M6 16h.1"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4"/>',
  audio: '<path d="M3 12h2m2-4v8m3-12v16m4-13v10m3-9v8m2-4h2"/>',
  trash: '<path d="M3 6h18m-15 0 1 14h10l1-14M9 6V3h6v3m-5 4v6m4-6v6"/>',
  list: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx=".7"/><rect x="14" y="4" width="6" height="6" rx=".7"/><rect x="4" y="14" width="6" height="6" rx=".7"/><rect x="14" y="14" width="6" height="6" rx=".7"/>',
  search: '<circle cx="10.6" cy="10.6" r="6.1"/><path d="m15 15 5 5"/>',
  more: '<circle cx="4" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="20" cy="12" r="1.25" fill="currentColor"/>',
  export: '<path d="M12 16V3m-5 5 5-5 5 5M4 13v7h16v-7"/>',
  play: '<path d="m8 5 11 7-11 7Z" fill="currentColor"/>',
  pause: '<path d="M9 5v14m6-14v14" stroke-width="3"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  volume: '<path d="M4 9h4l5-4v14l-5-4H4zm13 0a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>',
  muted: '<path d="M4 9h4l5-4v14l-5-4H4zm12 0 5 6m0-6-5 6"/>',
  full: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  edit: '<path d="m3 17 12-12 4 4L7 21H3zm10-10 4 4m.5-8.5 2-2 4 4-2 2"/>',
  restore: '<path d="M3 11a9 9 0 1 1 3 7m-3-7V4m0 7h7"/>'
};

export const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
export function setIcon(element, name) {
  element.querySelector('svg')?.remove();
  element.insertAdjacentHTML('afterbegin', icon(name));
}
