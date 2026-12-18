// Shared helpers for HUD and front-end screens (A3). Pure functions plus a tiny
// DOM builder; nothing here touches the DOM at module load.
import * as WeaponDefs from '../../weapons/weaponDefs.js';

/** Element builder: h('div', {class:'x', data:{action:'go'}, on:{click}}, child, 'text'). */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'data') for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = dv;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

const KEY_NAMES = {
  Space: 'Space', Escape: 'Esc', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Backquote: '`',
  ShiftLeft: 'Shift', ShiftRight: 'R-Shift', ControlLeft: 'Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'Alt', AltRight: 'R-Alt',
  Mouse0: 'LMB', Mouse1: 'MMB', Mouse2: 'RMB', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5', WheelUp: 'Wheel up', WheelDown: 'Wheel down',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', CapsLock: 'Caps',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
};

/** 'KeyF' -> 'F', 'Digit1' -> '1', 'Mouse0' -> 'LMB', 'ShiftLeft' -> 'Shift'. */
export function formatKey(code) {
  if (!code) return '?';
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}

export function keyLabel(ctx, action) {
  return formatKey(ctx?.input?.keyFor?.(action));
}

export const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

/** Seconds -> 'm:ss' (or 'h:mm:ss'). */
export function formatTime(sec) {
  sec = Math.max(0, sec || 0);
  const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return hh ? `${hh}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

export function missionNumber(campaign, id) {
  const i = campaign.missions.findIndex((m) => m.id === id);
  return i < 0 ? '--' : pad2(i + 1);
}

/** {num:'Act I', name:'The Manifest'} for a campaign act record ({label|numeral, title}). */
export function actParts(act) {
  if (!act) return { num: '', name: '' };
  const sp = splitAct(act.title || '');
  if (sp.name) return sp;
  const num = act.label || (act.numeral ? `Act ${act.numeral}` : act.id !== undefined ? `Act ${act.id}` : '');
  const name = act.title || act.name || '';
  return name && name !== num ? { num, name } : { num: num || name, name: '' };
}

/** 'Act I — The Manifest' for an act id (always splitAct-able when the act has a name). */
export function actTitle(campaign, act) {
  const a = (campaign.acts || []).find((x) => x.id === act);
  if (!a) return `Act ${act}`;
  const p = actParts(a);
  return p.name ? `${p.num} — ${p.name}` : p.num;
}

/** Split 'Act I — The Manifest' into {num:'Act I', name:'The Manifest'}. */
export function splitAct(title) {
  const m = /^(.*?)\s+[—–-]\s+(.*)$/.exec(title || '');
  return m ? { num: m[1], name: m[2] } : { num: title || '', name: '' };
}

export function speaker(ctx, id) {
  const c = ctx.campaign.characters?.[id];
  return { name: c?.name || (id ? id.replace(/_/g, ' ') : ''), callsign: c?.callsign || '', color: c?.color || '#e8e2d0' };
}

export function isUnlocked(state, campaign, missionId) {
  if (state.debug?.unlockAll) return true;
  const i = campaign.missions.findIndex((m) => m.id === missionId);
  return i >= 0 && i < (state.progress?.unlocked || 1);
}

/** First unlocked mission not yet completed, else the last unlocked one. */
export function nextMission(state, campaign) {
  const ms = campaign.missions;
  const unlocked = Math.min(ms.length, Math.max(1, state.progress?.unlocked || 1));
  for (let i = 0; i < unlocked; i++) if (!state.progress?.completed?.[ms[i].id]) return ms[i];
  return ms[unlocked - 1];
}

export function weaponName(id) {
  const def = WeaponDefs.WEAPONS?.[id];
  if (def?.name) return def.name;
  const names = { rifle: 'VK-12 Carbine', smg: 'K9 Stinger', shotgun: 'M3 Breacher', sniper: 'R-90 Longbow', lmg: 'H60 Anvil', pistol: 'P17 Warden', frag: 'Frag', flash: 'Flashbang' };
  return names[id] || (id ? id.toUpperCase() : '');
}

export const ENEMY_NAMES = { rifleman: 'Rifleman', smg: 'Assaulter', shotgunner: 'Breacher', heavy: 'Heavy', sniper: 'Marksman', officer: 'Officer' };

/** Loading/KIA tips. Functions receive a key formatter so rebinds show up. */
export const TIPS = [
  (k) => `Hold ${k('sprint')} to sprint. Sprint into ${k('crouch')} to slide behind cover.`,
  () => 'Headshots end a fight faster than a full magazine. Most Meridian riflemen wear chest plates, not helmets.',
  (k) => `Cook nothing. Frags thrown with ${k('frag')} burst three seconds after they leave your hand.`,
  (k) => `A flashbang (${k('tactical')}) blinds everyone facing it, including you. Throw it around corners.`,
  () => 'Reloading a partly full magazine is faster than reloading an empty one. Top up between fights.',
  () => 'Meridian squads flank when they lose sight of you. Move before they finish the manoeuvre.',
  (k) => `Hold ${k('objectives')} to see every objective and the time left on a timed step.`,
  () => 'Explosive barrels are marked with red bands. They do not care whose bullet hit them.',
  () => 'Marksmen give themselves away with a lens glint. Break line of sight, then close the distance.',
  () => 'Checkpoints save your ammo and health as they were. Refill before you push the next position.',
  (k) => `Aim down sights with ${k('ads')} to cut your spread. Firing while sprinting scatters every round.`,
  () => 'Heavies soak a magazine to the chest. Aim for the visor, or use a frag.',
  () => 'Suppressed fire is quieter, not silent. Bodies left in the open get found.',
];

export function tipText(ctx, i) {
  const k = (a) => keyLabel(ctx, a);
  const t = TIPS[((i % TIPS.length) + TIPS.length) % TIPS.length];
  return t(k);
}

export function lowerFirst(s) { return s ? s[0].toLowerCase() + s.slice(1) : s; }

/** Build 'to plant the charge' from an interactable prompt in any common form. */
export function promptAction(prompt, kind) {
  let p = String(prompt || '').trim().replace(/[.!]+$/, '');
  p = p.replace(/^(hold|press)\s+(\[[^\]]*\]|\S+)\s+(to\s+)?/i, '');
  if (!p) p = { hack: 'Hack the terminal', plant: 'Plant the charge', rescue: 'Free the hostage', use: 'Use' }[kind] || 'Interact';
  return lowerFirst(p);
}
