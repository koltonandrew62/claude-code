// Leaderboards + achievements screens (B2). View-only; called from the menus (A3).
// Signatures are contractual:
//   openLeaderboards(ctx, container, { onClose }) -> { close, refresh }
//   openAchievements(ctx, container, { onClose }) -> { close, refresh }
// Both render into `container` (replacing its content), clean up their listeners on
// close, and never throw if services are missing.

const DIFFICULTIES = [
  ['recruit', 'Recruit'],
  ['regular', 'Regular'],
  ['hardened', 'Hardened'],
  ['veteran', 'Veteran'],
];

const CATEGORY_LABELS = { campaign: 'Campaign', combat: 'Combat', mastery: 'Mastery' };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = (n) => String(n).padStart(2, '0');

export function formatTime(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '--';
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const tenth = Math.floor((rest - whole) * 10);
  return `${m}:${pad2(whole)}.${tenth}`;
}

export function formatAccuracy(a) {
  const v = Number(a);
  if (!Number.isFinite(v)) return '--';
  return `${Math.round((v > 1 ? v / 100 : v) * 100)}%`;
}

function formatDate(ms) {
  try {
    if (!ms) return '';
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch { return ''; }
}

function sfx(ctx, name) {
  try { ctx?.services?.audio?.play?.(name, { volume: 0.6 }); } catch {}
}

/** Shared shell: header, body slot, footer with Back. Handles Esc + cleanup. */
function mountShell(ctx, container, { kind, title, onClose }) {
  const cleanups = [];
  const root = document.createElement('section');
  root.className = `bm-net bm-net--${kind}`;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', title);
  root.innerHTML = `
    <header class="bm-net__head">
      <div class="bm-net__heading">
        <span class="bm-net__kicker">Service record</span>
        <h2 class="bm-net__title">${esc(title)}</h2>
      </div>
      <div class="bm-net__headside" data-headside></div>
    </header>
    <div class="bm-net__content" data-content></div>
    <footer class="bm-net__foot">
      <button type="button" class="bm-net__btn bm-net__btn--back" data-close>Back</button>
      <span class="bm-net__hint"><kbd>Esc</kbd> to return</span>
    </footer>`;
  try { container.innerHTML = ''; } catch {}
  container.appendChild(root);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const fn of cleanups.splice(0)) { try { fn(); } catch {} }
    try { root.remove(); } catch {}
    sfx(ctx, 'ui_back');
    try { onClose?.(); } catch (err) { console.error('[netScreens] onClose threw', err); }
  };

  root.querySelector('[data-close]').addEventListener('click', close);
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  cleanups.push(() => document.removeEventListener('keydown', onKey, true));

  // hover / confirm sounds for every control in the screen
  const onOver = (e) => { if (e.target?.closest?.('button:not([disabled])')) sfx(ctx, 'ui_hover'); };
  root.addEventListener('pointerover', onOver);

  const on = (type, fn) => {
    const off = ctx?.events?.on?.(type, fn);
    if (typeof off === 'function') cleanups.push(off);
  };

  const raf = globalThis.requestAnimationFrame;
  if (raf) raf(() => root.classList.add('is-in')); else root.classList.add('is-in');
  root.tabIndex = -1;
  try { root.focus({ preventScroll: true }); } catch {}

  return {
    root,
    content: root.querySelector('[data-content]'),
    headside: root.querySelector('[data-headside]'),
    close, on,
    isClosed: () => closed,
    addCleanup: (fn) => cleanups.push(fn),
  };
}

// ---------------------------------------------------------------------------
// Leaderboards
// ---------------------------------------------------------------------------

