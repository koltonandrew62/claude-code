// Mission-flow screens (A3): briefing (map, typed transmission, intel, loading line),
// pause, KIA, debrief and end credits (epilogue, then the roll).
import { h, missionNumber, actTitle, splitAct, speaker, formatTime, weaponName, tipText, TIPS, ENEMY_NAMES } from './common.js';
import { buildRoll, runRoll, hints } from './frontEnd.js';

// ------------------------------------------------------------------ typed transmission
/** Types lines into `box` one by one. Returns {finish(), done, stop()}. */
function typeLines(ctx, box, lines, { cps = 75, gap = 380, startDelay = 450 } = {}) {
  const st = { done: false, timer: 0, raf: 0 };
  let li = 0;
  const rows = [];
  const makeRow = (l) => {
    const sp = speaker(ctx, l.speaker);
    const t = h('div', { class: 't' });
    const row = h('div', { class: 'bm-tx-line' }, h('div', { class: 's', style: { color: sp.color }, text: sp.callsign && sp.callsign.length <= 12 ? sp.callsign : sp.name.split(' ').pop() }), t);
    row.title = sp.name;
    box.appendChild(row);
    rows.push({ t, text: String(l.text || '') });
    box.scrollTop = box.scrollHeight;
    return t;
  };
  const typeNext = () => {
    if (li >= lines.length) { st.done = true; return; }
    const l = lines[li++];
    const t = makeRow(l);
    const text = String(l.text || '');
    t.classList.add('is-typing');
    const t0 = performance.now();
    const step = (now) => {
      const n = Math.min(text.length, Math.floor((now - t0) / 1000 * cps));
      t.textContent = text.slice(0, n);
      if (n < text.length) { st.raf = requestAnimationFrame(step); return; }
      t.classList.remove('is-typing');
      box.scrollTop = box.scrollHeight;
      st.timer = setTimeout(typeNext, gap);
    };
    st.raf = requestAnimationFrame(step);
  };
  st.timer = setTimeout(typeNext, startDelay);
  st.stop = () => { clearTimeout(st.timer); cancelAnimationFrame(st.raf); };
  st.finish = () => {
    if (st.done) return false;
    st.stop();
    for (const r of rows) { r.t.textContent = r.text; r.t.classList.remove('is-typing'); }
    while (li < lines.length) { const l = lines[li++]; makeRow(l).textContent = String(l.text || ''); }
    box.scrollTop = box.scrollHeight;
    st.done = true;
    return true;
  };
  return st;
}

