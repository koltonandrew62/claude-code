// Skill tiers: Noob / Starter / Pro / Best.
// #app[data-skill] carries the current tier; every control tagged data-tier="<min tier>" is hidden by
// css/tiers.css when the tier is lower. Switching is instant and lossless: nothing here touches audio.
// Noob and Starter always show 2 decks; Pro and Best use the user's remembered settings.deckCount.

import { bus } from '../core/bus.js';
import { settings } from '../core/store.js';
import { segmented } from '../core/controls.js';
import { h } from '../core/util.js';

export const TIERS = ['noob', 'starter', 'pro', 'best'];
export const TIER_INFO = {
  noob: { label: 'Noob', title: 'Just starting', blurb: 'Two big decks, Play, Sync, a filter and AutoMix. Nothing scary.', icon: '' },
  starter: { label: 'Starter', title: 'I know the basics', blurb: 'Adds hot cues, loops, tempo, EQ, one easy effect and 4 sampler pads.', icon: '' },
  pro: { label: 'Pro', title: 'I DJ regularly', blurb: 'The full club layout: 2 or 4 decks, every mixer, FX and sampler control.', icon: '' },
  best: { label: 'Best', title: 'Give me everything', blurb: 'Pro plus a remix rack on every deck: reverb, echo, quick stems, slicer.', icon: '' },
};
const PICKED_KEY = 'afterhours.tierPicked.v1';

export const currentTier = () => (TIERS.includes(settings.get('skill')) ? settings.get('skill') : 'pro');
export const tierRank = t => Math.max(0, TIERS.indexOf(t));
export const atLeast = t => tierRank(currentTier()) >= tierRank(t);
/** Decks the layout shows: 2 in Noob/Starter, otherwise the user's own choice (kept in settings). */
export const effectiveDeckCount = () => (tierRank(currentTier()) < 2 ? 2 : settings.get('deckCount') === 2 ? 2 : 4);

export function tierPicked() {
  try { return !!localStorage.getItem(PICKED_KEY); } catch (e) { return true; } // no storage: never nag
}
function markPicked(t) { try { localStorage.setItem(PICKED_KEY, t); } catch (e) { /* storage unavailable */ } }

/** Apply the tier to #app and keep it in sync with settings. onChange(tier, prev, {byUser}) runs after each change. */
export function initTiers(app, onChange) {
  let prev = currentTier();
  app.dataset.skill = prev;
  settings.on('skill', () => {
    const t = currentTier();
    if (t === prev) return;
    const was = prev; prev = t;
    app.dataset.skill = t;
    bus.emit('tier:changed', { tier: t, prev: was });
    try { onChange?.(t, was); } catch (e) { console.error('[tiers] onChange', e); }
  });
}

/** Set the tier (from the topbar, the picker, Settings...). Returns true if it was accepted. */
export function setTier(t, { byUser = true } = {}) {
  if (!TIERS.includes(t)) return false;
  if (byUser) markPicked(t);
  if (t === currentTier()) { bus.emit('tier:chosen', { tier: t, changed: false }); return true; }
  const ok = settings.set('skill', t);
  if (ok && byUser) bus.emit('tier:chosen', { tier: t, changed: true });
  return ok;
}

/** Topbar tier selector (registry id app.skill, MIDI/keybind-able). */
export function tierSelector() {
  const seg = segmented({
    id: 'app.skill', aria: 'Skill level', label: 'Skill level', cls: 'tb-skill',
    options: TIERS.map(t => ({ value: t, label: TIER_INFO[t].label, title: `${TIER_INFO[t].label}: ${TIER_INFO[t].blurb}` })),
    value: currentTier(),
    onChange: v => setTier(v),
  });
  settings.on('skill', () => seg.set(currentTier(), true));
  return seg;
}

/**
 * First-run picker: "How much have you DJ'd?". Not blocking the app's audio; it is a dialog over it.
 * Resolves with the chosen tier (or 'pro' if dismissed with Esc / "Decide later").
 */
export function showTierPicker(host = document.body) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    const close = t => {
      document.removeEventListener('keydown', onKey, true);
      wrap.remove();
      try { prevFocus?.focus?.(); } catch (e) { /* ignore */ }
      resolve(t);
    };
    const choose = t => { close(t); setTier(t); };
    // "Decide later" / Esc: keep the current tier, don't ask again, and don't offer a tour either.
    const later = () => { markPicked(currentTier()); close(currentTier()); };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); later(); }
    };
    const cards = TIERS.map(t => {
      const i = TIER_INFO[t];
      return h('button', { type: 'button', class: `tp-card tp-${t}`, dataset: { pick: t }, onclick: () => choose(t) },
        h('span', { class: 'tp-icon', 'aria-hidden': 'true' }, TIERS.map((_, k) => h('i', { class: k <= TIERS.indexOf(t) ? 'on' : '' }))),  // level bars (no emoji)
        h('span', { class: 'tp-name' }, i.label),
        h('span', { class: 'tp-title' }, i.title),
        h('span', { class: 'tp-blurb' }, i.blurb));
    });
    const wrap = h('div', { class: 'tier-picker', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tp-h' },
      h('div', { class: 'tp-box' },
        h('h2', { id: 'tp-h', class: 'tp-h' }, 'Welcome! How much have you DJ’d?'),
        h('p', { class: 'tp-sub' }, 'Pick a level and Afterhours shows just the controls you need. You can change it any time at the top of the screen.'),
        h('div', { class: 'tp-grid' }, ...cards),
        h('button', { type: 'button', class: 'tp-later', onclick: later }, 'Decide later (keep Pro)')));
    document.addEventListener('keydown', onKey, true);
    host.append(wrap);
    requestAnimationFrame(() => wrap.querySelector(`[data-pick="${currentTier()}"]`)?.focus());
  });
}

/**
 * A small, non-blocking card offering the tier's tutorial. onStart() starts it; "No thanks" marks it done.
 */
export function offerTutorial(tier, onStart, host = document.body) {
  document.querySelector('.tier-offer')?.remove();
  const i = TIER_INFO[tier] || { label: { edmpad: 'the EDM pad', studio: 'the Studio' }[tier] || tier };
  const done = () => { const m = { ...(settings.get('tutorialsDone') || {}) }; m[tier] = true; settings.set('tutorialsDone', m); };
  const card = h('div', { class: 'tier-offer', role: 'dialog', 'aria-label': `${i.label} tutorial` },
    h('b', null, TIER_INFO[tier] ? `New to ${i.label} mode?` : `New to ${i.label}?`),
    h('span', null, 'Take a quick guided tour. It shows you each control and waits while you try it.'),
    h('div', { class: 'to-btns' },
      h('button', { type: 'button', class: 'ctl-btn primary', onclick: () => { card.remove(); onStart(); } }, 'Show me'),
      h('button', { type: 'button', class: 'ctl-btn', onclick: () => { card.remove(); done(); } }, 'No thanks')));
  host.append(card);
  return card;
}