export function openLeaderboards(ctx, container, { onClose, missionId, difficulty } = {}) {
  const shell = mountShell(ctx, container, { kind: 'boards', title: 'Leaderboards', onClose });
  const backend = () => ctx?.services?.backend || null;
  const missions = (ctx?.campaign?.missions || []).filter((m) => m && m.id);
  const completed = ctx?.state?.progress?.completed || {};

  let sel = {
    mission: missionId || ctx?.mission?.id || [...missions].reverse().find((m) => completed[m.id])?.id || missions[0]?.id || null,
    difficulty: difficulty || ctx?.state?.settings?.difficulty || 'regular',
  };
  if (!DIFFICULTIES.some(([id]) => id === sel.difficulty)) sel.difficulty = 'regular';
  let requestSeq = 0;

  shell.content.innerHTML = `
    <div class="bm-net__notice" data-notice hidden></div>
    <div class="bm-boards">
      <nav class="bm-boards__missions" aria-label="Mission" data-missions>
        ${missions.map((m, i) => `
          <button type="button" class="bm-boards__mission" data-mission="${esc(m.id)}">
            <span class="bm-boards__num">${pad2(i + 1)}</span>
            <span class="bm-boards__mname">${esc(m.title || m.id)}</span>
            ${completed[m.id] ? `<span class="bm-boards__pb" title="Your best on this device">${esc(formatTime(completed[m.id].time))}</span>` : ''}
          </button>`).join('')}
      </nav>
      <div class="bm-boards__main">
        <div class="bm-boards__bar">
          <div class="bm-boards__label">
            <h3 class="bm-boards__title" data-title></h3>
            <span class="bm-boards__sub" data-sub></span>
          </div>
          <div class="bm-net__seg" role="radiogroup" aria-label="Difficulty" data-diffs>
            ${DIFFICULTIES.map(([id, label]) => `<button type="button" role="radio" class="bm-net__segbtn" data-diff="${id}">${label}</button>`).join('')}
          </div>
        </div>
        <div class="bm-boards__tablewrap">
          <table class="bm-boards__table">
            <thead><tr>
              <th class="c-rank" scope="col">#</th>
              <th class="c-name" scope="col">Callsign</th>
              <th class="c-num" scope="col">Time</th>
              <th class="c-num" scope="col">Kills</th>
              <th class="c-num" scope="col">Headshots</th>
              <th class="c-num" scope="col">Accuracy</th>
              <th class="c-num" scope="col">Deaths</th>
            </tr></thead>
            <tbody data-rows></tbody>
          </table>
          <p class="bm-boards__empty" data-empty hidden></p>
        </div>
      </div>
    </div>`;

  const $ = (q) => shell.content.querySelector(q);
  const status = document.createElement('div');
  status.className = 'bm-net__status';
  shell.headside.appendChild(status);

  function renderStatus() {
    const b = backend();
    const online = !!b?.online;
    const configured = b ? b.configured !== false : false;
    status.className = `bm-net__status ${online ? 'is-online' : 'is-offline'}`;
    status.innerHTML = `<span class="bm-net__dot"></span>${online ? 'Connected' : configured ? 'Offline' : 'Local only'}`;
  }

  function setNotice(text) {
    const n = $('[data-notice]');
    n.hidden = !text;
    n.textContent = text || '';
  }

  function renderSelection() {
    shell.content.querySelectorAll('[data-mission]').forEach((b) => {
      const on = b.dataset.mission === sel.mission;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
    });
    shell.content.querySelectorAll('[data-diff]').forEach((b) => {
      const on = b.dataset.diff === sel.difficulty;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const idx = missions.findIndex((m) => m.id === sel.mission);
    const m = missions[idx];
    $('[data-title]').textContent = m ? m.title || m.id : 'No missions';
    const where = m ? [m.location && m.location !== m.levelId ? m.location : ctx?.levels?.[m.levelId]?.name, m.dateline && !/stub/i.test(m.dateline) ? m.dateline : null].filter(Boolean).join(' / ') : '';
    $('[data-sub]').textContent = m ? `Mission ${pad2(idx + 1)}${where ? ` / ${where}` : ''}` : '';
  }

  function renderRows(entries, source) {
    const rows = $('[data-rows]');
    const empty = $('[data-empty]');
    const myCallsign = backend()?.callsign;
    const list = Array.isArray(entries) ? entries.slice(0, 50) : [];
    rows.innerHTML = list.map((e, i) => {
      const mine = source === 'local' || e.mine || (myCallsign && e.callsign === myCallsign);
      const rank = Number.isFinite(Number(e.rank)) ? Number(e.rank) : i + 1;
      const name = source === 'local' ? (formatDate(e.ts) || e.callsign || 'This device') : (e.callsign || e.name || 'Unknown');
      return `<tr class="${mine ? 'is-mine' : ''}${rank <= 3 ? ` is-top is-top${rank}` : ''}">
        <td class="c-rank">${pad2(rank)}</td>
        <td class="c-name">${esc(name)}</td>
        <td class="c-num c-time">${esc(formatTime(e.time))}</td>
        <td class="c-num">${esc(e.kills ?? '--')}</td>
        <td class="c-num">${esc(e.headshots ?? '--')}</td>
        <td class="c-num">${esc(formatAccuracy(e.accuracy))}</td>
        <td class="c-num">${esc(e.deaths ?? '--')}</td>
      </tr>`;
    }).join('');
    const diffLabel = DIFFICULTIES.find(([id]) => id === sel.difficulty)?.[1] || sel.difficulty;
    empty.hidden = list.length > 0;
    empty.textContent = source === 'local'
      ? `No runs on ${diffLabel} yet. Finish this mission to set a personal best.`
      : `No one has cleared this mission on ${diffLabel} yet.`;
    shell.root.querySelector('.bm-boards__table thead th.c-name').textContent = source === 'local' ? 'Date' : 'Callsign';
  }

  async function refresh() {
    renderSelection();
    renderStatus();
    const seq = ++requestSeq;
    const b = backend();
    shell.root.classList.add('is-loading');
    let res = { source: 'local', entries: [] };
    try {
      if (b?.leaderboard) res = (await b.leaderboard(sel.mission, sel.difficulty)) || res;
      else if (b?.getLeaderboard) {
        const entries = await b.getLeaderboard(sel.mission, sel.difficulty);
        res = { source: b.online ? 'online' : 'local', entries: Array.isArray(entries) ? entries : [] };
      }
    } catch {}
    if (seq !== requestSeq || shell.isClosed()) return;
    shell.root.classList.remove('is-loading');
    renderStatus();
    if (res.source === 'local') {
      const configured = b ? b.configured !== false : false;
      const queued = b?.queueLength?.() || 0;
      setNotice(!configured
        ? 'No leaderboard server connected. Showing personal bests from this device.'
        : `Leaderboard server unreachable. Showing personal bests from this device.${queued ? ` ${queued} ${queued === 1 ? 'result is' : 'results are'} queued and will upload when the connection returns.` : ''}`);
    } else setNotice('');
    renderRows(res.entries, res.source);
  }

  shell.content.querySelector('[data-missions]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mission]');
    if (!btn || btn.dataset.mission === sel.mission) return;
    sfx(ctx, 'ui_confirm');
    sel = { ...sel, mission: btn.dataset.mission };
    refresh();
  });
  shell.content.querySelector('[data-diffs]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-diff]');
    if (!btn || btn.dataset.diff === sel.difficulty) return;
    sfx(ctx, 'ui_confirm');
    sel = { ...sel, difficulty: btn.dataset.diff };
    refresh();
  });
  // arrow keys step through missions; [ and ] through difficulty
  const onKey = (e) => {
    if (e.defaultPrevented) return;
    const step = (arr, cur, d) => arr[(arr.indexOf(cur) + d + arr.length) % arr.length];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!missions.length) return;
      e.preventDefault();
      sel = { ...sel, mission: step(missions.map((m) => m.id), sel.mission, e.key === 'ArrowDown' ? 1 : -1) };
      sfx(ctx, 'ui_hover'); refresh();
      shell.content.querySelector(`[data-mission="${globalThis.CSS?.escape ? globalThis.CSS.escape(sel.mission) : sel.mission}"]`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === '[' || e.key === ']') {
      e.preventDefault();
      sel = { ...sel, difficulty: step(DIFFICULTIES.map(([id]) => id), sel.difficulty, e.key === 'ArrowRight' || e.key === ']' ? 1 : -1) };
      sfx(ctx, 'ui_hover'); refresh();
    }
  };
  document.addEventListener('keydown', onKey);
  shell.addCleanup(() => document.removeEventListener('keydown', onKey));
  shell.on('backend:status', () => { if (!shell.isClosed()) refresh(); });

  refresh();
  return { close: shell.close, refresh, get selection() { return { ...sel }; } };
}

