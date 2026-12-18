// Cinematic direction for BLACK MERIDIAN (agent M3).
//
//   buildShot(spec, env)          spline camera moves built from level markers
//     flyIn  high establishing shot that sweeps down and settles into the player's eyes
//     orbit  slow push-in arc around a marker, finishing on the player's side
//     pan    lateral dolly between two markers (or from the player to a marker)
//   createCinematicOverlay(ctx)   letterbox bars, fade-to-black, act card, mission title card
//   createCinematicDirector(ctx)  queueing, 'cutscene' mode, skip input, cinematic:* events
//                                 and the seamless hand-back to first person
//
// View-only module (imported by cameraFx). Nothing here touches the DOM at import time;
// the overlay builds its elements lazily the first time it is needed.
import * as THREE from 'three';

const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const REF_ASPECT = 16 / 9;

// ---------------------------------------------------------------- math helpers
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const clamp01 = (x) => clamp(x, 0, 1);
export const sstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
export const ease = {
  linear: (t) => t,
  smoother: (t) => t * t * t * (t * (t * 6 - 15) + 10),
  inOutSine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
};
// CatmullRomCurve3.getPointAt(1) can overshoot its point table by a float ulp; stay just inside.
const U = (u) => clamp(u, 0, 0.999999);
const wrapAngle = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

/** Horizontal FOV on a reference aspect -> vertical FOV (three.js PerspectiveCamera.fov). */
export function vFovFromH(hDeg, aspect = REF_ASPECT) {
  return (2 * Math.atan(Math.tan((hDeg * DEG) / 2) / aspect)) / DEG;
}

/** 1D gradient noise (Perlin-style), roughly -1..1, smooth. Seed with any number. */
export function createNoise1D(seed = 1) {
  const g = new Float32Array(256);
  let s = (Math.abs(Math.floor(seed * 2147483646)) % 2147483646) + 1;
  for (let i = 0; i < 256; i++) { s = (s * 16807) % 2147483647; g[i] = (s / 2147483647) * 2 - 1; }
  return (x) => {
    const i = Math.floor(x), f = x - i;
    const a = g[i & 255] * f, b = g[(i + 1) & 255] * (f - 1);
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    return (a + (b - a) * u) * 2;
  };
}

const _m = new THREE.Matrix4();
/** Camera orientation looking from `pos` at `target` (camera -Z toward target). */
export function lookQuat(pos, target, out = new THREE.Quaternion()) {
  if (pos.distanceToSquared(target) < 1e-8) return out;
  _m.lookAt(pos, target, UP);
  return out.setFromRotationMatrix(_m);
}

const _qRoll = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);
function applyRoll(q, roll) {
  if (Math.abs(roll) < 1e-6) return q;
  _qRoll.setFromAxisAngle(_zAxis, roll);
  return q.multiply(_qRoll);
}

const vec = (m, dy = 0) => new THREE.Vector3(m.x, (m.y || 0) + dy, m.z);
const forwardFromYaw = (yaw) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
const rightFromYaw = (yaw) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

// ---------------------------------------------------------------- shots
/**
 * Build a camera move.
 * @param {object} spec  {shot:'flyIn'|'orbit'|'pan', marker, duration, to?, from?, radius?, height?, sweep?, side?, fov? (vertical lens)}
 * @param {object} env   {eye:Vector3, yaw, pitch, marker(name)->{x,y,z}|null, clearance?(origin, dir, maxDist)->free distance}
 * @returns {{kind, duration, endsAtEye, sample(t, live, out)}}
 *   live/out: {position:Vector3, quaternion:Quaternion, fov (vertical degrees)}
 */
export function buildShot(spec = {}, env) {
  const kind = spec.shot === 'orbit' || spec.shot === 'pan' ? spec.shot : 'flyIn';
  if (kind === 'orbit') return buildOrbit(spec, env);
  if (kind === 'pan') return buildPan(spec, env);
  return buildFlyIn(spec, env);
}

function freeDistance(env, origin, dir, maxDist) {
  if (!env.clearance) return maxDist;
  try { const d = env.clearance(origin, dir, maxDist); return Number.isFinite(d) ? Math.min(d, maxDist) : maxDist; } catch { return maxDist; }
}

/** Keep establishing positions over the playable map (inset), so shots never show the world's edge. */
function keepInBounds(env, v, inset = 3) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return v;
  const lo = (a) => (Number.isFinite(a) ? a + inset : -Infinity), hi = (a) => (Number.isFinite(a) ? a - inset : Infinity);
  if (hi(b.max.x) > lo(b.min.x)) v.x = clamp(v.x, lo(b.min.x), hi(b.max.x));
  if (hi(b.max.z) > lo(b.min.z)) v.z = clamp(v.z, lo(b.min.z), hi(b.max.z));
  return v;
}

function inBounds(env, v, inset = 0) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return true;
  return v.x >= b.min.x + inset && v.x <= b.max.x - inset && v.z >= b.min.z + inset && v.z <= b.max.z - inset;
}

/** Horizontal distance from p to the bounds edge going along -dir (behind). */
function roomBehind(env, p, dir) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return Infinity;
  let t = Infinity;
  const dx = -dir.x, dz = -dir.z;
  if (dx > 1e-6) t = Math.min(t, (b.max.x - p.x) / dx); else if (dx < -1e-6) t = Math.min(t, (b.min.x - p.x) / dx);
  if (dz > 1e-6) t = Math.min(t, (b.max.z - p.z) / dz); else if (dz < -1e-6) t = Math.min(t, (b.min.z - p.z) / dz);
  return Math.max(0, t);
}

function resolveMarker(env, name) {
  if (!name || typeof name !== 'string') return null;
  try { return env.marker?.(name) || null; } catch { return null; }
}

/** Heading (yaw convention) change rate along a curve, for banking into turns. */
function bankAt(curve, u, k, max) {
  const a = curve.getTangentAt(U(u - 0.012)), b = curve.getTangentAt(U(u + 0.012));
  if (Math.hypot(a.x, a.z) < 0.2 || Math.hypot(b.x, b.z) < 0.2) return 0;
  const ha = Math.atan2(-a.x, -a.z), hb = Math.atan2(-b.x, -b.z);
  return clamp(wrapAngle(hb - ha) / 0.024 * k, -max, max);
}

