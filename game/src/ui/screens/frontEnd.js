// Front-end screens (A3): studio splash, title, main menu, campaign select, codex, credits.
// Each screen factory: (ui, data) => { el, focus?, onBack?, onKey?, tick?, dispose?, dense?, noBack? }
import { h, keyLabel, missionNumber, actTitle, splitAct, isUnlocked, nextMission, formatTime, actParts } from './common.js';

const studioName = (c) => c.studio || 'Greywake Studios';

export function wordmark(campaign, small = false) {
  const words = String(campaign.title || 'BLACK MERIDIAN').trim().split(/\s+/);
  const first = words.length > 1 ? words.shift() : '';
  return h('div', { class: 'bm-wordmark' + (small ? ' is-small' : ''), role: 'img', 'aria-label': campaign.title },
    first ? h('div', { class: 'w1', text: first.toUpperCase() }) : null,
    h('div', { class: 'w2', text: words.join(' ').toUpperCase() }),
    h('div', { class: 'rule' }, h('b')));
}

export function hints(ctx, list) {
  return h('div', { class: 'bm-hints' }, list.map(([key, label]) => h('span', {}, h('kbd', { class: 'bm-key', text: key }), label)));
}

const backButton = (ui, label = 'Back') => h('button', { class: 'bm-back', data: { nav: '', action: 'back' }, on: { click: () => { ui.back(); } } }, h('kbd', { class: 'bm-key', text: 'Esc' }), label);

// ------------------------------------------------------------------ splash
function splash(ui) {
  const c = ui.ctx.campaign;
  const name = studioName(c).trim();
  const parts = name.split(/\s+/);
  const sub = parts.length > 1 && /^(studios?|games|interactive|entertainment)$/i.test(parts[parts.length - 1]) ? parts.pop() : '';
  const el = h('div', { class: 'bm-screen bm-splash', data: { screen: 'splash' } },
    h('div', { class: 'bm-studio' }, h('div', { class: 'bm-studio-mark' }), h('div', { class: 'bm-studio-name', text: parts.join(' ') }), sub ? h('div', { class: 'bm-studio-sub', text: sub }) : null));
  let done = false;
  const next = () => { if (done) return; done = true; ui.go('title', null, { push: false }); };
  const timer = setTimeout(next, 2500);
  el.addEventListener('pointerdown', next);
  return { el, onKey: (e) => { if (/^F\d+$/.test(e.code)) return false; if (!e.repeat) next(); return true; }, dispose: () => clearTimeout(timer), noBack: true, transient: true };
}

// ------------------------------------------------------------------ title
function title(ui) {
  const ctx = ui.ctx, c = ctx.campaign;
  const t0 = performance.now();
  let done = false;
  const next = () => { if (done || performance.now() - t0 < 350) return; done = true; ctx.services.audio?.unlock?.(); ui.sfx('ui_confirm'); ui.go('main', null, { push: false }); };
  const el = h('div', { class: 'bm-screen bm-title bm-fade', data: { screen: 'title' } },
    wordmark(c),
    h('div', { class: 'bm-tagline', text: c.tagline || '' }),
    h('div', { class: 'bm-press', text: 'Press any key' }),
    h('div', { class: 'bm-corner bl', text: `${studioName(c)}  ·  ${new Date().getFullYear()}` }),
    h('div', { class: 'bm-corner br', text: ctx.services.backend?.online ? 'Network: online' : 'Network: offline' }));
  el.addEventListener('pointerdown', next);
  return { el, onKey: (e) => { if (/^F\d+$/.test(e.code)) return false; if (!e.repeat && !['ShiftLeft', 'ShiftRight', 'ControlLeft', 'AltLeft', 'MetaLeft'].includes(e.code)) next(); return true; }, noBack: true, transient: true };
}