// ------------------------------------------------------------------ tactical map
function drawMap(canvas, level, mission) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H || !level) return;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  const markers = level.markers || {};
  const route = [markers[mission.playerStart || 'player_start']].concat((mission.steps || []).map((s) => markers[s.marker])).filter(Boolean);
  const pts = [];
  for (const b of level.blocks || []) { pts.push([b.min[0], b.min[2]], [b.max[0], b.max[2]]); }
  for (const m of route) pts.push([m.x, m.z]);
  if (!pts.length) return;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const pad = 14; x0 -= pad; x1 += pad; z0 -= pad; z1 += pad;
  const k = Math.min((W - 24) / (x1 - x0), (H - 24) / (z1 - z0));
  const ox = (W - (x1 - x0) * k) / 2, oy = (H - (z1 - z0) * k) / 2;
  const X = (x) => ox + (x - x0) * k, Y = (z) => oy + (z - z0) * k;   // north (-Z) is up
  // grid
  g.strokeStyle = 'rgba(232,226,208,0.05)'; g.lineWidth = 1;
  const stepM = k > 2 ? 10 : 25;
  for (let x = Math.ceil(x0 / stepM) * stepM; x < x1; x += stepM) { g.beginPath(); g.moveTo(Math.round(X(x)) + 0.5, 0); g.lineTo(Math.round(X(x)) + 0.5, H); g.stroke(); }
  for (let z = Math.ceil(z0 / stepM) * stepM; z < z1; z += stepM) { g.beginPath(); g.moveTo(0, Math.round(Y(z)) + 0.5); g.lineTo(W, Math.round(Y(z)) + 0.5); g.stroke(); }
  // structures
  for (const b of level.blocks || []) {
    if (b.noCollide && (b.max[1] - b.min[1]) < 0.3) continue;
    const tall = Math.min(1, (b.max[1] - b.min[1]) / 10);
    g.fillStyle = `rgba(232,226,208,${(0.07 + tall * 0.12).toFixed(3)})`;
    g.strokeStyle = 'rgba(232,226,208,0.22)';
    const rx = X(b.min[0]), ry = Y(b.min[2]), rw = (b.max[0] - b.min[0]) * k, rh = (b.max[2] - b.min[2]) * k;
    g.fillRect(rx, ry, rw, rh); g.strokeRect(Math.round(rx) + 0.5, Math.round(ry) + 0.5, Math.max(1, Math.round(rw) - 1), Math.max(1, Math.round(rh) - 1));
  }
  // route
  g.strokeStyle = 'rgba(212,162,76,0.85)'; g.lineWidth = 1.5; g.setLineDash([5, 4]);
  g.beginPath(); route.forEach((m, i) => (i ? g.lineTo(X(m.x), Y(m.z)) : g.moveTo(X(m.x), Y(m.z)))); g.stroke(); g.setLineDash([]);
  g.font = '600 10px "Barlow Condensed", "Arial Narrow", sans-serif'; g.textBaseline = 'middle';
  route.forEach((m, i) => {
    const x = X(m.x), y = Y(m.z);
    if (i === 0) { g.fillStyle = '#7fb7d9'; g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 5, y + 4); g.lineTo(x - 5, y + 4); g.closePath(); g.fill(); g.fillText('INSERT', x + 9, y); return; }
    const last = i === route.length - 1;
    g.fillStyle = '#0b0d10'; g.strokeStyle = '#d4a24c'; g.lineWidth = 1.2;
    g.fillRect(x - 7, y - 7, 14, 14); g.strokeRect(x - 6.5, y - 6.5, 13, 13);
    g.fillStyle = '#e8e2d0'; g.textAlign = 'center'; g.fillText(String(i), x, y + 0.5); g.textAlign = 'left';
    if (last && /extract/i.test(mission.steps[i - 1]?.marker || '')) { g.fillStyle = '#d4a24c'; g.fillText('EXFIL', x + 11, y); }
  });
  // north arrow + scale bar
  g.fillStyle = 'rgba(232,226,208,0.75)'; g.textAlign = 'center';
  g.beginPath(); g.moveTo(W - 18, 12); g.lineTo(W - 13, 24); g.lineTo(W - 23, 24); g.closePath(); g.fill();
  g.fillText('N', W - 18, 33); g.textAlign = 'left';
  const len = 50 * k;
  g.strokeStyle = 'rgba(232,226,208,0.6)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(12, H - 12); g.lineTo(12 + len, H - 12); g.moveTo(12.5, H - 16); g.lineTo(12.5, H - 8); g.moveTo(12.5 + len, H - 16); g.lineTo(12.5 + len, H - 8); g.stroke();
  g.fillStyle = 'rgba(232,226,208,0.6)'; g.fillText('50 m', 18 + len, H - 12);
}