function buildFlyIn(spec, env) {
  const duration = Math.max(2.5, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const F = forwardFromYaw(env.yaw), R = rightFromYaw(env.yaw);
  const m = resolveMarker(env, spec.marker);
  const M = m ? vec(m, 1.2) : E.clone().addScaledVector(F, 32).setY(E.y - 0.4);
  const toM = M.clone().sub(E); toM.y = 0;
  const d = clamp(toM.length(), 20, 90);

  // Plan the establishing position. Preferred: high and behind, on the side opposite the
  // point of interest so the sweep crosses it (parallax). When the player starts with their
  // back to the map edge, swing the start round to the side (or ahead) so the camera stays
  // over the playable area, then let the spline wrap round behind the head.
  const at = (theta, r, y) => E.clone().addScaledVector(F, Math.cos(theta) * r).addScaledVector(R, Math.sin(theta) * r).addScaledVector(UP, y);
  const r0 = Math.hypot(30 + d * 0.35, 18 + d * 0.2), y0 = 26 + d * 0.22;
  const r1 = Math.hypot(16 + d * 0.1, 9), y1 = 10.5;
  const prefer = spec.side === 1 || spec.side === -1 ? spec.side : (toM.dot(R) > 0 ? -1 : 1);
  const plan = (sgn) => {
    const t0 = [149, 125, 100, 75, 50].map((a) => a * sgn * DEG).find((t) => inBounds(env, at(t, r0, y0), 3));
    const t1 = [155, 135, 115, 95, 75, 55].map((a) => a * sgn * DEG).find((t) => inBounds(env, at(t, r1, y1), 2));
    const th0 = t0 ?? 149 * sgn * DEG, th1 = t1 ?? 155 * sgn * DEG;
    const p1 = at(th1, r1, y1), dir = p1.clone().sub(E), L = dir.length();
    const free = freeDistance(env, E, dir.normalize(), L) / L;
    const score = (t0 !== undefined ? 2 : 0) + (t1 !== undefined ? 1 : 0) + free - Math.abs(149 * DEG - Math.abs(th0)) * 0.3 + (sgn === prefer ? 0.08 : 0);
    return { sgn, th0, th1, score };
  };
  const best = spec.side === 1 || spec.side === -1 ? plan(spec.side) : [plan(prefer), plan(-prefer)].sort((a, b) => b.score - a.score)[0];
  const side = best.sgn;

  // How far behind the head can the final glide start without passing through a wall?
  const backDir = F.clone().negate().addScaledVector(R, side * 0.14).addScaledVector(UP, 0.18).normalize();
  const backFree = Math.min(freeDistance(env, E, backDir, 7), roomBehind(env, E, F));
  const lowBack = clamp(backFree * 0.75, 1.4, 5.5);

  const pts = [
    keepInBounds(env, at(best.th0, r0, y0)),
    keepInBounds(env, at(best.th1, r1, y1), 2),
    E.clone().addScaledVector(F, -lowBack).addScaledVector(R, side * lowBack * 0.14).addScaledVector(UP, lowBack * 0.2),
    E.clone().addScaledVector(F, -Math.min(0.8, lowBack * 0.4)).addScaledVector(UP, 0.06),
    E.clone(),
  ];
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const aheadDist = 30;
  const endLook = E.clone().addScaledVector(F, aheadDist).addScaledVector(UP, Math.tan(env.pitch || 0) * aheadDist);
  const startFov = Number(spec.fov) || 34;
  const target = new THREE.Vector3(), qLook = new THREE.Quaternion(), offset = new THREE.Vector3();

  return {
    kind: 'flyIn', duration, endsAtEye: true,
    sample(t, live, out) {
      const u = ease.smoother(clamp01(t / duration));
      curve.getPointAt(U(u), out.position);
      // follow the live eye in case the player was nudged during the shot
      const w = sstep(0.5, 1, u);
      offset.copy(live.position).sub(E).multiplyScalar(w);
      out.position.add(offset);
      target.copy(M).lerp(endLook, sstep(0.12, 0.85, u)).add(offset);
      lookQuat(out.position, target, qLook);
      applyRoll(qLook, bankAt(curve, u, 0.05, 6 * DEG) * (1 - sstep(0.5, 0.9, u)));
      out.quaternion.copy(qLook).slerp(live.quaternion, sstep(0.58, 0.985, u));
      out.fov = THREE.MathUtils.lerp(startFov, live.fov, sstep(0.4, 1, u));
      out.settle = sstep(0.6, 1, u); // 0 = full cinematic, 1 = first person (handheld noise fades)
      return out;
    },
  };
}

function buildOrbit(spec, env) {
  const duration = Math.max(2, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const m = resolveMarker(env, spec.marker);
  const C = m ? vec(m, 1.4) : E.clone();
  const radius = Number(spec.radius) || 13;
  const height = Number(spec.height) || 5;
  const sweep = (Number(spec.sweep) || 80) * DEG;
  // End roughly on the side the player stands, so the hand-back flight is short.
  const back = forwardFromYaw(env.yaw).negate();
  const aPlayer = Math.hypot(E.x - C.x, E.z - C.z) > 1 ? Math.atan2(E.x - C.x, E.z - C.z) : Math.atan2(back.x, back.z);
  const dir = spec.side === -1 ? -1 : 1;
  const a0 = aPlayer + dir * sweep, a1 = aPlayer + dir * sweep * 0.12;
  const N = 9;
  const arc = (rot) => {
    const out = [];
    for (let i = 0; i < N; i++) {
      const k = i / (N - 1);
      out.push({ a: a0 + (a1 - a0) * k + rot, r: radius * (1 - 0.14 * k), h: height + 1.6 * (1 - k) });
    }
    return out;
  };
  // Clutter between the lens and the subject: first rotate the arc to the clearest sector
  // (staying near the player's side), then lift the whole arc (one height, so the move stays
  // level and smooth), and only then pull individual points in.
  const clear = (sm, lift) => {
    const off = new THREE.Vector3(Math.sin(sm.a) * sm.r, sm.h + lift - 1.4, Math.cos(sm.a) * sm.r);
    const L = off.length();
    return freeDistance(env, C, off.normalize(), L) >= L - 0.4;
  };
  let samples = arc(0);
  if (env.clearance) {
    let bestScore = -Infinity;
    for (const deg of [0, 30, -30, 60, -60, 100, -100, 150, -150, 180]) {
      const cand = arc(deg * DEG);
      const score = cand.reduce((n, sm) => n + (clear(sm, 0) ? 1 : 0) + (clear(sm, 5) ? 0.5 : 0), 0)
        - Math.abs(deg) / 180 * 1.5
        - cand.reduce((n, sm) => n + (inBounds(env, new THREE.Vector3(C.x + Math.sin(sm.a) * sm.r, 0, C.z + Math.cos(sm.a) * sm.r), 1) ? 0 : 2), 0);
      if (score > bestScore + 1e-6) { bestScore = score; samples = cand; }
    }
  }
  let lift = 0;
  for (const l of [0, 3, 6, 10, 14]) { lift = l; if (samples.every((sm) => clear(sm, l))) break; }
  for (const sm of samples) {
    if (clear(sm, lift)) continue;
    const off = new THREE.Vector3(Math.sin(sm.a) * sm.r, sm.h + lift - 1.4, Math.cos(sm.a) * sm.r);
    const L = off.length();
    sm.r = Math.max(3, sm.r * (freeDistance(env, C, off.normalize(), L) / L) * 0.85);
  }
  for (let pass = 0; pass < 2; pass++) {
    const rs = samples.map((sm) => sm.r);
    for (let i = 1; i < N - 1; i++) samples[i].r = Math.min(rs[i], (rs[i - 1] + 2 * rs[i] + rs[i + 1]) / 4);
  }
  const pts = samples.map((sm) => keepInBounds(env, new THREE.Vector3(C.x + Math.sin(sm.a) * sm.r, C.y - 1.4 + sm.h + lift, C.z + Math.cos(sm.a) * sm.r), 1));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const lens = Number(spec.fov) || 31;
  const target = new THREE.Vector3();
  return {
    kind: 'orbit', duration, endsAtEye: false,
    sample(t, live, out) {
      const u = ease.inOutSine(clamp01(t / duration));
      curve.getPointAt(U(u), out.position);
      target.copy(C).addScaledVector(UP, -0.4 * u);
      lookQuat(out.position, target, out.quaternion);
      applyRoll(out.quaternion, -dir * 1.2 * DEG * Math.sin(Math.PI * u));
      out.fov = lens - 3 * u;
      out.settle = 0;
      return out;
    },
  };
}

function parsePanMarkers(spec) {
  if (Array.isArray(spec.markers) && spec.markers.length >= 2) return [spec.markers[0], spec.markers[spec.markers.length - 1]];
  if (spec.from || spec.to) return [spec.from || null, spec.to || spec.marker || null];
  if (typeof spec.marker === 'string' && /[>,|]/.test(spec.marker)) {
    const parts = spec.marker.split(/\s*[>,|]\s*/).filter(Boolean);
    if (parts.length >= 2) return [parts[0], parts[parts.length - 1]];
  }
  return [null, spec.marker || null];
}

function buildPan(spec, env) {
  const duration = Math.max(2, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const [na, nb] = parsePanMarkers(spec);
  const ma = resolveMarker(env, na), mb = resolveMarker(env, nb);
  const A = ma ? vec(ma, 1.2) : E.clone().setY(E.y - 0.45);
  let B = mb ? vec(mb, 1.2) : A.clone().addScaledVector(forwardFromYaw(env.yaw), 40);
  const D = B.clone().sub(A); D.y = 0;
  let L = D.length();
  if (L < 4) { B = A.clone().addScaledVector(forwardFromYaw(env.yaw), 30); D.copy(B).sub(A); D.y = 0; L = D.length(); }
  D.normalize();
  const off = clamp(8 + L * 0.18, 8, 26);
  const h = clamp(5 + L * 0.06, 5, 14);
  let side = spec.side === 1 || spec.side === -1 ? spec.side : 1;
  const N = (s) => new THREE.Vector3(-D.z * s, 0, D.x * s);
  const mid = A.clone().lerp(B, 0.5);
  if (spec.side === undefined) {
    const free = (s) => freeDistance(env, mid, N(s).addScaledVector(UP, h / off).normalize(), Math.hypot(off, h));
    if (free(-1) > free(1) + 2) side = -1;
  }
  const n = N(side);
  const pts = [
    A.clone().addScaledVector(n, off).addScaledVector(UP, h).addScaledVector(D, -2),
    mid.clone().addScaledVector(n, off * 1.1).addScaledVector(UP, h * 1.06),
    B.clone().addScaledVector(n, off * 0.9).addScaledVector(UP, h * 0.88).addScaledVector(D, 1),
  ].map((v) => keepInBounds(env, v, 1));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const lens = Number(spec.fov) || 30;
  const target = new THREE.Vector3();
  return {
    kind: 'pan', duration, endsAtEye: false,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      const u = ease.inOutSine(k);
      curve.getPointAt(U(u), out.position);
      // the look target leads the dolly slightly, like an operator anticipating the move
      target.copy(A).lerp(B, ease.inOutSine(clamp01(k * 1.08 - 0.02)));
      lookQuat(out.position, target, out.quaternion);
      out.fov = lens;
      out.settle = 0;
      return out;
    },
  };
}

// ---------------------------------------------------------------- overlay (DOM)
const STYLE_ID = 'bm-cinematic-style';
const FONT_ID = 'bm-cinematic-fonts';
const COND = '"Barlow Condensed","Arial Narrow","Roboto Condensed",sans-serif';
const BODY = '"Barlow","Inter",system-ui,sans-serif';
const CSS = `
.bmc-root{position:fixed;inset:0;pointer-events:none;z-index:70;overflow:hidden;color:#e8e2d0;font-family:${BODY};-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.bmc-bar{position:absolute;left:0;right:0;height:var(--bmc-bar,12.8vh);background:#000;transition:transform .9s cubic-bezier(.22,.61,.36,1);will-change:transform}
.bmc-top{top:0;transform:translateY(-101%)}
.bmc-bottom{bottom:0;transform:translateY(101%)}
.bmc-root.bars .bmc-top,.bmc-root.bars .bmc-bottom{transform:translateY(0)}
.bmc-fade{position:absolute;inset:0;background:#000;opacity:0;transition:opacity var(--bmc-fade,400ms) ease}
.bmc-skip{position:absolute;right:3.4vw;top:50%;transform:translateY(-50%);display:flex;align-items:center;gap:10px;font:500 12px/1 ${COND};letter-spacing:.16em;text-transform:uppercase;color:#8d8a80;opacity:0;transition:opacity .5s ease}
.bmc-skip.on{opacity:.9}
.bmc-key{border:1px solid rgba(232,226,208,.32);padding:5px 8px 4px;color:#e8e2d0;letter-spacing:.12em}
.bmc-act{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;opacity:0;transition:opacity 1.1s ease}
.bmc-act.on{opacity:1}
.bmc-act-label{font:500 14px/1 ${COND};letter-spacing:.62em;padding-left:.62em;text-transform:uppercase;color:#d4a24c}
.bmc-act-rule{width:72px;height:1px;background:rgba(232,226,208,.3);margin:24px 0 22px;transform:scaleX(0);transition:transform 1.5s cubic-bezier(.22,.61,.36,1) .3s}
.bmc-act.on .bmc-act-rule{transform:scaleX(1)}
.bmc-act-title{font:600 clamp(44px,6.2vw,104px)/.95 ${COND};text-transform:uppercase;letter-spacing:.09em;padding-left:.09em;color:#e8e2d0;transition:letter-spacing 5s cubic-bezier(.16,.7,.3,1),padding-left 5s cubic-bezier(.16,.7,.3,1)}
.bmc-act.on .bmc-act-title{letter-spacing:.14em;padding-left:.14em}
.bmc-act-summary{max-width:32em;margin-top:28px;padding:0 24px;font:italic 400 16px/1.6 ${BODY};color:#8d8a80;opacity:0;transition:opacity 1.4s ease 1.1s}
.bmc-act.on .bmc-act-summary{opacity:1}
.bmc-title{position:absolute;left:7vw;bottom:19vh;max-width:min(62vw,780px);opacity:0;transform:translateY(12px);transition:opacity 1.2s ease,transform 1.8s cubic-bezier(.16,.7,.3,1)}
.bmc-title.on{opacity:1;transform:translateY(0)}
.bmc-title.out{opacity:0;transform:translateY(0);transition:opacity 1s ease}
.bmc-title.quick{transition:opacity .3s ease}
.bmc-kicker{display:flex;align-items:center;gap:14px;font:500 13px/1 ${COND};letter-spacing:.3em;text-transform:uppercase;color:#8d8a80;margin:0 0 16px 2px}
.bmc-kicker b{color:#d4a24c;font-weight:600;letter-spacing:.14em}
.bmc-kicker i{display:block;width:38px;height:1px;background:rgba(212,162,76,.75)}
.bmc-name{font:600 clamp(44px,5.4vw,90px)/.9 ${COND};text-transform:uppercase;letter-spacing:.12em;color:#e8e2d0;text-shadow:0 2px 28px rgba(0,0,0,.6);transition:letter-spacing 3.6s cubic-bezier(.16,.7,.3,1);white-space:nowrap}
.bmc-title.on .bmc-name,.bmc-title.out .bmc-name{letter-spacing:.045em}
.bmc-rule{height:1px;width:100%;max-width:440px;background:linear-gradient(90deg,rgba(232,226,208,.5),rgba(232,226,208,0));margin:20px 0 14px;transform-origin:0 50%;transform:scaleX(0);transition:transform 1.4s cubic-bezier(.22,.61,.36,1) .5s}
.bmc-title.on .bmc-rule,.bmc-title.out .bmc-rule{transform:scaleX(1)}
.bmc-lines{font:400 16px/1.7 ${BODY};letter-spacing:.02em;color:#e8e2d0;text-shadow:0 1px 12px rgba(0,0,0,.8);font-variant-numeric:tabular-nums;margin-left:2px}
.bmc-line{min-height:1.7em;white-space:pre}
.bmc-line .dim{color:#a39f93}
.bmc-line.typing::after{content:"";display:inline-block;width:2px;height:.9em;margin-left:3px;vertical-align:-.08em;background:#d4a24c}
.bmc-title.ingame{bottom:24vh}
.bmc-title.ingame .bmc-name{font-size:clamp(34px,3.8vw,64px)}
@media (max-width:720px){.bmc-title{left:6vw}.bmc-lines{font-size:14px}}
`;

const isStub = (s) => typeof s !== 'string' || !s.trim() || /^stub\b/i.test(s.trim());

function findAct(campaign, mission) {
  const acts = campaign?.acts || [];
  return acts.find((a) => a?.missions?.includes?.(mission.id)) || acts.find((a) => a?.id === mission.act) || null;
}

/** {label:'Act I', title:'The Manifest', summary} from either the rich or the stub act shape. */
export function describeAct(act) {
  if (!act) return null;
  let label = act.label || (act.numeral ? `Act ${act.numeral}` : '');
  let title = act.title || act.name || '';
  const split = String(title).split(/\s+[—–-]\s+/);
  if (split.length >= 2 && /^act\b/i.test(split[0])) { label = label || split[0]; title = split.slice(1).join(' — '); }
  if (!label && act.id) label = `Act ${['', 'I', 'II', 'III', 'IV', 'V'][act.id] || act.id}`;
  return { label, title, summary: isStub(act.summary) ? '' : act.summary || act.tagline || '' };
}

/** True when `mission` opens its act (act.missions[0], else first campaign mission with that act). */
export function isFirstOfAct(campaign, mission) {
  if (!mission) return false;
  const act = findAct(campaign, mission);
  if (act?.missions?.length) return act.missions[0] === mission.id;
  const first = (campaign?.missions || []).find((m) => m.act === mission.act);
  return !!first && first.id === mission.id;
}

/** Text for the mission title card. Pure; tolerant of stub data. */
export function describeMission(ctx, mission) {
  const campaign = ctx.campaign || {};
  const missions = campaign.missions || [];
  const idx = missions.findIndex((m) => m.id === mission.id);
  const act = describeAct(findAct(campaign, mission));
  const level = ctx.levels?.[mission.levelId] || (ctx.level?.id === mission.levelId ? ctx.level : null);
  let location = mission.location;
  if (isStub(location) || location === mission.levelId) location = level?.name || '';
  const player = campaign.characters?.adair;
  const lines = [];
  if (!isStub(mission.dateline)) lines.push([{ text: mission.dateline }]);
  if (player?.name) lines.push(player.callsign ? [{ text: player.name }, { text: `   ${player.callsign}`, dim: true }] : [{ text: player.name }]);
  if (location) lines.push([{ text: location, dim: true }]);
  return {
    number: idx >= 0 ? String(idx + 1).padStart(2, '0') : '',
    actTitle: act?.title || '',
    title: mission.title || '',
    lines,
  };
}

export function createCinematicOverlay(ctx) {
  let root = null, top = null, bottom = null, fade = null, skip = null, actEl = null, titleEl = null;
  let title = null; // {lines, start, el lines, revealed}
  let titleTimers = [];
  let barsOn = false;
  const hasDom = () => typeof document !== 'undefined' && !ctx.headless;

  function ensure() {
    if (root || !hasDom()) return !!root;
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement('style');
      st.id = STYLE_ID; st.textContent = CSS;
      document.head.appendChild(st);
    }
    const hasBarlow = [...document.querySelectorAll('link[href*="fonts.googleapis"]')].some((l) => /Barlow/.test(l.href));
    if (!hasBarlow && !document.getElementById(FONT_ID)) {
      const l = document.createElement('link');
      l.id = FONT_ID; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;600&family=Barlow:ital,wght@0,400;0,500;1,400&display=swap';
      document.head.appendChild(l);
    }
    root = document.createElement('div');
    root.className = 'bmc-root';
    root.style.pointerEvents = 'none'; // beats "#ui > *{pointer-events:auto}"
    root.setAttribute('aria-hidden', 'true');
    top = el('div', 'bmc-bar bmc-top');
    bottom = el('div', 'bmc-bar bmc-bottom');
    fade = el('div', 'bmc-fade');
    skip = el('div', 'bmc-skip');
    const key = el('span', 'bmc-key'); key.textContent = 'Space';
    const lab = el('span', ''); lab.textContent = 'Skip';
    skip.append(key, lab);
    bottom.appendChild(skip);
    actEl = el('div', 'bmc-act');
    titleEl = el('div', 'bmc-title');
    root.append(top, bottom, titleEl, fade, actEl);
    (ctx.uiRoot || document.body).appendChild(root);
    layout();
    return true;
  }
  function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }

  let lastW = 0, lastH = 0;
  function layout() {
    if (!root || typeof window === 'undefined') return;
    const w = window.innerWidth, h = window.innerHeight;
    if (w === lastW && h === lastH) return;
    lastW = w; lastH = h;
    // 2.39:1 scope framing, never thinner than 8% of the screen
    const bar = Math.max(h * 0.08, (h - w / 2.39) / 2);
    root.style.setProperty('--bmc-bar', `${Math.round(bar)}px`);
  }

  function clearTitleTimers() { for (const t of titleTimers) clearTimeout(t); titleTimers = []; }

  const api = {
    get element() { return root; },
    setBars(on) {
      if (!ensure() || on === barsOn) return;
      barsOn = on;
      layout();
      root.classList.toggle('bars', on);
    },
    /** Fade-to-black layer: opacity 0..1 over ms. */
    setFade(opacity, ms = 400) {
      if (!ensure()) return;
      fade.style.setProperty('--bmc-fade', `${Math.max(0, ms)}ms`);
      fade.style.transitionDuration = `${Math.max(0, ms)}ms`;
      fade.style.opacity = String(clamp01(opacity));
    },
    setSkipHint(on, keyLabel) {
      if (!ensure()) return;
      if (keyLabel) skip.firstChild.textContent = keyLabel;
      skip.classList.toggle('on', !!on);
    },
    showAct(info) {
      if (!ensure() || !info) return;
      actEl.textContent = '';
      const lab = el('div', 'bmc-act-label'); lab.textContent = info.label || '';
      const rule = el('div', 'bmc-act-rule');
      const ttl = el('div', 'bmc-act-title'); ttl.textContent = info.title || '';
      actEl.append(lab, rule, ttl);
      if (info.summary) { const s = el('div', 'bmc-act-summary'); s.textContent = info.summary; actEl.appendChild(s); }
      actEl.classList.remove('on');
      void actEl.offsetWidth; // restart transitions
      actEl.classList.add('on');
    },
    hideAct() { if (actEl) actEl.classList.remove('on'); },
    /**
     * Mission title card. info from describeMission(). opts {ingame, hold (s)}.
     * Lines type on, driven by api.update(dt) so the reveal follows game frames.
     */
    showTitle(info, opts = {}) {
      if (!ensure() || !info) return;
      clearTitleTimers();
      titleEl.textContent = '';
      titleEl.className = 'bmc-title' + (opts.ingame ? ' ingame' : '');
      const kick = el('div', 'bmc-kicker');
      if (info.number) { const b = el('b', ''); b.textContent = info.number; kick.appendChild(b); }
      if (info.number && (info.actTitle || opts.kicker)) kick.appendChild(el('i', ''));
      const kt = opts.kicker || info.actTitle;
      if (kt) { const s = el('span', ''); s.textContent = kt; kick.appendChild(s); }
      const name = el('div', 'bmc-name'); name.textContent = info.title;
      const rule = el('div', 'bmc-rule');
      const lines = el('div', 'bmc-lines');
      const lineEls = info.lines.map(() => { const l = el('div', 'bmc-line'); lines.appendChild(l); return l; });
      titleEl.append(kick, name, rule, lines);
      void titleEl.offsetWidth;
      titleEl.classList.add('on');
      title = { info, lineEls, t: 0, shown: info.lines.map(() => -1), hold: opts.hold ?? 7.5, out: false };
    },
    hideTitle(quick = false) {
      if (!titleEl || !title) return;
      titleEl.classList.toggle('quick', !!quick);
      titleEl.classList.remove('on');
      titleEl.classList.add('out');
      const t = title; title = null;
      // finish any half-typed line so the fade-out reads cleanly
      t.lineEls.forEach((l, i) => { if (t.shown[i] >= 0) renderLine(l, t.info.lines[i], Infinity, false); });
      titleTimers.push(setTimeout(() => { if (!title && titleEl) titleEl.textContent = ''; }, quick ? 400 : 1200));
    },
    get titleVisible() { return !!title; },
    /** Per-frame: typewriter reveal and automatic fade-out. */
    update(dt) {
      if (root) layout();
      if (!title) return;
      title.t += dt;
      const t = title.t;
      const CHAR = 0.034, START = 1.25, GAP = 0.32;
      let at = START;
      for (let i = 0; i < title.info.lines.length; i++) {
        const segs = title.info.lines[i];
        const total = segs.reduce((n, s) => n + s.text.length, 0);
        const n = t < at ? -1 : Math.min(total, Math.floor((t - at) / CHAR));
        if (n !== title.shown[i]) {
          title.shown[i] = n;
          if (n >= 0) renderLine(title.lineEls[i], segs, n, n < total);
        }
        at += total * CHAR + GAP;
      }
      if (t >= Math.max(title.hold, at + 2.2)) api.hideTitle(false);
    },
    /** Instantly clear everything (mission reload, teardown). */
    reset() {
      clearTitleTimers();
      title = null;
      if (!root) return;
      barsOn = false;
      root.classList.remove('bars');
      api.setFade(0, 0);
      skip.classList.remove('on');
      actEl.classList.remove('on');
      titleEl.className = 'bmc-title';
      titleEl.textContent = '';
    },
  };

  function renderLine(lineEl, segs, n, typing) {
    lineEl.textContent = '';
    let left = n;
    for (const s of segs) {
      if (left <= 0) break;
      const part = s.text.slice(0, left);
      left -= part.length;
      if (s.dim) { const sp = document.createElement('span'); sp.className = 'dim'; sp.textContent = part; lineEl.appendChild(sp); }
      else lineEl.appendChild(document.createTextNode(part));
    }
    lineEl.classList.toggle('typing', !!typing);
  }

  return api;
}

