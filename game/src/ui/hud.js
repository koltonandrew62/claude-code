// In-game HUD (A3). Visible only while state.mode === 'playing'.
// Bottom-right ammo, bottom-left health/armor/grenades, top-centre compass, top-left
// objective, centre crosshair/hit markers/damage arcs/prompts, world objective marker,
// kill feed and toasts. Also registers ctx.services.ui.toast.
import { h, formatKey, keyLabel, formatTime, weaponName, promptAction, ENEMY_NAMES } from './screens/common.js';

const TAU = Math.PI * 2;
const DEG = 180 / Math.PI;
const COMPASS_W = 460;
const COMPASS_SPAN = 150;               // degrees visible across the strip
const PPD = COMPASS_W / COMPASS_SPAN;   // px per degree
const CARD = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
const FIRE_MODES = { auto: 'Auto', semi: 'Semi', burst: 'Burst', bolt: 'Bolt', pump: 'Pump' };
const ARC_R = 150, ARC_HALF = 17 * Math.PI / 180;

/** Compass bearing in degrees (0 = north = -Z, 90 = east = +X) of a horizontal direction. */
export const bearingOf = (dx, dz) => ((Math.atan2(dx, -dz) * DEG) % 360 + 360) % 360;
/** Player heading in degrees from yaw (yaw 0 looks -Z, +yaw turns left). */
export const headingOf = (yaw) => ((-yaw * DEG) % 360 + 360) % 360;
/** Wrap an angle in degrees to [-180, 180). */
export const wrap180 = (a) => ((a + 180) % 360 + 360) % 360 - 180;

function setText(el, v) { v = String(v); if (el._v !== v) { el._v = v; el.textContent = v; } }
function setStyle(el, k, v) { const key = '_s_' + k; if (el[key] !== v) { el[key] = v; el.style[k] = v; } }
const now = () => performance.now();