// ------------------------------------------------------------------ briefing
function briefing(ui) {
  const ctx = ui.ctx, { campaign: c, state } = ctx;
  const m = ctx.mission;
  if (!m) return { el: h('div', { class: 'bm-screen' }), onBack: () => ui.toMenu('campaign') };
  const level = ctx.level || ctx.levels?.[m.levelId];
  const act = splitAct(actTitle(c, m.act));
  const b = m.briefing || {};
  const objectives = b.objectives?.length ? b.objectives : (m.steps || []).filter((s) => !s.optional && s.objective).map((s) => s.objective);
  const tx = h('div', { class: 'bm-tx' });
  const txWrap = h('div', { class: 'bm-tx-wrap' }, h('div', { class: 'bm-tx-head' }, h('span', { text: 'Transmission' }), h('span', { class: 'live', text: 'Encrypted  ·  LANTERN net' })), tx);
  const canvas = h('canvas', { width: 10, height: 10 });
  const lo = m.loadout || {};
  const gr = lo.grenades || {};
  const deploy = () => {
    if (deployed) return; deployed = true;
    try { ctx.services.audio?.unlock?.(); } catch { /* optional */ }
    ctx.services.game.startMission();
  };
  let deployed = false, side = null;
  const bar = h('b');
  const status = h('span', { class: 'ok', text: '' });
  const tip = h('div', { class: 'tip' });
  let tipIdx = Math.floor(Math.random() * TIPS.length);
  const setTip = () => { tip.replaceChildren(h('b', { text: 'Tip' }), tipText(ctx, tipIdx++)); };
  setTip();
  const el = h('div', { class: 'bm-screen', data: { screen: 'briefing' } },
    h('div', { class: 'bm-brief' },
      h('div', { class: 'bm-brief-l' },
        h('div', { class: 'act', text: `${act.num}${act.name ? '  ·  ' + act.name : ''}  ·  Mission ${missionNumber(c, m.id)}` }),
        h('h1', { text: m.title }),
        h('div', { class: 'meta' }, m.location ? h('span', { text: m.location }) : null, m.dateline ? h('span', { text: m.dateline }) : null),
        txWrap),
      side = h('div', { class: 'bm-brief-r' },
        h('div', { class: 'bm-map', style: { height: '29vh' } }, canvas, h('div', { class: 'lbl', text: level?.name || m.location || 'Area of operations' })),
        objectives.length ? h('div', { class: 'bm-sec' }, h('div', { class: 'k', text: 'Objectives' }), h('ol', {}, objectives.map((o) => h('li', { text: o })))) : null,
        b.intel?.length ? h('div', { class: 'bm-sec' }, h('div', { class: 'k', text: 'Intel' }), h('ul', {}, b.intel.map((o) => h('li', { text: o })))) : null,
        h('div', { class: 'bm-sec' }, h('div', { class: 'k', text: 'Loadout' }), h('div', { class: 'bm-loadout' },
          lo.primary ? h('div', {}, h('small', { text: 'Primary' }), weaponName(lo.primary)) : null,
          lo.secondary ? h('div', {}, h('small', { text: 'Sidearm' }), weaponName(lo.secondary)) : null,
          h('div', {}, h('small', { text: 'Grenades' }), `${gr.frag ?? 0} frag  ·  ${gr.flash ?? 0} flash`))))),
    h('div', { class: 'bm-brief-foot' },
      h('div', { class: 'bm-loading' }, h('div', { class: 'row' }, h('span', { text: `Area: ${level?.name || m.location || ''}` }), status), h('div', { class: 'track' }, bar), tip),
      h('button', { class: 'bm-btn is-quiet', data: { nav: '', action: 'back' }, on: { click: () => ui.toMenu('campaign') } }, h('kbd', { class: 'bm-key', text: 'Esc' }), 'Back'),
      h('button', { class: 'bm-btn is-primary', 'data-default': true, data: { nav: '', action: 'deploy' }, on: { click: deploy } }, 'Deploy', h('kbd', { class: 'bm-key', text: 'Enter' }))));
  const typer = typeLines(ctx, tx, b.lines || []);
  tx.addEventListener('click', () => typer.finish());
  const t0 = performance.now();
  const tipTimer = setInterval(() => { tip.style.opacity = '0'; setTimeout(() => { setTip(); tip.style.opacity = '1'; }, 300); }, 7000);
  requestAnimationFrame(() => drawMap(canvas, level, m));
  return {
    el, dense: true,
    onBack: () => ui.toMenu('campaign'),
    onKey: (e) => {
      if (e.code === 'Space' && !e.repeat) { typer.finish(); return true; }
      if (e.code === 'PageDown' || e.code === 'PageUp') { side.scrollTop += (e.code === 'PageDown' ? 1 : -1) * Math.max(80, side.clientHeight - 60); return true; }
      return false;
    },
    tick: () => {
      const p = Math.min(1, (performance.now() - t0) / 1600);
      const pct = (p * 100).toFixed(1) + '%';
      if (bar.style.width !== pct) bar.style.width = pct;
      const s = p < 1 ? `Loading  ${Math.round(p * 100)}%` : 'Ready';
      if (status.textContent !== s) status.textContent = s;
    },
    dispose: () => { typer.stop(); clearInterval(tipTimer); },
  };
}

// ------------------------------------------------------------------ pause
const OBJ_STATUS = { complete: 'Done', failed: 'Failed', skipped: 'Skipped', active: 'Current' };

function objectivesBlock(state) {
  const list = state.objectives || [];
  const clock = (o) => (typeof o.timeLeft === 'number' && o.status === 'active' ? h('span', { class: 'tm', text: `${o.timer === 'survive' ? 'Hold ' : ''}${formatTime(Math.ceil(o.timeLeft))}` }) : null);
  return h('div', { class: 'bm-sec' }, h('div', { class: 'k', text: 'Objectives' }),
    list.length ? list.map((o) => h('div', { class: `bm-obj-li is-${o.status}${o.optional ? ' is-optional' : ''}` },
      h('span', { class: 'st', text: o.status === 'active' && o.optional ? 'Optional' : OBJ_STATUS[o.status] || 'Current' }),
      h('span', { class: 'tx' }, o.text, o.optional && o.status !== 'active' ? h('small', { text: 'Optional' }) : null),
      clock(o)))
      : h('div', { class: 'bm-obj-li' }, h('span', { text: 'Awaiting orders.' })));
}

