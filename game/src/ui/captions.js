// Captions & subtitles (S3) — VIEW system.
//
// - Story subtitles for 'dialogue' events (settings.subtitles): speaker name in the
//   character colour, small RADIO tag for radio traffic, max two balanced lines per
//   card (long lines are paged), timing from payload.duration, queueing with a minimum
//   display time, smooth chaining when the same speaker continues.
// - Barks ('bark' events): nearby enemies (within 25 m) as "MERIDIAN SOLDIER: <line>"
//   and squad barks, only when no story line is showing or queued.
// - Sound captions for 'caption' events (settings.soundCaptions): "[Gunfire, left]",
//   smaller and italic above the subtitles, deduplicated and capped.
// - Visible only in 'playing', 'cutscene' and 'briefing'; cleared on mission load,
//   checkpoint restore and when returning to the menu.
// - getTranscript() returns the last 50 story lines for the pause-menu log.
//
// Nothing here touches the DOM at module top level; pure helpers are exported for tests.
import { applyAccessibilityCSS, subtitleLineChars } from '../settings/accessibility.js';

const VISIBLE_MODES = new Set(['playing', 'cutscene', 'briefing']);
const CLEAR_MODES = new Set(['menu', 'debrief', 'credits']);
const MIN_DISPLAY = 1.1;     // s a story card stays before a queued line may replace it
const MIN_PAGE = 1.2;        // s minimum for each page of a long line
const BARK_MIN = 0.9;        // s a bark stays before another bark may replace it
const BARK_RANGE = 25;       // m
const BARK_REPEAT = 6;       // s before the same bark text is shown again
const CHAIN_GAP = 0.35;      // s after a card fades during which the same speaker chains
const SFX_LIFE = 2.6, MUSIC_LIFE = 3.6, SFX_MAX = 3, SFX_FADE = 0.25;
const TRANSCRIPT_MAX = 50;

const RANK = /^(capt|cpt|ssgt|sgt|cpl|lcpl|pte|pvt|lt|maj|col|gen|wo|dep|dir|amb|dr|mr|mrs|ms)\.?$/i;
const GENERIC_SPEAKERS = new Set(['meridian_radio', 'enemy', 'civilian']);
// squad members addressed by callsign on the net ("Mule, hold the boat")
const CALLSIGN_SPEAKERS = new Set(['brennan', 'nakamura', 'kade', 'rhee']);
const DIRECTION_TEXT = { left: 'left', right: 'right', front: 'ahead', ahead: 'ahead', behind: 'behind', back: 'behind' };

// ---------------------------------------------------------------- transcript
const transcript = [];

/** Last 50 story lines (oldest first): {speaker, name, color, text, channel, missionId, time}. */
export function getTranscript() { return transcript.map((e) => ({ ...e })); }
export function clearTranscript() { transcript.length = 0; }

// ---------------------------------------------------------------- pure helpers
/** Default dialogue duration (docs/CONTRACTS.md): clamp(1.4 + 0.055 * chars, 2, 9). */
export function defaultDuration(text) {
  return Math.min(9, Math.max(2, 1.4 + 0.055 * String(text || '').length));
}

const titleCase = (s) => s.charAt(0) + s.slice(1).toLowerCase();

/** The short name shown before a line: "Okoro", "Mule", "Hale", "Meridian soldier". */
export function speakerLabel(id, character) {
  const c = character;
  if (!c) return String(id || '').replace(/_/g, ' ');
  if (c.subtitleName || c.short) return c.subtitleName || c.short;
  const quoted = /["\u201c]([^"\u201d]+)["\u201d]/.exec(c.name || '');
  if (quoted) return quoted[1];
  if (CALLSIGN_SPEAKERS.has(id) && /^[A-Z]+$/.test(c.callsign || '')) return titleCase(c.callsign);
  if (GENERIC_SPEAKERS.has(id)) return c.name;
  const words = String(c.name || id).split(/\s+/).filter((w) => w && !RANK.test(w));
  return words[words.length - 1] || c.name || String(id);
}

/** "[Gunfire, left]" / "[Music: low drones]"; null for empty text. */
export function formatSoundCaption({ text, kind, direction } = {}) {
  let t = String(text || '').trim().replace(/^\[+|\]+$/g, '').trim();
  if (!t) return null;
  if (kind === 'music' && !/music/i.test(t)) {
    const lowerFirst = t.length > 1 && t[1] === t[1].toLowerCase() ? t[0].toLowerCase() + t.slice(1) : t;
    t = `Music: ${lowerFirst}`;
  }
  t = t.charAt(0).toUpperCase() + t.slice(1);
  const dir = DIRECTION_TEXT[direction];
  return `[${t}${dir ? `, ${dir}` : ''}]`;
}