export function createHudSystem() {
  let ctx, root, toastHost;
  const E = {};                       // element refs
  const pips = [];                    // compass enemy-fire pips {el, bearing, t}
  const arcs = [];                    // damage arcs {el, dx, dz, t, amount}
  const feed = [];                    // kill feed rows {el, t}
  const toasts = [];
  let gap = 10, flashUntil = 0, lastObjText = '', lastObjId = null, hitTimer = 0;
  let vec = null;
  let pipCursor = 0, arcCursor = 0;
  let lastAmmoKey = '';

  function build() {
    root = h('div', { id: 'hud', 'aria-hidden': 'true' });

    // top-left objective
    E.obj = h('div', { class: 'hud-obj' },
      h('div', { class: 'hud-obj-head' }, E.objLabel = h('span', { class: 'hud-label', text: 'Objective' }), E.objTimer = h('span', { class: 'hud-obj-timer' })),
      E.objText = h('div', { class: 'hud-obj-text' }),
      E.objOpt = h('div', { class: 'hud-obj-opt' }),
      E.objList = h('div', { class: 'hud-obj-list' }),
      E.objFlash = h('div', { class: 'hud-obj-flash' }));
    root.appendChild(h('div', { class: 'hud-corner hud-tl' }, E.obj));

    // top-centre compass
    E.tape = h('div', { class: 'hud-compass-tape' });
    for (let d = -180; d <= 540; d += 5) {
      const x = (d + 180) * PPD, n = ((d % 360) + 360) % 360;
      E.tape.appendChild(h('i', { class: 'hud-compass-tick' + (n % 15 === 0 ? ' is-major' : ''), style: { left: x + 'px' } }));
      if (n % 15 === 0) {
        const lbl = CARD[n] ?? String(n).padStart(3, '0');
        E.tape.appendChild(h('span', { class: 'hud-compass-lbl' + (n % 90 === 0 ? ' is-cardinal' : ''), style: { left: x + 'px' }, text: lbl }));
      }
    }
    E.compassObj = h('i', { class: 'hud-compass-obj' });
    const compass = h('div', { class: 'hud-compass' }, E.tape, h('i', { class: 'hud-compass-center' }), E.compassObj);
    for (let i = 0; i < 8; i++) { const el = h('i', { class: 'hud-compass-pip', style: { opacity: 0 } }); compass.appendChild(el); pips.push({ el, bearing: 0, t: -1e9 }); }
    E.heading = h('div', { class: 'hud-heading' });
    root.appendChild(h('div', { class: 'hud-corner hud-tc' }, compass, E.heading));

    // top-right kill feed
    E.feed = h('div', { class: 'hud-feed' });
    root.appendChild(h('div', { class: 'hud-corner hud-tr' }, E.feed));

    // bottom-left health + grenades
    E.armor = h('div', { class: 'hud-armor' });
    E.segs = h('div', { class: 'hud-segs' });
    E.armorFill = []; E.segFill = [];
    for (let i = 0; i < 4; i++) { const b = h('b'); E.armorFill.push(b); E.armor.appendChild(h('i', {}, b)); }
    for (let i = 0; i < 10; i++) { const b = h('b'); E.segFill.push(b); E.segs.appendChild(h('i', {}, b)); }
    E.hpNum = h('div', { class: 'hud-hp-num' });
    E.fragN = h('span'); E.flashN = h('span');
    E.fragKey = h('span', { class: 'g-key' }); E.flashKey = h('span', { class: 'g-key' });
    E.frag = h('div', {}, h('i', { class: 'g-icon' }), E.fragN, E.fragKey);
    E.flash = h('div', {}, h('i', { class: 'g-icon flash' }), E.flashN, E.flashKey);
    E.health = h('div', { class: 'hud-health' },
      h('div', { class: 'hud-hp-row' }, E.hpNum, h('div', { class: 'hud-hp-bars' }, E.armor, E.segs)),
      h('div', { class: 'hud-gren' }, E.frag, E.flash));
    root.appendChild(h('div', { class: 'hud-corner hud-bl' }, E.health));

    // bottom-right ammo
    E.mag = h('div', { class: 'hud-mag' });
    E.reserve = h('div', { class: 'hud-reserve' });
    E.wName = h('div', { class: 'hud-weapon-name' });
    E.fireMode = h('div', { class: 'hud-firemode' });
    E.pips = h('div', { class: 'hud-pips' });
    E.reload = h('div', { class: 'hud-reload' });
    E.ammo = h('div', { class: 'hud-ammo' },
      h('div', { class: 'hud-ammo-count' }, E.mag, E.reserve), E.pips,
      h('div', { class: 'hud-weapon' }, E.fireMode, E.wName), E.reload);
    root.appendChild(h('div', { class: 'hud-corner hud-br' }, E.ammo));

    // centre cluster
    E.xhair = h('div', { class: 'hud-xhair' });
    E.xl = h('i', { class: 'l' }); E.xr = h('i', { class: 'r' }); E.xt = h('i', { class: 't' }); E.xb = h('i', { class: 'b' }); E.xd = h('i', { class: 'd' });
    E.xhair.append(E.xl, E.xr, E.xt, E.xb, E.xd);
    E.hit = h('div', { class: 'hud-hit' });
    for (const a of [45, 135, 225, 315]) E.hit.appendChild(h('i', { style: { transform: `rotate(${a}deg) translateX(7px)`, transformOrigin: '0 50%', left: '0px', top: '-1px' } }));
    const svgNS = 'http://www.w3.org/2000/svg';
    E.arcs = document.createElementNS(svgNS, 'svg');
    E.arcs.setAttribute('class', 'hud-arcs'); E.arcs.setAttribute('viewBox', '0 0 340 340');
    const c = 170, x1 = c + ARC_R * Math.sin(-ARC_HALF), y1 = c - ARC_R * Math.cos(-ARC_HALF), x2 = c + ARC_R * Math.sin(ARC_HALF);
    for (let i = 0; i < 6; i++) {
      const p = document.createElementNS(svgNS, 'path');
      p.setAttribute('d', `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${ARC_R} ${ARC_R} 0 0 1 ${x2.toFixed(2)} ${y1.toFixed(2)}`);
      p.style.opacity = '0'; p.style.transformOrigin = '170px 170px';
      E.arcs.appendChild(p); arcs.push({ el: p, dx: 0, dz: 0, t: -1e9, amount: 0 });
    }
    E.gIcon = h('div', { class: 'hud-gwarn-icon' }, h('b', {}, h('i', { class: 'g-icon', style: { display: 'block', width: '8px', height: '12px', border: '1.5px solid #c8452f', borderRadius: '2px 2px 3px 3px' } })));
    E.gArrow = h('div', { class: 'hud-gwarn-arrow' });
    E.gwarn = h('div', { class: 'hud-gwarn' }, E.gIcon, E.gArrow);
    root.appendChild(h('div', { class: 'hud-center' }, E.arcs, E.xhair, E.hit, E.gwarn));

    // interaction prompt
    E.ringFg = document.createElementNS(svgNS, 'circle');
    const ringSvg = document.createElementNS(svgNS, 'svg');
    ringSvg.setAttribute('viewBox', '0 0 34 34');
    const bg = document.createElementNS(svgNS, 'circle');
    for (const [el, cls] of [[bg, 'bg'], [E.ringFg, 'fg']]) { el.setAttribute('class', cls); el.setAttribute('cx', 17); el.setAttribute('cy', 17); el.setAttribute('r', 15); ringSvg.appendChild(el); }
    E.ringFg.setAttribute('stroke-dasharray', String(TAU * 15));
    E.ringKey = h('kbd');
    E.promptVerb = h('span'); E.promptKey = h('kbd', { class: 'bm-key' }); E.promptRest = h('span');
    E.prompt = h('div', { class: 'hud-prompt' }, h('div', { class: 'hud-ring' }, ringSvg), h('div', {}, E.promptVerb, ' ', E.promptKey, ' ', E.promptRest));
    root.appendChild(E.prompt);

    // world marker
    E.mArrow = h('div', { class: 'hud-marker-arrow' });
    E.mDist = h('div', { class: 'hud-marker-dist' });
    E.marker = h('div', { class: 'hud-marker' }, E.mArrow, h('div', { class: 'hud-marker-dia' }), E.mDist);
    root.appendChild(E.marker);

    E.lowhp = h('div', { class: 'hud-lowhp' });
    root.prepend(E.lowhp);

    toastHost = h('div', { id: 'bm-toasts', class: 'hud-toasts', 'aria-live': 'polite' });
  }

  // ---------------------------------------------------------------- events
  function popHit(kind) {
    E.hit.className = 'hud-hit' + (kind === 'head' ? ' is-head' : kind === 'kill' ? ' is-kill' : '');
    void E.hit.offsetWidth;
    E.hit.classList.add('pop');
    hitTimer = now();
  }

  function addFeed(e) {
    const def = e.weaponId ? weaponName(e.weaponId) : '';
    const row = h('div', { class: 'hud-feed-row' },
      def ? h('span', { class: 'w', text: def }) : null,
      h('span', { text: ENEMY_NAMES[e.type] || 'Hostile' }),
      e.headshot ? h('span', { class: 'hs', text: 'Headshot' }) : null);
    E.feed.prepend(row);
    feed.unshift({ el: row, t: now() });
    while (feed.length > 4) feed.pop().el.remove();
  }

  function toast(text, opts = {}) {
    if (typeof opts === 'string') opts = { label: opts };
    if (!toastHost) return;
    const el = opts.kind === 'achievement'
      ? h('div', { class: 'hud-toast is-ach', role: 'status' }, h('i', { class: 'medal' }),
        h('div', {}, h('div', { class: 'k', text: opts.label || 'Achievement unlocked' }), h('div', { class: 'n', text: String(text) }), opts.detail ? h('div', { class: 'd', text: opts.detail }) : null))
      : h('div', { class: 'hud-toast' }, opts.label ? h('span', { class: 'k', text: opts.label }) : null, h('span', { text: String(text) }));
    toastHost.appendChild(el);
    const life = opts.duration ?? (opts.kind === 'achievement' ? 5200 : 3200);
    const item = { el, t: now(), life };
    toasts.push(item);
    while (toasts.length > 3) toasts.shift().el.remove();
  }

  function achievementToast(e = {}) {
    let a = null;
    try { a = ctx.services.achievements?.list?.()?.find?.((x) => x.id === e.id) || null; } catch { /* backend optional */ }
    const title = e.title || a?.title || a?.name || String(e.id || '').replace(/[_-]+/g, ' ');
    if (!title) return;
    toast(title, { kind: 'achievement', detail: e.description || a?.description || '' });
    try { ctx.services.audio?.play?.('ui_confirm'); } catch { /* audio optional */ }
  }

  function addArc(dir, amount) {
    if (!dir) return;
    const len = Math.hypot(dir.x, dir.z);
    if (len < 1e-4) return;
    const a = arcs[arcCursor++ % arcs.length];
    a.dx = dir.x / len; a.dz = dir.z / len; a.t = now(); a.amount = amount;
  }

  function addPip(bearing) {
    // merge with an existing fresh pip in the same direction
    const t = now();
    for (const p of pips) if (t - p.t < 1500 && Math.abs(wrap180(p.bearing - bearing)) < 8) { p.t = t; p.bearing = bearing; return; }
    const p = pips[pipCursor++ % pips.length];
    p.bearing = bearing; p.t = t;
  }

  function flashObjective(text, cls = '') {
    E.objFlash.textContent = text;
    E.objFlash.style.color = cls === 'fail' ? 'var(--bm-danger)' : '';
    E.objFlash.classList.add('is-on');
    flashUntil = now() + 2600;
  }

  function pickupText(e) {
    const n = e.amount ? ` +${e.amount}` : '';
    switch (e.kind) {
      case 'ammo': return 'Ammunition' + n;
      case 'health': return 'Field dressing' + n;
      case 'armor': return 'Armor plate' + n;
      case 'grenades': return 'Grenades' + n;
      case 'weapon': return weaponName(e.weaponId) || 'Weapon';
      default: return e.kind ? e.kind[0].toUpperCase() + e.kind.slice(1) + n : 'Supplies';
    }
  }

  // ---------------------------------------------------------------- per-frame
  const timerText = (o) => (typeof o.timeLeft === 'number' ? formatTime(Math.ceil(Math.max(0, o.timeLeft))) : '');

  function updateObjective(s) {
    const active = s.objectives.filter((o) => o.status === 'active');
    const cur = active.find((o) => !o.optional) || active[0];
    const text = cur ? cur.text : '';
    if (cur && (cur.id !== lastObjId || text !== lastObjText)) {
      E.obj.classList.remove('is-new'); void E.obj.offsetWidth; E.obj.classList.add('is-new');
      lastObjId = cur.id; lastObjText = text;
    }
    setText(E.objLabel, cur?.optional ? 'Optional objective' : 'Objective');
    setText(E.objText, text);
    setStyle(E.obj, 'visibility', text || now() < flashUntil ? 'visible' : 'hidden');
    // countdown: 'limit' runs out against the player, 'survive' is a hold-out clock
    const tl = cur && typeof cur.timeLeft === 'number' ? cur.timeLeft : null;
    const kind = tl === null ? '' : cur.timer === 'survive' ? 'survive' : 'limit';
    setText(E.objTimer, tl !== null ? timerText(cur) : '');
    if (E.objTimer._kind !== kind) { E.objTimer._kind = kind; E.objTimer.dataset.kind = kind; }
    E.objTimer.classList.toggle('is-urgent', kind === 'limit' && tl <= 10);
    // optional objectives that are open alongside the main one
    const extras = active.filter((o) => o !== cur);
    const optKey = extras.map((o) => `${o.id}:${o.text}:${timerText(o)}`).join('|');
    if (E.objOpt._k !== optKey) {
      E.objOpt._k = optKey;
      E.objOpt.replaceChildren(...extras.map((o) => h('div', {}, h('b', { text: o.optional ? 'Optional' : 'Also' }), h('span', { text: o.text }), timerText(o) ? h('em', { text: timerText(o) }) : null)));
    }
    const expanded = !!ctx.input?.isDown?.('objectives');
    E.obj.classList.toggle('is-expanded', expanded);
    if (expanded) {
      const key = s.objectives.map((o) => o.id + o.status + o.text).join('|');
      if (E.objList._k !== key) {
        E.objList._k = key;
        const past = s.objectives.filter((o) => o.status !== 'active');
        E.objList.replaceChildren(...(past.length ? past : []).map((o) => h('div', { class: 'is-' + o.status },
          h('span', { text: o.text }), o.status === 'skipped' ? h('em', { text: 'Skipped' }) : o.status === 'failed' ? h('em', { text: 'Failed' }) : o.optional ? h('em', { text: 'Optional' }) : null)));
      }
    }
    if (flashUntil && now() > flashUntil) { E.objFlash.classList.remove('is-on'); flashUntil = 0; }
    return cur;
  }

  function updateCompass(s, heading, objMarker) {
    setStyle(E.tape, 'transform', `translateX(${(COMPASS_W / 2 - (heading + 180) * PPD).toFixed(1)}px)`);
    setText(E.heading, String(Math.round(heading) % 360).padStart(3, '0'));
    const p = s.player.pos;
    if (objMarker) {
      const rel = wrap180(bearingOf(objMarker.x - p.x, objMarker.z - p.z) - heading);
      const x = Math.max(6, Math.min(COMPASS_W - 6, COMPASS_W / 2 + rel * PPD));
      setStyle(E.compassObj, 'display', 'block');
      setStyle(E.compassObj, 'left', x.toFixed(1) + 'px');
    } else setStyle(E.compassObj, 'display', 'none');
    const t = now();
    for (const pip of pips) {
      const age = (t - pip.t) / 2400;
      if (age >= 1) { setStyle(pip.el, 'opacity', '0'); continue; }
      const rel = wrap180(pip.bearing - heading);
      const x = Math.max(7, Math.min(COMPASS_W - 7, COMPASS_W / 2 + rel * PPD));
      pip.el.style.left = x.toFixed(1) + 'px';
      pip.el.style.opacity = (1 - age * age).toFixed(2);
    }
  }

  function updateHealth(s) {
    const p = s.player;
    const hp = Math.max(0, p.hp), max = p.maxHp || 100;
    setText(E.hpNum, Math.ceil(hp));
    const per = max / 10;
    for (let i = 0; i < 10; i++) {
      const f = Math.max(0, Math.min(1, (hp - i * per) / per));
      setStyle(E.segFill[i], 'transform', `scaleX(${f.toFixed(3)})`);
    }
    const armor = Math.max(0, p.armor || 0), amax = p.maxArmor || 100;
    setStyle(E.armor, 'visibility', armor > 0 ? 'visible' : 'hidden');
    for (let i = 0; i < 4; i++) {
      const f = Math.max(0, Math.min(1, (armor - i * amax / 4) / (amax / 4)));
      setStyle(E.armorFill[i], 'transform', `scaleX(${f.toFixed(3)})`);
    }
    const low = hp / max < 0.35;
    E.health.classList.toggle('is-low', low);
    setStyle(E.lowhp, 'opacity', low && p.alive !== false ? (0.35 + (0.35 - hp / max) * 1.6).toFixed(2) : '0');
    const g = p.grenades || {};
    setText(E.fragN, g.frag ?? 0); setText(E.flashN, g.flash ?? 0);
    E.frag.classList.toggle('is-empty', !g.frag); E.flash.classList.toggle('is-empty', !g.flash);
    setText(E.fragKey, keyLabel(ctx, 'frag')); setText(E.flashKey, keyLabel(ctx, 'tactical'));
  }

  function updateAmmo(s, def) {
    const p = s.player, slot = p.slots?.[p.currentSlot];
    if (!slot) { setStyle(E.ammo, 'visibility', 'hidden'); return; }
    setStyle(E.ammo, 'visibility', 'visible');
    const magSize = def?.magSize || 30;
    const inf = s.debug?.infiniteAmmo;
    setText(E.mag, slot.ammo);
    setText(E.reserve, inf ? 'INF' : slot.reserve);
    E.mag.classList.toggle('is-low', slot.ammo <= Math.max(1, Math.floor(magSize * 0.25)));
    setText(E.wName, def?.name || weaponName(slot.defId));
    setText(E.fireMode, FIRE_MODES[def?.fireMode] || 'Auto');
    const key = `${slot.ammo}/${magSize}`;
    if (key !== lastAmmoKey) {
      lastAmmoKey = key;
      if (magSize <= 40) {
        const kids = [];
        for (let i = 0; i < magSize; i++) kids.push(h('i', { class: i < slot.ammo ? '' : 'is-spent' }));
        E.pips.replaceChildren(...kids);
      } else E.pips.replaceChildren();
    }
    const ws = p.weaponState || {};
    let msg = '';
    if (ws.phase === 'reloading') msg = 'Reloading';
    else if (slot.ammo === 0 && slot.reserve > 0) msg = `Reload  ${keyLabel(ctx, 'reload')}`;
    else if (slot.ammo === 0) msg = 'No ammunition';
    setText(E.reload, msg);
  }

  function updateCrosshair(s, def) {
    const p = s.player, ws = p.weaponState || {};
    const style = s.settings.crosshair || 'cross';
    const ads = p.ads || 0;
    const hidden = style === 'off' || ads > 0.35 || ws.phase === 'meleeing';
    const sprintFade = p.sprinting ? 0.25 : 1;
    setStyle(E.xhair, 'opacity', hidden ? '0' : String(sprintFade));
    E.xhair.classList.toggle('is-dot', style === 'dot');
    if (hidden) return;
    const hip = def?.hipSpread ?? 3;
    const spreadDeg = hip * (1 - ads) + (ws.bloom || 0) + Math.min(p.moveSpeed || 0, 9) * 0.32 + (p.grounded === false ? 1.5 : 0) - (p.stance === 'crouch' ? 0.6 : 0);
    const fov = (ctx.camera?.fov || 78) * Math.PI / 180;
    const target = Math.max(3, Math.min(90, Math.tan(Math.max(0, spreadDeg) * 0.6 * Math.PI / 180) / Math.tan(fov / 2) * (window.innerHeight / 2)));
    gap += (target - gap) * 0.35;
    const g = gap.toFixed(1);
    setStyle(E.xl, 'transform', `translateX(${(-gap - 9).toFixed(1)}px)`);
    setStyle(E.xr, 'transform', `translateX(${g}px)`);
    setStyle(E.xt, 'transform', `translateY(${(-gap - 9).toFixed(1)}px)`);
    setStyle(E.xb, 'transform', `translateY(${g}px)`);
  }

  function updateArcs(heading) {
    const t = now();
    for (const a of arcs) {
      const age = (t - a.t) / 1500;
      if (age >= 1) { if (a.el.style.opacity !== '0') a.el.style.opacity = '0'; continue; }
      const rel = wrap180(bearingOf(a.dx, a.dz) - heading);
      a.el.style.transform = `rotate(${rel.toFixed(1)}deg)`;
      a.el.style.opacity = ((1 - age) * Math.min(1, 0.45 + a.amount / 40)).toFixed(2);
    }
  }

  function updatePrompt(s) {
    const p = s.player, ip = p.interactPrompt, id = ip?.id ?? p.nearbyInteractable;
    let it = id ? s.interactables.find((i) => i.id === id) : null;
    if (!it && ip) it = { id, kind: ip.kind, prompt: ip.prompt, duration: ip.source === 'interactable' ? 1 : 0.5 };
    if (!it || it.done || it.enabled === false) { E.prompt.classList.remove('is-on'); return; }
    E.prompt.classList.add('is-on');
    const hold = (it.duration || 0) > 0.25;
    setText(E.promptVerb, hold ? 'Hold' : 'Press');
    setText(E.promptKey, formatKey(ctx.input?.keyFor?.('interact') || 'KeyF'));
    setText(E.promptRest, 'to ' + promptAction(it.prompt, it.kind));
    let prog = 0;
    if (p.interacting && p.interacting.id === id) prog = p.interacting.progress || 0;
    else if (it.progress) prog = it.progress > 1 && it.duration ? it.progress / it.duration : it.progress;
    prog = Math.max(0, Math.min(1, prog));
    setStyle(E.ringFg, 'strokeDashoffset', String((TAU * 15 * (1 - prog)).toFixed(2)));
  }

  function updateGrenadeWarning(s, heading) {
    const p = s.player.pos;
    let best = null, bestD = 9;
    for (const pr of s.projectiles || []) {
      if ((pr.type || pr.kind) !== 'frag' || pr.exploded || pr.dead) continue;
      const q = pr.pos || pr.position; if (!q) continue;
      const d = Math.hypot(q.x - p.x, (q.y || 0) - p.y, q.z - p.z);
      if (d < bestD) { bestD = d; best = q; }
    }
    if (!best) { setStyle(E.gwarn, 'display', 'none'); return; }
    setStyle(E.gwarn, 'display', 'block');
    const rel = wrap180(bearingOf(best.x - p.x, best.z - p.z) - heading) * Math.PI / 180;
    const r = 104, x = Math.sin(rel) * r, y = -Math.cos(rel) * r;
    E.gIcon.style.left = x.toFixed(1) + 'px'; E.gIcon.style.top = y.toFixed(1) + 'px';
    E.gArrow.style.left = (Math.sin(rel) * (r + 26)).toFixed(1) + 'px';
    E.gArrow.style.top = (-Math.cos(rel) * (r + 26)).toFixed(1) + 'px';
    E.gArrow.style.transform = `rotate(${(rel * DEG).toFixed(1)}deg)`;
    E.gwarn.style.opacity = (0.55 + 0.45 * (1 - bestD / 9)).toFixed(2);
  }

  function updateMarker(s, m) {
    const cam = ctx.camera, THREE = ctx.THREE;
    if (!m || !cam || !THREE) { setStyle(E.marker, 'display', 'none'); return; }
    vec ||= new THREE.Vector3();
    const p = s.player.pos;
    const dist = Math.hypot(m.x - p.x, (m.y || 0) - p.y, m.z - p.z);
    if (dist < 2.5) { setStyle(E.marker, 'display', 'none'); return; }
    cam.updateMatrixWorld();
    vec.set(m.x, (m.y || 0) + 1.2, m.z).project(cam);
    const W = window.innerWidth, H = window.innerHeight;
    const behind = vec.z > 1;
    let nx = behind ? -vec.x : vec.x, ny = behind ? -vec.y : vec.y;
    let sx = (nx * 0.5 + 0.5) * W, sy = (-ny * 0.5 + 0.5) * H;
    const mx = 70, myTop = 120, myBot = 150;
    const inside = !behind && sx > mx && sx < W - mx && sy > myTop && sy < H - myBot;
    if (!inside) {
      // push to the screen edge along the direction from centre
      let dx = sx - W / 2, dy = sy - H / 2;
      if (behind && Math.abs(dy) < 1 && Math.abs(dx) < 1) dy = 1;
      if (behind) { dy = Math.abs(dy) + H; }
      const kx = dx ? (W / 2 - mx) / Math.abs(dx) : Infinity;
      const ky = dy ? (dy > 0 ? (H / 2 - myBot) : (H / 2 - myTop)) / Math.abs(dy) : Infinity;
      const k = Math.min(kx, ky);
      sx = W / 2 + dx * k; sy = H / 2 + dy * k;
      E.mArrow.style.transform = `rotate(${(Math.atan2(dx, -dy) * DEG).toFixed(1)}deg)`;
    }
    E.marker.classList.toggle('is-edge', !inside);
    setStyle(E.marker, 'display', 'block');
    E.marker.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
    setText(E.mDist, `${Math.round(dist)} m`);
  }

  function updateFeedAndToasts() {
    const t = now();
    for (let i = feed.length - 1; i >= 0; i--) {
      const f = feed[i];
      if (t - f.t > 4500) f.el.classList.add('is-old');
      if (t - f.t > 5000) { f.el.remove(); feed.splice(i, 1); }
    }
    for (let i = toasts.length - 1; i >= 0; i--) {
      const q = toasts[i];
      if (t - q.t > q.life) q.el.classList.add('is-out');
      if (t - q.t > q.life + 320) { q.el.remove(); toasts.splice(i, 1); }
    }
  }

  return {
    name: 'hud',
    init(c) {
      ctx = c;
      if (!ctx.uiRoot) return;
      build();
      ctx.uiRoot.appendChild(root);
      ctx.uiRoot.appendChild(toastHost);
      ctx.services.ui = Object.assign(ctx.services.ui || {}, { toast });
      const ev = ctx.events, isPlayer = (id) => id === 'player' || id === undefined;
      ev.on('hit', (e) => { if (e.attackerId === 'player' && e.targetType === 'enemy') popHit(e.headshot ? 'head' : 'normal'); });
      ev.on('enemy:killed', (e) => { if (isPlayer(e.by)) { popHit('kill'); addFeed(e); } });
      ev.on('player:damaged', (e) => {
        addArc(e.fromDir, e.amount || 10);
        if (e.fromDir) addPip(bearingOf(e.fromDir.x, e.fromDir.z));
      });
      ev.on('weapon:fired', (e) => {
        if (e.shooter === 'player' || !e.origin || ctx.state.mode !== 'playing') return;
        const p = ctx.state.player.pos, dx = e.origin.x - p.x, dz = e.origin.z - p.z;
        if (dx * dx + dz * dz < 120 * 120) addPip(bearingOf(dx, dz));
      });
      ev.on('objective:completed', (e) => flashObjective(e?.optional ? 'Optional objective complete' : 'Objective complete'));
      ev.on('objective:failed', (e) => flashObjective(e?.optional ? 'Optional objective failed' : 'Objective failed', 'fail'));
      ev.on('objective:added', (e) => { if (e?.optional && ctx.state.mode === 'playing') flashObjective('Optional objective added'); });
      ev.on('checkpoint:saved', () => { if (ctx.state.mode === 'playing' && ctx.state.time.missionTime > 1) toast('Progress saved', { label: 'Checkpoint', duration: 2400 }); });
      ev.on('pickup', (e) => toast(pickupText(e), { label: 'Picked up', duration: 1900 }));
      ev.on('achievement:unlocked', achievementToast);
      ev.on('mission:loaded', () => {
        for (const f of feed) f.el.remove(); feed.length = 0;
        for (const a of arcs) a.t = -1e9; for (const p of pips) p.t = -1e9;
        lastObjId = null; lastObjText = ''; flashUntil = 0; E.objFlash.classList.remove('is-on');
        for (const q of toasts) q.el.remove(); toasts.length = 0;
      });
    },
    frame(c) {
      if (!root) return;
      const s = c.state, on = s.mode === 'playing';
      root.classList.toggle('is-on', on);
      setStyle(root, 'visibility', on ? 'visible' : 'hidden');
      updateFeedAndToasts();
      if (!on) return;
      const scale = String(s.settings.hudScale || 1);
      if (root._scale !== scale) { root._scale = scale; root.style.setProperty('--hud-scale', scale); toastHost.style.setProperty('--hud-scale', scale); }
      let def = null; try { def = c.services.weapons?.currentDef?.(); } catch { /* weapons optional */ }
      const heading = headingOf(s.player.yaw || 0);
      const cur = updateObjective(s);
      const marker = s.objectives.find((o) => o.status === 'active' && o.marker)?.marker || null;
      updateCompass(s, heading, marker);
      updateHealth(s);
      updateAmmo(s, def);
      updateCrosshair(s, def);
      updateArcs(heading);
      updatePrompt(s);
      updateGrenadeWarning(s, heading);
      updateMarker(s, marker);
      if (hitTimer && now() - hitTimer > 600) { E.hit.classList.remove('pop'); hitTimer = 0; }
      void cur;
    },
  };
}