// ------------------------------------------------------------------ main menu
function main(ui) {
  const ctx = ui.ctx, { state, campaign } = ctx, game = ctx.services.game;
  const ms = campaign.missions;
  const next = nextMission(state, campaign);
  const anyProgress = Object.keys(state.progress?.completed || {}).length > 0;
  const allDone = ms.every((m) => state.progress?.completed?.[m.id]);
  const feature = h('div', { class: 'bm-feature' });
  const describe = (k, t, m, bar) => feature.replaceChildren(h('div', { class: 'k', text: k }), h('div', { class: 't', text: t }), m ? h('div', { class: 'm', text: m }) : null, bar || null);
  const progressBar = () => h('div', { class: 'bar' }, ms.map((m) => h('i', { class: state.progress?.completed?.[m.id] ? 'is-done' : m === next && !allDone ? 'is-next' : '' })));
  const showNext = () => describe(`${splitAct(actTitle(campaign, next.act)).num}  ·  Mission ${missionNumber(campaign, next.id)}`, next.title, [next.location, next.dateline].filter(Boolean).join('  ·  '), progressBar());
  const completed = Object.keys(state.progress?.completed || {}).length;
  const codexOpen = (campaign.codex || []).filter((e) => state.debug?.unlockAll || state.progress?.completed?.[e.unlockAfter]).length;
  const items = [
    ['continue', anyProgress ? 'Continue' : 'Start campaign', `Mission ${missionNumber(campaign, next.id)}`, () => game.loadMission(next.id), showNext],
    ['campaign', 'Campaign', null, () => ui.go('campaign'), () => describe('Mission select', `${completed} of ${ms.length} complete`, 'Replay any mission you have reached. Records are kept per difficulty.', progressBar())],
    ['codex', 'Codex', null, () => ui.go('codex'), () => describe('Intelligence', `${codexOpen} of ${(campaign.codex || []).length} files`, 'Recovered documents, dossiers and field reports. New files open as the operation progresses.')],
    'sep',
    ['settings', 'Settings', null, () => ui.go('settings'), () => describe('Options', 'Settings', 'Controls, graphics, audio, subtitles and accessibility.')],
    ['leaderboards', 'Leaderboards', null, () => ui.go('leaderboards'), () => describe('Records', 'Leaderboards', ctx.services.backend?.online ? 'Mission times and accuracy from every operator.' : 'Offline. Your local records are shown until a connection is available.')],
    ['achievements', 'Achievements', null, () => ui.go('achievements'), () => { const l = safeList(ctx); describe('Service record', 'Achievements', l ? `${l.filter((a) => a.unlocked).length} of ${l.length} unlocked` : 'Commendations earned in the field.'); }],
    ['credits', 'Credits', null, () => ui.go('credits'), () => describe(studioName(campaign), 'Credits', 'The people who made this.')],
  ];
  const menu = h('div', { class: 'bm-menu', role: 'menu' }, items.map((it) => it === 'sep' ? h('div', { class: 'bm-menu-sep' }) :
    h('button', { class: 'bm-item', role: 'menuitem', data: { nav: '', action: it[0] }, ...(it[0] === 'continue' ? { 'data-default': true } : {}),
      on: { click: it[3], focus: it[4] } }, it[1], it[2] ? h('span', { class: 'sub', text: it[2] }) : null)));
  showNext();
  const el = h('div', { class: 'bm-screen bm-main', data: { screen: 'main' } },
    wordmark(campaign, true), menu, feature,
    h('div', { class: 'bm-corner bl', text: `${studioName(campaign)}  ·  ${ctx.services.backend?.online ? 'Online' : 'Offline'}` }),
    hints(ctx, [['Enter', 'Select'], ['Esc', 'Back']]));
  return { el, onBack: () => ui.go('title', null, { push: false }) };
}

function safeList(ctx) { try { return ctx.services.achievements?.list?.() || null; } catch { return null; } }

// ------------------------------------------------------------------ campaign
function campaign(ui) {
  const ctx = ui.ctx, { state } = ctx, c = ctx.campaign;
  const next = nextMission(state, c);
  const acts = (c.acts && c.acts.length ? c.acts : [...new Set(c.missions.map((m) => m.act))].map((id) => ({ id, title: `Act ${id}` })));
  let firstOpen = null;
  const rows = acts.map((act) => {
    const ms = c.missions.filter((m) => m.act === act.id);
    if (!ms.length) return null;
    const { num, name } = actParts(act);
    return h('div', { class: 'bm-act' },
      h('div', { class: 'bm-act-label' }, h('div', { class: 'n', text: num }), h('div', { class: 't', text: name || act.title })),
      h('div', { class: 'bm-cards' }, ms.map((m) => {
        const open = isUnlocked(state, c, m.id);
        const rec = state.progress?.completed?.[m.id];
        const status = rec ? 'Complete' : open ? (m === next ? 'Next' : 'Available') : 'Locked';
        const card = h('button', { class: 'bm-card', disabled: !open, data: { nav: '', action: 'mission', mission: m.id }, 'aria-label': `${m.title}, ${status}`, on: { click: () => ctx.services.game.loadMission(m.id) } },
          h('div', { class: 'num' }, h('span', { text: missionNumber(c, m.id) }), h('span', { class: 'st' + (rec ? ' done' : m === next && open ? ' next' : ''), text: rec ? `Complete  ${formatTime(rec.time)}` : status })),
          h('div', { class: 'ttl', text: open ? m.title : 'Classified' }),
          h('div', { class: 'loc', text: open ? (m.location || '') : 'Complete the previous mission' }),
          h('div', { class: 'dl', text: open ? (m.dateline || '') : '' }));
        if (open && m === next) firstOpen = card;
        return card;
      })));
  });
  const el = h('div', { class: 'bm-screen bm-page', data: { screen: 'campaign' } },
    h('div', { class: 'bm-page-head' }, h('h1', { text: 'Campaign' }), h('div', { class: 'crumb', text: 'Operation ' + String(c.title || '').split(' ').pop() }), h('div', { class: 'aside', text: `Difficulty: ${state.settings.difficulty || 'regular'}` })),
    h('div', { class: 'bm-acts' }, rows),
    backButton(ui), hints(ctx, [['Enter', 'Deploy to briefing'], ['Esc', 'Back']]));
  return { el, dense: true, focus: () => (firstOpen || el.querySelector('[data-nav]:not(:disabled)'))?.focus() };
}