// ------------------------------------------------------------------ comms log (pause)
function transcript(ui) {
  const ctx = ui.ctx, m = ctx.mission;
  let all = [];
  try { all = ctx.services.captions?.getTranscript?.() || []; } catch { all = []; }
  const mid = ctx.state.missionId;
  const lines = all.some((l) => l.missionId === mid) ? all.filter((l) => l.missionId === mid) : all;
  const list = h('div', { class: 'bm-log', tabindex: '0', role: 'log', 'aria-label': 'Dialogue transcript' },
    lines.length
      ? lines.map((l) => h('div', { class: 'bm-log-line' + (l.channel === 'radio' ? ' is-radio' : '') },
        h('span', { class: 'tm', text: formatTime(l.time || 0) }),
        h('span', { class: 's', style: l.color ? { color: l.color } : null, text: l.name || speaker(ctx, l.speaker).name }),
        h('span', { class: 't', text: l.text })))
      : h('p', { class: 'bm-log-empty', text: 'Nothing on the net yet. Radio traffic and conversations are logged here as you hear them.' }));
  const el = h('div', { class: 'bm-screen bm-page', data: { screen: 'transcript' } },
    h('div', { class: 'bm-page-head' }, h('h1', { text: 'Comms log' }),
      h('div', { class: 'crumb', text: m ? m.title : 'Paused' }),
      h('div', { class: 'aside', text: lines.length === 1 ? '1 line' : `${lines.length} lines` })),
    list,
    h('button', { class: 'bm-back', 'data-default': true, data: { nav: '', action: 'back' }, on: { click: () => ui.back() } }, h('kbd', { class: 'bm-key', text: 'Esc' }), 'Back'),
    hints(ctx, [['Up / Down', 'Scroll'], ['Esc', 'Back']]));
  requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  const scroll = (dy) => { list.scrollTop += dy; return true; };
  return {
    el, dense: true,
    onKey: (e) => {
      const page = Math.max(80, list.clientHeight - 60);
      switch (e.code) {
        case 'ArrowUp': case 'KeyW': return scroll(-64);
        case 'ArrowDown': case 'KeyS': return scroll(64);
        case 'PageUp': return scroll(-page);
        case 'PageDown': case 'Space': return scroll(page);
        case 'Home': return scroll(-1e6);
        case 'End': return scroll(1e6);
        default: return false;
      }
    },
  };
}

function pause(ui) {
  const ctx = ui.ctx, { state, campaign: c } = ctx, game = ctx.services.game;
  const m = ctx.mission;
  const s = state.stats;
  let confirmEl = null;
  const closeConfirm = () => { confirmEl?.remove(); confirmEl = null; el.querySelector('[data-action="quit"]')?.focus(); };
  const askQuit = () => {
    if (confirmEl) return;
    confirmEl = h('div', { class: 'bm-confirm', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'bm-confirm-box' },
      h('h2', { text: 'Quit to main menu?' }),
      h('p', { text: 'Progress since your last checkpoint will be lost.' }),
      h('div', { class: 'row' },
        h('button', { class: 'bm-btn', data: { nav: '', action: 'cancel' }, on: { click: closeConfirm } }, 'Cancel'),
        h('button', { class: 'bm-btn is-danger', data: { nav: '', action: 'confirm-quit' }, on: { click: () => { confirmEl = null; ui.toMenu('main'); } } }, 'Quit'))));
    el.appendChild(confirmEl);
    requestAnimationFrame(() => confirmEl?.querySelector('[data-action="cancel"]')?.focus());
  };
  const item = (action, label, fn, extra = {}) => h('button', { class: 'bm-item' + (extra.danger ? ' is-danger' : ''), data: { nav: '', action }, ...(extra.def ? { 'data-default': true } : {}), on: { click: fn } }, label);
  const el = h('div', { class: 'bm-screen bm-pause', data: { screen: 'pause' } },
    h('div', { class: 'k', text: m ? `Mission ${missionNumber(c, m.id)}  ·  ${m.title}` : 'Paused' }),
    h('h1', { text: 'Paused' }),
    h('div', { class: 'bm-menu' },
      item('resume', 'Resume', () => game.resume(), { def: true }),
      item('restart', 'Restart from checkpoint', () => game.restartFromCheckpoint()),
      item('transcript', 'Comms log', () => ui.go('transcript')),
      item('settings', 'Settings', () => ui.go('settings')),
      h('div', { class: 'bm-menu-sep' }),
      item('quit', 'Quit to menu', askQuit, { danger: true })),
    h('div', { class: 'bm-side' },
      objectivesBlock(state),
      h('div', { class: 'bm-sec' }, h('div', { class: 'k', text: 'Operation' }), h('div', { class: 'bm-kv' },
        'Mission time', h('b', { text: formatTime(state.time.missionTime) }),
        'Kills', h('b', { text: s.kills }),
        'Accuracy', h('b', { text: s.shotsFired ? Math.round(100 * s.shotsHit / s.shotsFired) + '%' : '--' }),
        'Difficulty', h('b', { text: state.settings.difficulty || 'regular' })))),
    hints(ctx, [['Enter', 'Select'], ['Esc', 'Resume']]));
  return {
    el, dense: true,
    onBack: () => { if (confirmEl) closeConfirm(); else game.resume(); },
  };
}