const FUNCTION_WORD = /^(a|an|the|of|to|and|or|but|in|on|at|for|by|my|your|his|her|our|their|is|i)$/i;

/**
 * Split text into at most two lines of similar length, preferring breaks after
 * punctuation and never leaving a dangling article at the end of line one.
 * prefixLen = characters taken on line one by the RADIO tag and speaker name.
 */
export function balanceLines(text, prefixLen, maxChars) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const joined = words.join(' ');
  // a short line runs a little past the target rather than splitting into fragments
  if (words.length < 2 || prefixLen + joined.length <= maxChars * 1.15 || joined.length < 24) return [joined];
  let best = 1, bestCost = Infinity, left = -1;
  for (let k = 1; k < words.length; k++) {
    left += words[k - 1].length + 1;
    const l1 = prefixLen + left, l2 = joined.length - left - 1;
    let cost = Math.max(l1, l2);
    if (l1 > maxChars) cost += (l1 - maxChars) * 4;
    if (l2 > maxChars) cost += (l2 - maxChars) * 4;
    if (/[.!?\u2026]["')\]]?$/.test(words[k - 1])) cost -= 9;       // sentence end
    else if (/[,;:\u2014-]["')\]]?$/.test(words[k - 1])) cost -= 4; // clause break
    if (FUNCTION_WORD.test(words[k - 1])) cost += 3;
    if (k === 1 || k === words.length - 1) cost += 6;                      // lone word on a line
    if (cost < bestCost) { bestCost = cost; best = k; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

/** Break a long line into cards that each fit on two lines; sentence boundaries first. */
export function paginate(text, prefixLen, maxChars) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const cap = Math.max(16, maxChars * 2 - prefixLen - 4);
  if (clean.length <= cap) return [clean];
  const sentences = (clean.match(/[^.!?\u2026]+[.!?\u2026]+["')\]]*\s*|[^.!?\u2026]+$/g) || [clean])
    .map((s) => s.trim()).filter(Boolean);
  const pages = [];
  let cur = '';
  for (const s of sentences) {
    if (!cur) cur = s;
    else if (cur.length + 1 + s.length <= cap) cur += ` ${s}`;
    else { pages.push(cur); cur = s; }
    while (cur.length > cap) {
      const parts = Math.ceil(cur.length / cap);
      const target = Math.ceil(cur.length / parts);
      let cut = -1;
      for (let i = Math.min(cap, target + 10); i >= Math.floor(target * 0.6); i--) {
        if (cur[i] === ' ' && /[,;:]$/.test(cur.slice(0, i))) { cut = i; break; }
      }
      if (cut < 0) cut = cur.lastIndexOf(' ', Math.min(cap, target + 4));
      if (cut <= 0) cut = cap;
      pages.push(cur.slice(0, cut).trim());
      cur = cur.slice(cut).trim();
    }
  }
  if (cur) pages.push(cur);
  return pages;
}

// ---------------------------------------------------------------- system
export function createCaptionsSystem() {
  let ctx = null;
  let root = null, sfxList = null, box = null, body = null;
  let cur = null;            // { kind:'dialogue'|'bark', key, speaker, name, color, channel, pages, page, pageTime, pageDur }
  const queue = [];          // pending dialogue items
  let boxOn = false, offAge = Infinity, lastKey = null;
  const sfx = [];            // { key, el, life, dying }
  const barkSeen = new Map();// line -> age (s)
  let hidden = true;

  const settings = () => ctx?.state?.settings || {};
  const subsOn = () => settings().subtitles !== false;

  function characterOf(id) { return ctx?.campaign?.characters?.[id] || null; }

  function makeItem(kind, speaker, text, duration, channel, colorOverride, nameOverride) {
    const c = characterOf(speaker);
    const name = nameOverride || speakerLabel(speaker, c);
    return {
      kind, speaker, channel: channel || 'local', name,
      color: colorOverride || c?.color || null,
      key: `${speaker}|${channel || 'local'}`,
      text: String(text || '').replace(/\s+/g, ' ').trim(),
      duration, pages: null, page: 0, pageTime: 0, pageDur: duration,
    };
  }

  function prefixLen(item) {
    const s = settings();
    return (s.speakerNames !== false ? item.name.length + 2 : 0) + (item.channel === 'radio' ? 5 : 0);
  }

  function layout(item) {
    const maxChars = subtitleLineChars(settings());
    item.pages = paginate(item.text, prefixLen(item), maxChars);
    const total = item.pages.reduce((a, p) => a + p.length, 0) || 1;
    item.pageDurs = item.pages.map((p) => Math.max(MIN_PAGE, item.duration * (p.length / total)));
    item.page = Math.min(item.page, item.pages.length - 1);
    item.pageDur = item.pageDurs[item.page];
  }

  function renderCard(item, mode) {
    if (!body) return;
    const s = settings();
    const showName = s.speakerNames !== false;
    const useColor = s.speakerColors !== false;
    const color = useColor ? item.color : null;
    const lines = balanceLines(item.pages[item.page], prefixLen(item), subtitleLineChars(s));
    body.textContent = '';
    box.classList.toggle('is-bark', item.kind === 'bark');
    // freshly inserted spans pick up the animation of whichever class is set
    box.classList.remove('is-swap', 'is-chain');
    if (mode === 'chain') box.classList.add('is-chain');
    else if (mode === 'swap') box.classList.add('is-swap');
    lines.forEach((line, i) => {
      const row = document.createElement('span');
      row.className = 'cap-line';
      if (i === 0) {
        if (item.channel === 'radio') {
          const tag = document.createElement('span');
          tag.className = 'cap-tag';
          tag.textContent = 'Radio';
          row.appendChild(tag);
        }
        if (showName) {
          const nm = document.createElement('span');
          nm.className = 'cap-name';
          nm.textContent = `${item.name}:`;
          if (item.enemy) { if (useColor) nm.classList.add('is-enemy'); }
          else if (color) nm.style.color = color;
          row.appendChild(nm);
        }
      }
      const tx = document.createElement('span');
      tx.className = 'cap-text';
      tx.textContent = line;
      if (!showName && color && !item.enemy) tx.style.color = color;
      row.appendChild(tx);
      body.appendChild(row);
    });
    if (!boxOn) { box.classList.add('is-on'); boxOn = true; }
    offAge = 0;
  }

  function show(item) {
    if (!item.pages) layout(item);
    const chaining = item.key === lastKey && (boxOn || offAge < CHAIN_GAP);
    const mode = chaining ? 'chain' : (boxOn ? 'swap' : 'fresh');
    cur = item;
    cur.pageTime = 0;
    lastKey = item.key;
    renderCard(item, mode);
  }

  function hideBox() {
    cur = null;
    if (boxOn && box) box.classList.remove('is-on');
    boxOn = false;
    offAge = 0;
  }

  function clearSubs() {
    queue.length = 0;
    hideBox();
    lastKey = null;
    offAge = Infinity;
  }

  function clearSfx() {
    for (const s of sfx) s.el.remove();
    sfx.length = 0;
  }

  function clearAll() { clearSubs(); clearSfx(); barkSeen.clear(); }

  // ---- event handlers
  function onDialogue(d = {}) {
    const text = String(d.text || '').trim();
    if (!text) return;
    const dur = Number(d.duration) > 0 ? Number(d.duration) : defaultDuration(text);
    const item = makeItem('dialogue', d.speaker, text, dur, d.channel);
    transcript.push({
      speaker: d.speaker, name: item.name, color: item.color, text: item.text,
      channel: item.channel, missionId: ctx?.state?.missionId ?? null,
      time: Math.round((ctx?.state?.time?.missionTime || 0) * 10) / 10,
    });
    if (transcript.length > TRANSCRIPT_MAX) transcript.splice(0, transcript.length - TRANSCRIPT_MAX);
    if (!subsOn() || !box) return;
    if (!cur || cur.kind === 'bark' || (cur.pageTime >= MIN_DISPLAY && !queue.length)) show(item);
    else queue.push(item);
  }

  function onBark(b = {}) {
    if (!subsOn() || !box) return;
    const line = String(b.line ?? b.text ?? '').trim();
    const speaker = b.speaker;
    if (!line || !speaker || speaker === 'player' || speaker === 'adair') return;
    if (queue.length || (cur && cur.kind === 'dialogue')) return;          // story first
    if (cur && cur.kind === 'bark' && cur.pageTime < BARK_MIN) return;      // rate limit
    if (barkSeen.has(line)) return;                                         // dedupe
    let item;
    if (speaker === 'enemy') {
      const p = ctx?.state?.player?.pos, q = b.position;
      if (!p || !q) return;
      const dx = q.x - p.x, dy = (q.y || 0) - (p.y || 0), dz = q.z - p.z;
      if (dx * dx + dy * dy + dz * dz > BARK_RANGE * BARK_RANGE) return;
      const label = characterOf('enemy')?.name || 'Meridian soldier';
      item = makeItem('bark', 'enemy', line, Math.min(3.5, defaultDuration(line) - 0.4), 'local', null, label);
      item.enemy = true;
    } else {
      item = makeItem('bark', speaker, line, Math.min(3.5, defaultDuration(line) - 0.4), b.channel || 'local');
    }
    barkSeen.set(line, 0);
    show(item);
  }

  function onCaption(c = {}) {
    if (settings().soundCaptions === false || !sfxList) return;
    const text = formatSoundCaption(c);
    if (!text) return;
    const key = String(c.text || '').trim().replace(/^\[+|\]+$/g, '').toLowerCase();
    const life = c.kind === 'music' ? MUSIC_LIFE : SFX_LIFE;
    const existing = sfx.find((s) => s.key === key && !s.dying);
    if (existing) {
      if (existing.el.textContent !== text) existing.el.textContent = text;
      existing.life = Math.max(existing.life, life);
      return;
    }
    const live = sfx.filter((s) => !s.dying);
    if (live.length >= SFX_MAX) { live[0].dying = SFX_FADE; live[0].el.classList.remove('is-on'); }
    const el = document.createElement('div');
    el.className = `cap-sfx${c.kind === 'music' ? ' is-music' : ''}`;
    el.textContent = text;
    sfxList.appendChild(el);
    void el.offsetWidth;
    el.classList.add('is-on');
    sfx.push({ key, el, life, dying: 0 });
  }

  function onSettings({ key, value } = {}) {
    if (key === 'subtitles' && !value) clearSubs();
    else if (key === 'soundCaptions' && !value) clearSfx();
    else if (cur && (key === 'speakerNames' || key === 'speakerColors' || key === 'subtitleSize')) {
      const page = cur.page;
      cur.pages = null; cur.page = page; layout(cur);
      renderCard(cur, 'none');
    }
  }

  const api = { getTranscript, clearTranscript, clear: () => clearAll() };

  return {
    name: 'captions',
    getTranscript,
    init(c) {
      ctx = c;
      applyAccessibilityCSS(ctx);
      ctx.services.captions = api;
      if (!ctx.uiRoot || typeof document === 'undefined') return;
      root = document.createElement('div');
      root.id = 'captions';
      root.className = 'cap-root is-hidden';
      root.setAttribute('aria-live', 'polite');
      root.setAttribute('role', 'log');
      sfxList = document.createElement('div');
      sfxList.className = 'cap-sfx-list';
      box = document.createElement('div');
      box.className = 'cap-sub';
      body = document.createElement('div');
      body.className = 'cap-body';
      box.appendChild(body);
      root.append(sfxList, box);
      ctx.uiRoot.appendChild(root);
      ctx.events.on('dialogue', onDialogue);
      ctx.events.on('bark', onBark);
      ctx.events.on('caption', onCaption);
      ctx.events.on('settings:changed', onSettings);
      ctx.events.on('checkpoint:restored', () => clearAll());
      ctx.events.on('mode:changed', ({ to } = {}) => { if (CLEAR_MODES.has(to)) clearAll(); });
    },
    onMissionLoad() { clearAll(); clearTranscript(); },
    onCheckpointRestore() { clearAll(); },
    frame(c, frameDt) {
      if (!root) return;
      const visible = VISIBLE_MODES.has(c.state.mode);
      if (visible === hidden) { hidden = !visible; root.classList.toggle('is-hidden', hidden); }
      if (!visible) return;                      // timers freeze while paused / in menus
      const dt = Math.min(Math.max(Number(frameDt) || 0, 0), 0.1);

      // ---- subtitles
      if (cur) {
        cur.pageTime += dt;
        if (queue.length && cur.pageTime >= MIN_DISPLAY) show(queue.shift());
        else if (cur.pageTime >= cur.pageDur) {
          if (cur.page < cur.pages.length - 1) {
            cur.page++; cur.pageTime = 0; cur.pageDur = cur.pageDurs[cur.page];
            renderCard(cur, 'chain');
          } else if (queue.length) show(queue.shift());
          else hideBox();
        }
      } else if (queue.length) show(queue.shift());
      if (!boxOn) offAge += dt;

      // ---- bark memory
      for (const [line, age] of barkSeen) {
        if (age + dt > BARK_REPEAT) barkSeen.delete(line); else barkSeen.set(line, age + dt);
      }

      // ---- sound captions
      for (let i = sfx.length - 1; i >= 0; i--) {
        const s = sfx[i];
        if (s.dying) {
          s.dying -= dt;
          if (s.dying <= 0) { s.el.remove(); sfx.splice(i, 1); }
        } else {
          s.life -= dt;
          if (s.life <= 0) { s.dying = SFX_FADE; s.el.classList.remove('is-on'); }
        }
      }
    },
  };
}
