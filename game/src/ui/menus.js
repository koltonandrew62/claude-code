// Front end (A3): studio splash, title, main menu, campaign select, codex, credits,
// briefing, pause, KIA, debrief and end credits. Reacts to state.mode; screens live in
// ./screens/*. Registers ctx.services.ui.showScreen(name, data).
import { openSettings } from './settingsMenu.js';
import { openLeaderboards, openAchievements } from './netScreens.js';
import { h } from './screens/common.js';
import { FRONT_END_SCREENS } from './screens/frontEnd.js';
import { MISSION_SCREENS } from './screens/missionScreens.js';

const MODE_SCREEN = { briefing: 'briefing', paused: 'pause', dead: 'kia', debrief: 'debrief', credits: 'endCredits' };
const HIDDEN_MODES = new Set(['playing', 'cutscene']);

export function createMenuSystem() {
  let ctx, root, host;
  let cur = null;             // { name, data, api }
  let stack = [];             // previous screens within the current mode
  let lastMode = null, booted = false, escArmed = false, returnTo = null;
  const mem = { lastDamage: null, lastStats: null };

  const foreign = (name, fn) => (ui) => {
    const el = h('div', { class: 'bm-screen bm-panel-host', data: { screen: name } });
    queueMicrotask(() => {
      try { fn(ctx, el, { onClose: () => ui.back() }); } catch (err) {
        console.error(`[menus] ${name} screen failed`, err);
        el.replaceChildren(h('div', { class: 'bm-page' }, h('div', { class: 'bm-page-head' }, h('h1', { text: name })), h('p', { text: 'This screen is unavailable right now.' })),
          h('button', { class: 'bm-back', data: { nav: '', action: 'back' }, on: { click: () => ui.back() } }, 'Back'));
      }
    });
    return { el, foreign: true, dense: true };
  };

  const SCREENS = {
    ...FRONT_END_SCREENS,
    ...MISSION_SCREENS,
    settings: foreign('settings', openSettings),
    leaderboards: foreign('leaderboards', openLeaderboards),
    achievements: foreign('achievements', openAchievements),
  };

  const sfx = (name) => { try { ctx.services.audio?.play?.(name); } catch { /* audio optional */ } };

  const ui = {
    get ctx() { return ctx; },
    mem,
    sfx,
    go: (name, data, opts) => show(name, data, opts),
    back() {
      if (cur?.api?.onBack) { cur.api.onBack(); return; }
      if (stack.length) { const prev = stack.pop(); show(prev.name, prev.data, { push: false }); }
    },
    /** Leave the briefing to the campaign screen (menu mode). */
    toMenu(screen = 'main') { returnTo = screen; ctx.services.game.setMode('menu'); },
    focusFirst() { focusFirst(); },
  };

  function show(name, data = null, { push = true } = {}) {
    const make = SCREENS[name];
    if (!make) { console.warn(`[menus] unknown screen "${name}"`); return; }
    if (cur) {
      try { cur.api.dispose?.(); } catch (err) { console.error(err); }
      if (push && !cur.api.transient) stack.push({ name: cur.name, data: cur.data });
    }
    escArmed = false;
    const api = make(ui, data) || {};
    cur = { name, data, api };
    host.replaceChildren(api.el);
    root.dataset.screen = name;
    root.classList.toggle('is-dense', !!api.dense);
    root.classList.toggle('is-kia', name === 'kia');
    root.classList.remove('is-hidden');
    if (!api.foreign) {
      // focus now so a key pressed before the next frame (loading hitch) still lands on the
      // default item; retry after layout in case the screen was not focusable yet
      const focusNow = () => { if (cur?.api !== api) return; if (api.focus) api.focus(); else focusFirst(); };
      try { focusNow(); } catch { /* not laid out yet */ }
      requestAnimationFrame(() => { if (cur?.api === api && !host.contains(document.activeElement)) focusNow(); });
    }
  }

  function navItems() { return [...host.querySelectorAll('[data-nav]')].filter((b) => !b.disabled && b.offsetParent !== null); }
  function focusFirst() { const first = host.querySelector('[data-default]:not(:disabled)') || navItems()[0]; first?.focus({ preventScroll: true }); }

  function moveFocus(dx, dy) {
    const items = navItems();
    if (!items.length) return;
    const a = document.activeElement;
    if (!items.includes(a)) { focusFirst(); return; }
    const ra = a.getBoundingClientRect(), ax = ra.left + ra.width / 2, ay = ra.top + ra.height / 2;
    let best = null, bestScore = Infinity;
    for (const b of items) {
      if (b === a) continue;
      const rb = b.getBoundingClientRect(), bx = rb.left + rb.width / 2, by = rb.top + rb.height / 2;
      const along = (bx - ax) * dx + (by - ay) * dy;
      if (along <= 2) continue;
      const across = Math.abs((bx - ax) * dy) + Math.abs((by - ay) * dx);
      const score = along + across * 2.5;
      if (score < bestScore) { bestScore = score; best = b; }
    }
    if (!best && dy) {
      // wrap vertically in simple lists
      const sorted = items.slice().sort((p, q) => p.getBoundingClientRect().top - q.getBoundingClientRect().top);
      best = dy > 0 ? sorted[0] : sorted[sorted.length - 1];
      if (best === a) best = null;
    }
    best?.focus({ preventScroll: false });
  }

  function visible() { return root && !root.classList.contains('is-hidden'); }

  function onKeyDown(e) {
    if (!visible() || !cur) return;
    if (cur.api.onKey?.(e)) { e.preventDefault(); e.stopPropagation(); return; }
    const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
    if (e.code === 'Escape') { if (!e.defaultPrevented && !e.repeat) escArmed = true; return; }
    if (cur.api.foreign || typing) return;
    const dirs = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], KeyW: [0, -1], KeyS: [0, 1] };
    if (dirs[e.code]) { e.preventDefault(); moveFocus(...dirs[e.code]); return; }
    if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !navItems().includes(document.activeElement)) { e.preventDefault(); focusFirst(); }
    if (e.code === 'Backspace') { e.preventDefault(); escArmed = true; }
  }
  function onKeyUp(e) {
    if ((e.code === 'Escape' || e.code === 'Backspace') && escArmed) {
      escArmed = false;
      if (!visible() || !cur) return;
      if (cur.api.noBack) return;
      sfx('ui_back');
      ui.back();
    }
  }

  function onModeChanged(mode) {
    const first = !booted; booted = true;
    if (HIDDEN_MODES.has(mode)) {
      try { cur?.api.dispose?.(); } catch (err) { console.error(err); }
      cur = null; stack = [];
      root.classList.add('is-hidden');
      root.dataset.screen = '';
      if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
      return;
    }
    stack = [];
    if (cur) { try { cur.api.dispose?.(); } catch (err) { console.error(err); } cur = null; }
    if (mode === 'menu') {
      const target = returnTo || (first ? 'splash' : 'main');
      returnTo = null;
      if (target !== 'main' && target !== 'splash' && target !== 'title') { show('main'); show(target); }
      else show(target, null, { push: false });
      return;
    }
    show(MODE_SCREEN[mode] || 'main', null, { push: false });
  }

  return {
    name: 'menus',
    init(c) {
      ctx = c;
      if (!ctx.uiRoot) return;
      root = h('div', { id: 'menus', class: 'is-hidden' }, h('div', { class: 'bm-backdrop' }));
      host = h('div', { class: 'bm-frame' });
      root.appendChild(host);
      ctx.uiRoot.appendChild(root);
      ctx.services.ui = Object.assign(ctx.services.ui || {}, {
        showScreen(name, data) { booted = true; show(name, data); },
      });
      // a live getter (Object.assign would freeze it at its first value)
      Object.defineProperty(ctx.services.ui, 'currentScreen', { configurable: true, enumerable: true, get: () => cur?.name || null });
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      // pointer: hover focuses (one highlight for mouse + keyboard), clicks play confirm/back
      root.addEventListener('mouseover', (e) => {
        const b = e.target.closest?.('[data-nav]');
        if (b && !b.disabled && document.activeElement !== b && host.contains(b)) b.focus({ preventScroll: true });
      });
      root.addEventListener('focusin', (e) => { if (e.target.matches?.('[data-nav]')) sfx('ui_hover'); });
      root.addEventListener('click', (e) => {
        const b = e.target.closest?.('button');
        if (!b || b.disabled || !host.contains(b)) return;
        sfx(b.dataset.action === 'back' || b.dataset.action === 'cancel' ? 'ui_back' : 'ui_confirm');
      }, true);
      ctx.events.on('player:damaged', (e) => { mem.lastDamage = { ...e, tick: ctx.state.time.tick }; });
      ctx.events.on('mission:loaded', () => { mem.lastDamage = null; });
      ctx.events.on('mission:complete', (e) => { mem.lastStats = { ...(e.stats || {}) }; });
    },
    frame(c, dt) {
      if (!root) return;
      const mode = c.state.mode;
      if (mode !== lastMode) { lastMode = mode; onModeChanged(mode); }
      cur?.api.tick?.(dt);
    },
  };
}