// ------------------------------------------------------------------ KIA
function causeOfDeath(ctx, mem) {
  const reason = ctx.state.mission?.failReason;
  if (reason && reason !== 'KIA') return { head: 'Mission failed', cause: reason };
  const d = mem.lastDamage;
  const src = d?.source;
  let cause = 'You were killed in action.';
  if (src) {
    const enemy = ctx.state.enemies.find((e) => e.id === src);
    const type = enemy?.type || (ENEMY_NAMES[src] ? src : null);
    if (type) cause = `Killed by a Meridian ${ENEMY_NAMES[type]?.toLowerCase() || type}${enemy?.weaponId ? ', ' + weaponName(enemy.weaponId) : ''}${d.kind === 'headshot' ? '. Headshot' : ''}.`;
    else if (d.kind === 'explosion' || /explo|frag|grenade|barrel/i.test(src)) cause = 'Caught in an explosion.';
    else if (/fall/i.test(src)) cause = 'Died from a fall.';
    else if (/fire|burn/i.test(src)) cause = 'Burned to death.';
  }
  return { head: 'Killed in action', cause };
}

function kia(ui) {
  const ctx = ui.ctx, game = ctx.services.game;
  const { head, cause } = causeOfDeath(ctx, ui.mem);
  const el = h('div', { class: 'bm-screen bm-kia', data: { screen: 'kia' } },
    h('div', { class: 'k', text: ctx.mission ? ctx.mission.title : '' }),
    h('h1', { text: head }),
    h('div', { class: 'cause', text: cause }),
    h('div', { class: 'tip' }, h('b', { text: 'Field note' }), tipText(ctx, Math.floor(Math.random() * TIPS.length))),
    h('div', { class: 'bm-actions' },
      h('button', { class: 'bm-btn is-primary', 'data-default': true, data: { nav: '', action: 'retry' }, on: { click: () => game.restartFromCheckpoint() } }, 'Retry from checkpoint'),
      h('button', { class: 'bm-btn', data: { nav: '', action: 'quit' }, on: { click: () => ui.toMenu('main') } }, 'Quit to menu')),
    hints(ctx, [['Enter', 'Select']]));
  return { el, noBack: true };
}

