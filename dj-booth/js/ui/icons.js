// Afterhours icon set: small inline SVGs on a 16 px grid, drawn with a consistent
// 1.5 px stroke (round caps and joins) and `currentColor`, so they pick up button states.
// Static, trusted markup only (used through controls.button({html}) and innerHTML).

const svg = (body, vb = '0 0 16 16') =>
  `<svg class="ico" viewBox="${vb}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  // transport
  playPause: svg('<path d="M2.5 3.5v9l6-4.5z" fill="currentColor" stroke-width="1.2"/><path d="M11 3.5v9M14 3.5v9"/>', '0 0 16 16'),
  play: svg('<path d="M4.5 3v10l8-5z" fill="currentColor" stroke-width="1.2"/>'),
  // loop / jump / call / search
  loop: svg('<path d="M3 9.5V7a3 3 0 0 1 3-3h7"/><path d="M11 2l2 2-2 2"/><path d="M13 6.5V9a3 3 0 0 1-3 3H3"/><path d="M5 14l-2-2 2-2"/>'),
  jumpBack: svg('<path d="M9.5 4l-4 4 4 4"/><path d="M13 4l-4 4 4 4" opacity=".55"/><path d="M3 3.5v9"/>'),
  jumpFwd: svg('<path d="M6.5 4l4 4-4 4"/><path d="M3 4l4 4-4 4" opacity=".55"/><path d="M13 3.5v9"/>'),
  callPrev: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/><path d="M3 2.5v11"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/>'),
  callNext: svg('<path d="M6 3.5L10.5 8 6 12.5"/><path d="M13 2.5v11"/><circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/>'),
  searchBack: svg('<path d="M8 4L4 8l4 4"/><path d="M13 4L9 8l4 4"/>'),
  searchFwd: svg('<path d="M8 4l4 4-4 4"/><path d="M3 4l4 4-4 4"/>'),
  trackPrev: svg('<path d="M3.5 3.5v9"/><path d="M12.5 4L7 8l5.5 4z" fill="currentColor" stroke-width="1.2"/>'),
  trackNext: svg('<path d="M12.5 3.5v9"/><path d="M3.5 4L9 8l-5.5 4z" fill="currentColor" stroke-width="1.2"/>'),
  // deck modes
  reverse: svg('<path d="M13 8H3.5"/><path d="M7 4.5L3.5 8 7 11.5"/>'),
  sync: svg('<path d="M3 6.5a5 5 0 0 1 9-1.5"/><path d="M12.5 2.5V5.5H9.5"/><path d="M13 9.5a5 5 0 0 1-9 1.5"/><path d="M3.5 13.5v-3h3"/>'),
  lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
  minus: svg('<path d="M4 8h8"/>'),
  plus: svg('<path d="M4 8h8M8 4v8"/>'),
  chevL: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>'),
  chevR: svg('<path d="M6 3.5L10.5 8 6 12.5"/>'),
  // app
  gear: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.7M8 12.5v1.7M14.2 8h-1.7M3.5 8H1.8M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2M12.4 12.4l-1.2-1.2M4.8 4.8L3.6 3.6"/><circle cx="8" cy="8" r="4.6"/>'),
  help: svg('<circle cx="8" cy="8" r="6.2"/><path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4"/><circle cx="8" cy="11.6" r=".4" fill="currentColor"/>'),
  search: svg('<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.5 13.5"/>'),
  add: svg('<path d="M8 3v10M3 8h10"/>'),
  phones: svg('<path d="M2.8 10V8a5.2 5.2 0 0 1 10.4 0v2"/><rect x="2" y="9.5" width="3" height="4.5" rx="1"/><rect x="11" y="9.5" width="3" height="4.5" rx="1"/>'),
  midi: svg('<circle cx="8" cy="8" r="6"/><circle cx="5" cy="7.5" r=".6" fill="currentColor"/><circle cx="11" cy="7.5" r=".6" fill="currentColor"/><circle cx="6" cy="10.5" r=".6" fill="currentColor"/><circle cx="10" cy="10.5" r=".6" fill="currentColor"/><circle cx="8" cy="11.3" r=".6" fill="currentColor"/>'),
  info: svg('<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2V11"/><circle cx="8" cy="5" r=".4" fill="currentColor"/>'),
};

/** A button label with an icon and (optionally) visible text, e.g. iconLabel('loop', 'Reloop'). */
export const iconLabel = (name, text = '') => `${ICONS[name] || ''}${text ? `<span class="ico-t">${text}</span>` : ''}`;

/**
 * Shared SVG paint servers (gradients) for the knob caps and platter, referenced from CSS as
 * fill: url(#ah-knob-cap). Installed once, when this module is first imported.
 */
function installSvgDefs() {
  if (typeof document === 'undefined' || document.getElementById('ah-svg-defs') || !document.body) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<svg id="ah-svg-defs" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true" focusable="false"><defs>
<radialGradient id="ah-knob-cap" cx="50%" cy="28%" r="78%"><stop offset="0" stop-color="#666c78"/><stop offset=".38" stop-color="#363a43"/><stop offset=".8" stop-color="#1c1e23"/><stop offset="1" stop-color="#121316"/></radialGradient>
<radialGradient id="ah-knob-cap-hot" cx="50%" cy="28%" r="78%"><stop offset="0" stop-color="#7a6447"/><stop offset=".4" stop-color="#3f3426"/><stop offset="1" stop-color="#17130d"/></radialGradient>
<linearGradient id="ah-knob-skirt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2d34"/><stop offset="1" stop-color="#0c0d10"/></linearGradient>
</defs></svg>`;
  document.body.append(wrap.firstChild);
}
installSvgDefs();