// ---------------------------------------------------------------------------
// Achievements
// ---------------------------------------------------------------------------

export function openAchievements(ctx, container, { onClose } = {}) {
  const shell = mountShell(ctx, container, { kind: 'ach', title: 'Achievements', onClose });
  let filter = 'all';

  const summary = document.createElement('div');
  summary.className = 'bm-ach-summary';
  shell.headside.appendChild(summary);

  shell.content.innerHTML = `
    <div class="bm-ach-tools">
      <div class="bm-net__seg" role="radiogroup" aria-label="Filter" data-filter>
        <button type="button" role="radio" class="bm-net__segbtn" data-f="all">All</button>
        <button type="button" role="radio" class="bm-net__segbtn" data-f="unlocked">Unlocked</button>
        <button type="button" role="radio" class="bm-net__segbtn" data-f="locked">Locked</button>
      </div>
    </div>
    <div class="bm-ach-groups" data-groups></div>`;

  const list = () => {
    try { const l = ctx?.services?.achievements?.list?.(); return Array.isArray(l) ? l : []; } catch { return []; }
  };

  const missionIndex = new Map((ctx?.campaign?.missions || []).map((m, i) => [m.id, i + 1]));

  function card(a, fresh) {
    const n = a.missionId ? missionIndex.get(a.missionId) : null;
    const hasProgress = typeof a.target === 'number' && a.target > 1;
    const pct = Math.round(Math.max(0, Math.min(1, a.progress ?? (a.unlocked ? 1 : 0))) * 100);
    const meta = a.unlocked
      ? `<span class="bm-ach__date">Unlocked${a.unlockedAt ? ` ${esc(formatDate(a.unlockedAt))}` : ''}</span>`
      : hasProgress
        ? `<span class="bm-ach__count">${esc(a.count ?? 0)} / ${esc(a.target)}</span>`
        : '<span class="bm-ach__date">Locked</span>';
    return `<li class="bm-ach ${a.unlocked ? 'is-unlocked' : 'is-locked'}${fresh ? ' is-fresh' : ''}" data-id="${esc(a.id)}">
      <div class="bm-ach__mark bm-ach__mark--${esc(a.category || 'mastery')}" aria-hidden="true">${n ? `<span>${pad2(n)}</span>` : '<i></i>'}</div>
      <div class="bm-ach__body">
        <h4 class="bm-ach__title">${esc(a.title)}</h4>
        <p class="bm-ach__desc">${esc(a.description)}</p>
        <div class="bm-ach__meta">
          ${hasProgress && !a.unlocked ? `<div class="bm-ach__bar" role="progressbar" aria-valuemin="0" aria-valuemax="${esc(a.target)}" aria-valuenow="${esc(a.count ?? 0)}"><span style="width:${pct}%"></span></div>` : ''}
          ${meta}
        </div>
      </div>
    </li>`;
  }

  function render(freshId) {
    const all = list();
    const got = all.filter((a) => a.unlocked).length;
    const pct = all.length ? Math.round((got / all.length) * 100) : 0;
    summary.innerHTML = `
      <div class="bm-ach-summary__nums"><strong>${got}</strong><span>of ${all.length} unlocked</span></div>
      <div class="bm-ach-summary__bar"><span style="width:${pct}%"></span></div>`;
    shell.content.querySelectorAll('[data-f]').forEach((b) => {
      const on = b.dataset.f === filter;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const shown = all.filter((a) => filter === 'all' || (filter === 'unlocked' ? a.unlocked : !a.unlocked));
    const order = ['campaign', 'combat', 'mastery'];
    const cats = [...new Set([...order, ...shown.map((a) => a.category || 'mastery')])];
    const groups = $groups();
    if (!all.length) {
      groups.innerHTML = '<p class="bm-ach-empty">Achievement records are unavailable right now.</p>';
      return;
    }
    if (!shown.length) {
      groups.innerHTML = `<p class="bm-ach-empty">${filter === 'unlocked' ? 'Nothing unlocked yet. The first one is in Port Varna-Kel.' : 'Every achievement is unlocked. Nothing left to prove.'}</p>`;
      return;
    }
    groups.innerHTML = cats.map((c) => {
      const items = shown.filter((a) => (a.category || 'mastery') === c);
      if (!items.length) return '';
      const inCat = all.filter((a) => (a.category || 'mastery') === c);
      return `<section class="bm-ach-group">
        <h3 class="bm-ach-group__title">${esc(CATEGORY_LABELS[c] || c)}<span>${inCat.filter((a) => a.unlocked).length} / ${inCat.length}</span></h3>
        <ul class="bm-ach-grid">${items.map((a) => card(a, a.id === freshId)).join('')}</ul>
      </section>`;
    }).join('');
  }
  const $groups = () => shell.content.querySelector('[data-groups]');

  shell.content.querySelector('[data-filter]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-f]');
    if (!btn || btn.dataset.f === filter) return;
    sfx(ctx, 'ui_confirm');
    filter = btn.dataset.f;
    render();
  });
  shell.on('achievement:unlocked', (p) => { if (!shell.isClosed()) render(p?.id); });

  render();
  return { close: shell.close, refresh: () => render() };
}