// ---------------------------------------------------------------- director
const PRELUDE = 5.6;           // act card on black before an act's first establishing shot
const SKIP_FADE = 0.3;         // fade to black when the player skips
const SKIP_GUARD = 0.6;        // ignore skip input for the first moments (stray clicks)

/**
 * Orchestrates cinematics. cameraFx owns the first-person pose and hands it in each frame.
 * hooks: { firstPerson() -> {position, quaternion, fov} (current FP pose, effects included) }
 */
export function createCinematicDirector(ctx, hooks = {}) {
  const overlay = createCinematicOverlay(ctx);
  const queue = [];
  let cur = null;
  let titleShownFor = null;
  let pendingTitle = null;     // {delay} — in-game title card when a mission has no intro cinematic
  let finishing = false;
  const noise = [createNoise1D(Math.random()), createNoise1D(Math.random()), createNoise1D(Math.random())];
  let clock = 0;
  const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 50, settle: 0 };
  const retFrom = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 50 };
  const tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
  const b0 = new THREE.Vector3(), b1 = new THREE.Vector3(), b2 = new THREE.Vector3(), b3 = new THREE.Vector3(), fwd = new THREE.Vector3();

  const settings = () => ctx.state?.settings || {};
  // the first-person weapon is hidden for the whole run of (possibly chained) shots
  let vmHidden = false, vmPrev = true;
  const hideViewmodel = () => { if (!vmHidden && ctx.vm?.scene) { vmPrev = ctx.vm.scene.visible; ctx.vm.scene.visible = false; vmHidden = true; } };
  const showViewmodel = () => { if (vmHidden) { if (ctx.vm?.scene) ctx.vm.scene.visible = vmPrev !== false; vmHidden = false; } };
  const mode = () => ctx.state?.mode;

  // ---- skip input (DOM, attached only while a cinematic owns the 'cutscene' mode)
  let detachInput = null;
  function attachInput() {
    if (detachInput || typeof window === 'undefined' || ctx.headless) return;
    const onKey = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter') { if (e.code === 'Space') e.preventDefault(); api.skip(); }
    };
    const onDown = (e) => { if (e.button === 0) api.skip(); };
    // Esc while pointer-locked is swallowed by the browser (it only releases the lock), so
    // treat losing the lock mid-shot as the same request.
    const onLock = () => { if (typeof document !== 'undefined' && !document.pointerLockElement && cur?.wasLocked) api.skip(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    if (typeof document !== 'undefined') document.addEventListener('pointerlockchange', onLock);
    detachInput = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      if (typeof document !== 'undefined') document.removeEventListener('pointerlockchange', onLock);
      detachInput = null;
    };
  }

  function envFor(live) {
    tmpE.setFromQuaternion(live.quaternion, 'YXZ');
    const p = ctx.state?.player;
    return {
      eye: live.position.clone(),
      yaw: p ? p.yaw : tmpE.y,
      pitch: p ? p.pitch : tmpE.x,
      marker: (name) => ctx.services?.level?.marker?.(name) || null,
      bounds: ctx.level?.bounds || null,
      clearance: ctx.world?.raycast ? (o, d, max) => {
        const r = ctx.world.raycast({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }, max, { enemies: false, player: false });
        return r && r.hit ? r.distance : max;
      } : null,
    };
  }

  function start(entry) {
    const live = hooks.firstPerson();
    entry.shot = buildShot(entry.spec, envFor(live));
    entry.t = 0;
    entry.phase = 'shot';
    entry.skipped = false;
    entry.wasLocked = !!ctx.input?.pointerLocked;
    const m = mode();
    entry.ownsMode = m === 'playing' || m === 'cutscene';
    if (m === 'playing') ctx.services?.game?.setMode?.('cutscene');
    hideViewmodel();

    // titles: the first cinematic of a mission carries the mission card (and the act card)
    const mission = ctx.mission;
    entry.title = null; entry.act = null;
    const wantTitle = entry.spec.titleCard !== false && entry.ownsMode && mission && titleShownFor !== mission.id;
    if (wantTitle) {
      titleShownFor = mission.id;
      pendingTitle = null;
      entry.title = describeMission(ctx, mission);
      if (entry.spec.actCard !== false && isFirstOfAct(ctx.campaign, mission)) entry.act = describeAct(findAct(ctx.campaign, mission));
    }
    cur = entry;
    if (entry.act) { entry.phase = 'prelude'; overlay.setFade(1, 0); }
    overlay.setBars(true);
    if (entry.ownsMode) attachInput();
    ctx.events?.emit('cinematic:start', { shot: entry.shot.kind, marker: entry.spec.marker || null });
    // last-resort watchdog: nothing may hold the player in a cutscene forever
    const total = (entry.act ? PRELUDE : 0) + entry.shot.duration + 6;
    entry.watchdog = typeof setTimeout !== 'undefined' ? setTimeout(() => { if (cur === entry) finish(false); }, (total + 20) * 1000) : null;
  }

  function finish(skipped) {
    const entry = cur;
    if (!entry) return;
    finishing = true;
    cur = null;
    if (entry.watchdog) clearTimeout(entry.watchdog);
    const chained = queue.length > 0;
    if (detachInput && !chained) detachInput();
    overlay.setSkipHint(false);
    overlay.hideAct();
    if (!chained) overlay.setBars(false);
    // a skipped opener still gets its title card, typed over the start of gameplay
    if (skipped && entry.title && !entry.titleShown) overlay.showTitle(entry.title, { ingame: true });
    if (entry.blackOut) overlay.setFade(0, 650);
    else overlay.setFade(0, 400);
    if (!chained) showViewmodel();
    if (entry.ownsMode && !chained && mode() === 'cutscene') {
      ctx.services?.game?.setMode?.('playing');
      // Escape releases pointer lock in the browser; with no lock the player cannot look,
      // so drop them on the pause menu (its Resume re-locks with a real click).
      const inp = ctx.input;
      if (entry.wasLocked && inp && !inp.pointerLocked && !inp.dragLook && mode() === 'playing') ctx.services?.game?.pause?.();
    }
    finishing = false;
    ctx.events?.emit('cinematic:end', { shot: entry.shot?.kind || entry.spec.shot, skipped: !!skipped });
    try { entry.onDone?.(); } catch (err) { console.error('[cameraFx] cinematic onDone threw', err); }
    if (!cur && queue.length) {
      const next = queue.shift();
      start(next);
    }
  }

  /** End the current shot; if another was queued, render its first frame right away (no pop). */
  function done(skipped, camera, live) {
    finish(skipped);
    return cur ? api.frame(0, camera) : api.applyLive(camera, live);
  }

  /** Abort without ceremony (mission reload / checkpoint restore / external mode change). */
  function abort(callDone) {
    const entry = cur;
    if (entry) {
      cur = null;
      if (entry.watchdog) clearTimeout(entry.watchdog);
    }
    showViewmodel();
    const pending = queue.splice(0);
    if (detachInput) detachInput();
    overlay.setBars(false);
    overlay.setSkipHint(false);
    overlay.hideAct();
    overlay.setFade(0, 250);
    if (entry) ctx.events?.emit('cinematic:end', { shot: entry.shot?.kind || entry.spec.shot, aborted: true });
    if (callDone) {
      for (const e of [entry, ...pending]) { if (!e) continue; try { e.onDone?.(); } catch (err) { console.error('[cameraFx] cinematic onDone threw', err); } }
    }
  }

  function handheld(q, amount) {
    if (amount <= 0) return q;
    const t = clock * 0.55;
    tmpE.set(noise[0](t) * 0.0032 * amount, noise[1](t + 31.7) * 0.0042 * amount, noise[2](t * 0.8 + 77.1) * 0.0026 * amount, 'YXZ');
    tmpQ.setFromEuler(tmpE);
    return q.multiply(tmpQ);
  }

  function cubicBezier(t, p0, p1, p2, p3, out) {
    const it = 1 - t;
    return out.copy(p0).multiplyScalar(it * it * it)
      .addScaledVector(p1, 3 * it * it * t)
      .addScaledVector(p2, 3 * it * t * t)
      .addScaledVector(p3, t * t * t);
  }

  const api = {
    overlay,
    get active() { return !!cur; },
    get current() { return cur ? { shot: cur.shot.kind, phase: cur.phase, t: cur.t, duration: cur.shot.duration } : null; },

    play(spec = {}, onDone) {
      const entry = { spec: { ...spec }, onDone: typeof onDone === 'function' ? onDone : null };
      if (cur) { queue.push(entry); return; }
      try { start(entry); } catch (err) {
        console.error('[cameraFx] could not start cinematic', err);
        if (cur === entry) abort(false);
        else if (mode() === 'cutscene') ctx.services?.game?.setMode?.('playing');
        try { entry.onDone?.(); } catch {}
      }
    },

    skip() {
      if (!cur || !cur.ownsMode || mode() === 'paused') return;
      if (cur.phase === 'skipping' || cur.t < SKIP_GUARD) return;
      cur.phase = 'skipping';
      cur.skipT = 0;
      cur.skipped = true;
      cur.blackOut = true;
      overlay.setFade(1, SKIP_FADE * 1000);
      overlay.hideAct();
      overlay.setSkipHint(false);
    },

    abort,

    /** Called by cameraFx each frame with the FP pose. Returns true when it drove the camera. */
    frame(dt, camera) {
      clock += dt;
      overlay.update(mode() === 'paused' ? 0 : dt);
      // in-game title card for missions that open without a cinematic
      if (pendingTitle && !cur && mode() === 'playing' && ctx.mission) {
        pendingTitle.delay -= dt;
        if (pendingTitle.delay <= 0) {
          pendingTitle = null;
          if (titleShownFor !== ctx.mission.id) {
            titleShownFor = ctx.mission.id;
            const info = describeMission(ctx, ctx.mission);
            const act = isFirstOfAct(ctx.campaign, ctx.mission) ? describeAct(findAct(ctx.campaign, ctx.mission)) : null;
            overlay.showTitle(info, { ingame: true, kicker: act ? [act.label, act.title].filter(Boolean).join('  ·  ') : undefined });
          }
        }
      }
      if (!cur) return false;
      const entry = cur;
      const live = hooks.firstPerson();
      const step = mode() === 'paused' ? 0 : Math.min(dt, 0.1);
      entry.t += step;
      try {
        const reduce = !!settings().reduceMotion;
        let settle = 0;
        if (entry.phase === 'prelude') {
          const t = entry.t;
          if (!entry.actShown && t >= 0.35) { entry.actShown = true; overlay.showAct(entry.act); }
          if (!entry.actHidden && t >= PRELUDE - 1.2) { entry.actHidden = true; overlay.hideAct(); }
          if (!entry.hinted && entry.ownsMode && t >= 1.2) { entry.hinted = true; overlay.setSkipHint(true); }
          if (!entry.lifted && t >= PRELUDE - 0.4) { entry.lifted = true; overlay.setFade(0, 1700); }
          entry.shot.sample(0, live, pose);
          if (t >= PRELUDE) { entry.phase = 'shot'; entry.t = 0; }
        } else if (entry.phase === 'shot') {
          const t = entry.t, dur = entry.shot.duration;
          entry.shot.sample(Math.min(t, dur), live, pose);
          settle = pose.settle || 0;
          if (entry.title && !entry.titleShown && t >= 0.6) { entry.titleShown = true; overlay.showTitle(entry.title, {}); }
          if (entry.ownsMode && !entry.hinted && t >= 1.0 && t < entry.shot.duration - 1.2) { entry.hinted = true; overlay.setSkipHint(true); }
          if (entry.shot.endsAtEye && t >= dur - 1.0 && !queue.length) { overlay.setBars(false); overlay.setSkipHint(false); }
          if (t >= dur) {
            if (entry.shot.endsAtEye || queue.length) { return done(false, camera, live); }
            // hand back to first person: fly home if close, dip to black if far
            retFrom.position.copy(pose.position); retFrom.quaternion.copy(pose.quaternion); retFrom.fov = pose.fov;
            const dist = retFrom.position.distanceTo(live.position);
            overlay.setBars(false); overlay.setSkipHint(false);
            if (dist > 38 || entry.spec.returnCut) {
              entry.phase = 'cut'; entry.cutT = 0; entry.blackOut = true;
              overlay.setFade(1, 350);
            } else {
              entry.phase = 'return'; entry.retT = 0;
              entry.retDur = clamp(0.9 + dist / 30, 1.0, 2.2);
            }
          }
        } else if (entry.phase === 'return') {
          entry.retT += step;
          const u = ease.smoother(clamp01(entry.retT / entry.retDur));
          const dist = retFrom.position.distanceTo(live.position);
          fwd.set(0, 0, -1).applyQuaternion(live.quaternion); fwd.y = 0; fwd.normalize();
          b0.copy(retFrom.position);
          b1.copy(retFrom.position).lerp(live.position, 0.3).addScaledVector(UP, Math.min(dist * 0.1, 4));
          b3.copy(live.position);
          b2.copy(live.position).addScaledVector(fwd, -Math.min(dist * 0.22, 5)).addScaledVector(UP, Math.min(dist * 0.05, 1.5));
          cubicBezier(u, b0, b1, b2, b3, pose.position);
          pose.quaternion.copy(retFrom.quaternion).slerp(live.quaternion, sstep(0.15, 1, u));
          pose.fov = THREE.MathUtils.lerp(retFrom.fov, live.fov, sstep(0.1, 1, u));
          settle = u;
          if (entry.retT >= entry.retDur) { return done(false, camera, live); }
        } else if (entry.phase === 'cut') {
          entry.cutT += step;
          pose.position.copy(retFrom.position); pose.quaternion.copy(retFrom.quaternion); pose.fov = retFrom.fov;
          if (entry.cutT >= 0.38) { return done(false, camera, live); }
        } else if (entry.phase === 'skipping') {
          entry.skipT += dt; // real time even if something paused the game
          if (entry.skipT >= SKIP_FADE + 0.05) { return done(true, camera, live); }
          // hold the last pose under the fade
        }
        if (entry.phase !== 'skipping') {
          if (!reduce) handheld(pose.quaternion, 1 - settle);
          camera.position.copy(pose.position);
          camera.quaternion.copy(pose.quaternion);
          api.setFov(camera, pose.fov);
        }
        return true;
      } catch (err) {
        console.error('[cameraFx] cinematic failed; returning control', err);
        abort(true);
        if (mode() === 'cutscene') ctx.services?.game?.setMode?.('playing');
        return api.applyLive(camera, live);
      }
    },

    applyLive(camera, live) {
      camera.position.copy(live.position);
      camera.quaternion.copy(live.quaternion);
      api.setFov(camera, live.fov);
      return true;
    },

    setFov(camera, fov) {
      if (Number.isFinite(fov) && Math.abs(camera.fov - fov) > 1e-3) { camera.fov = fov; camera.updateProjectionMatrix(); }
    },

    /** Mission (re)loaded: drop everything, titles become eligible again. */
    onMissionLoad() {
      abort(false);
      overlay.reset();
      titleShownFor = null;
      pendingTitle = null;
    },
    onCheckpointRestore() { abort(false); overlay.setBars(false); },

    /** mission:start — schedule an in-game title card if the mission opens without a cinematic. */
    onMissionStart() {
      const m = ctx.mission;
      if (!m || titleShownFor === m.id) return;
      const acts = [...(m.intro || []), ...(m.steps?.[0]?.onStart || [])];
      const hasCine = acts.some((a) => a && a.type === 'cinematic');
      pendingTitle = hasCine ? { delay: 10 } : { delay: 1.1 }; // safety net if an intro cinematic never arrives
    },

    /** Someone else moved the game out of 'cutscene' mid-shot. */
    onModeChanged(e) {
      if (!cur || finishing || !e) return;
      if (e.from === 'cutscene' && e.to !== 'paused' && e.to !== 'cutscene') abort(true);
    },

    /** Show the mission card on demand (debug / menus). */
    showMissionTitle(mission = ctx.mission, opts = {}) {
      if (!mission) return;
      overlay.showTitle(describeMission(ctx, mission), { ingame: opts.ingame !== false, ...opts });
    },

    dispose() { abort(false); if (overlay.element?.parentNode) overlay.element.parentNode.removeChild(overlay.element); },
  };
  return api;
}