// ------------------------------------------------------------------ debrief
function debrief(ui) {
  const ctx = ui.ctx, { state, campaign: c } = ctx, game = ctx.services.game;
  const m = ctx.mission;
  const s = { ...state.stats, ...(ui.mem.lastStats || {}) };
  const idx = c.missions.findIndex((x) => x.id === m?.id);
  const nextM = idx >= 0 ? c.missions[idx + 1] : null;
  const final = idx === c.missions.length - 1;
  const acc = s.shotsFired ? Math.round(100 * s.shotsHit / s.shotsFired) + '%' : '--';
  const optional = (state.objectives || []).filter((o) => o.optional);
  const stat = (v, l, i) => h('div', { class: 'bm-stat', style: { animationDelay: `${120 + i * 90}ms` } }, h('div', { class: 'v', text: v }), h('div', { class: 'l', text: l }));
  const tx = h('div', { class: 'bm-tx' });
  const el = h('div', { class: 'bm-screen bm-debrief', data: { screen: 'debrief' } },
    h('div', { class: 'k', text: 'Mission complete' }),
    h('h1', { text: m?.title || '' }),
    h('div', { class: 'meta', text: [m?.location, `Difficulty: ${state.settings.difficulty || 'regular'}`].filter(Boolean).join('  ·  ') }),
    h('div', { class: 'bm-stats' },
      [[formatTime(s.missionTime || state.time.missionTime), 'Time'], [s.kills ?? 0, 'Kills'], [s.headshots ?? 0, 'Headshots'], [acc, 'Accuracy'], [s.deaths ?? 0, 'Deaths'],
        ...(optional.length ? [[`${optional.filter((o) => o.status === 'complete').length}/${optional.length}`, 'Optional']] : [])].map(([v, l], i) => stat(String(v), l, i))),
    m?.outro?.lines?.length ? h('div', {}, h('div', { class: 'bm-tx-head', style: { marginTop: '4vh' } }, h('span', { text: 'After action' }), h('span', {})), tx) : null,
    h('div', { class: 'bm-actions' },
      final
        ? h('button', { class: 'bm-btn is-primary', 'data-default': true, data: { nav: '', action: 'next' }, on: { click: () => game.setMode('credits') } }, 'Epilogue')
        : nextM ? h('button', { class: 'bm-btn is-primary', 'data-default': true, data: { nav: '', action: 'next' }, on: { click: () => game.loadMission(nextM.id) } }, `Next: ${nextM.title}`) : null,
      h('button', { class: 'bm-btn', data: { nav: '', action: 'menu' }, on: { click: () => ui.toMenu('main') } }, 'Main menu')));
  const typer = m?.outro?.lines?.length ? typeLines(ctx, tx, m.outro.lines, { startDelay: 900 }) : null;
  return {
    el, dense: true, noBack: true,
    onKey: (e) => (e.code === 'Space' && typer ? typer.finish() : false),
    dispose: () => typer?.stop(),
  };
}

// ------------------------------------------------------------------ end credits
function endCredits(ui) {
  const ctx = ui.ctx, c = ctx.campaign;
  const lines = (c.epilogue || []).filter((l) => l && l.text);
  const stage = h('div', { class: 'bm-screen bm-epilogue' });
  const el = h('div', { class: 'bm-screen', data: { screen: 'endCredits' } }, stage, hints(ctx, [['Space', 'Continue'], ['Esc', 'Skip']]));
  let i = -1, timer = 0, roll = null, phase = 'epilogue';
  const finish = () => ui.toMenu('main');
  const startRoll = () => {
    phase = 'roll'; clearTimeout(timer);
    const wrap = h('div', { class: 'bm-roll-wrap' });
    const r = buildRoll(c, { endLine: 'Thank you for playing.' });
    wrap.appendChild(r);
    stage.replaceChildren(wrap);
    stage.className = 'bm-screen';
    requestAnimationFrame(() => { roll = runRoll(wrap, r, finish); });
  };
  const nextLine = () => {
    clearTimeout(timer);
    i++;
    if (i >= lines.length) { startRoll(); return; }
    const l = lines[i], sp = speaker(ctx, l.speaker);
    const row = h('div', { class: 'bm-epi-line bm-fade' }, l.speaker ? h('div', { class: 's', style: { color: sp.color }, text: sp.name }) : null, h('div', { class: 't', text: l.text }));
    stage.replaceChildren(row);
    try { if (ctx.state.settings.voiceOver !== false) ctx.services.audio?.speak?.(l.speaker, l.text); } catch { /* optional */ }
    const dur = l.duration || Math.max(3.2, Math.min(9, 1.6 + 0.06 * l.text.length));
    timer = setTimeout(nextLine, dur * 1000);
  };
  timer = setTimeout(() => (lines.length ? nextLine() : startRoll()), 600);
  return {
    el, dense: true,
    onKey: (e) => {
      if (e.repeat) return true;
      if (e.code === 'Space' || e.code === 'Enter') { if (phase === 'epilogue') nextLine(); else roll?.setFast(true); return true; }
      return false;
    },
    onBack: () => { if (phase === 'epilogue') startRoll(); else finish(); },
    dispose: () => { clearTimeout(timer); roll?.stop(); },
  };
}

export const MISSION_SCREENS = { briefing, pause, transcript, kia, debrief, endCredits };