// ------------------------------------------------------------------ codex
function codex(ui) {
  const ctx = ui.ctx, { state } = ctx, c = ctx.campaign;
  const entries = c.codex || [];
  const body = h('div', { class: 'bm-codex-body' });
  const missionTitle = (id) => c.missions.find((m) => m.id === id)?.title || 'a later mission';
  const open = (e) => state.debug?.unlockAll || !e.unlockAfter || !!state.progress?.completed?.[e.unlockAfter];
  const showEntry = (e, btn) => {
    list.querySelectorAll('.is-active').forEach((b) => b.classList.remove('is-active'));
    btn?.classList.add('is-active');
    const paras = String(e.text || '').split(/\n\s*\n/);
    body.replaceChildren(h('div', { class: 'k', text: e.category || `Recovered after ${missionTitle(e.unlockAfter)}` }), h('h2', { text: e.title }), paras.map((p) => h('p', { text: p })));
  };
  const list = h('div', { class: 'bm-codex-list' });
  let first = null;
  for (const e of entries) {
    const ok = open(e);
    const b = h('button', { disabled: !ok, data: { nav: '', action: 'codex-entry', entry: e.id }, on: { click: () => showEntry(e, b), focus: () => ok && showEntry(e, b) } }, ok ? e.title : `Classified  ·  ${missionTitle(e.unlockAfter)}`);
    list.appendChild(b);
    if (ok && !first) first = [e, b];
  }
  if (first) showEntry(...first);
  else body.replaceChildren(h('div', { class: 'k', text: 'No files' }), h('h2', { text: 'Nothing recovered yet' }), h('p', { text: 'Intelligence files open as you complete missions.' }));
  const el = h('div', { class: 'bm-screen bm-page', data: { screen: 'codex' } },
    h('div', { class: 'bm-page-head' }, h('h1', { text: 'Codex' }), h('div', { class: 'aside', text: `${entries.filter(open).length} / ${entries.length} files` })),
    h('div', { class: 'bm-codex' }, list, body),
    backButton(ui), hints(ctx, [['Up/Down', 'Browse'], ['Esc', 'Back']]));
  return { el, dense: true };
}

// ------------------------------------------------------------------ credits
/** Normalise META.credits (strings, '# Heading' strings, or {heading|role|title, names|lines}) into DOM. */
export function buildRoll(campaign, { endLine } = {}) {
  const roll = h('div', { class: 'bm-roll' }, wordmark(campaign));
  const add = (cls, text) => roll.appendChild(h('div', { class: cls, text }));
  const credits = Array.isArray(campaign.credits) ? campaign.credits : [];
  let i = 0;
  for (const item of credits) {
    if (i++ === 0 && typeof item === 'string' && item.toUpperCase() === String(campaign.title).toUpperCase()) continue;
    if (item === '' || item === null) { roll.appendChild(h('div', { class: 'sp' })); continue; }
    if (typeof item === 'string') {
      if (item.startsWith('#')) add('h', item.replace(/^#+\s*/, ''));
      else if (/:$/.test(item)) add('h', item.slice(0, -1));
      else if (item.includes(' — ') || item.includes(' - ')) { const [r, n] = item.split(/ [—-] /); add('h', r); add('n', n); }
      else add('n', item);
      continue;
    }
    const head = item.heading || item.role || item.title || item.section;
    if (head) add('h', head);
    for (const n of [].concat(item.names || item.lines || item.entries || item.name || [])) add('n', typeof n === 'string' ? n : (n.name || ''));
  }
  add('h', studioName(campaign));
  if (endLine) roll.appendChild(h('div', { class: 'end', text: endLine }));
  return roll;
}

/** Scrolls a roll from below the screen to past the top; calls onEnd. */
export function runRoll(wrap, roll, onEnd, speed = 46) {
  let y = 0, raf = 0, last = performance.now(), fast = false, ended = false;
  const step = (t) => {
    const dt = Math.min(0.1, (t - last) / 1000); last = t;
    y += speed * (fast ? 6 : 1) * dt;
    roll.style.transform = `translateY(${-y}px)`;
    if (y > wrap.clientHeight + roll.offsetHeight) { if (!ended) { ended = true; onEnd?.(); } return; }
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return { stop: () => cancelAnimationFrame(raf), setFast: (v) => { fast = v; } };
}

function credits(ui) {
  const c = ui.ctx.campaign;
  const wrap = h('div', { class: 'bm-roll-wrap' });
  const roll = buildRoll(c);
  wrap.appendChild(roll);
  const el = h('div', { class: 'bm-screen', data: { screen: 'credits' } }, wrap, backButton(ui), hints(ui.ctx, [['Space', 'Faster'], ['Esc', 'Back']]));
  let r = null;
  requestAnimationFrame(() => { r = runRoll(wrap, roll, () => ui.back()); });
  return {
    el, dense: true,
    onKey: (e) => { if (e.code === 'Space') { r?.setFast(true); return true; } return false; },
    dispose: () => r?.stop(),
    tick: () => {},
  };
}

export const FRONT_END_SCREENS = { splash, title, main, campaign, codex, credits };
