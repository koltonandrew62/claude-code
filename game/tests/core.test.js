// Core engine contracts: events, rng, state store/tracker, input edge detection, loop timing.
// Pure and fast — no game, no DOM (DOM-ish input paths use tiny EventTarget fakes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInitialState, snapshot, restore, hashState, diffState, StateTracker, allocId } from '../src/core/state.js';
import { createInput, DEFAULT_BINDINGS, ACTIONS } from '../src/core/input.js';
import { createWorld } from '../src/physics/world.js';
import { createLoop } from '../src/core/loop.js';

// ---------------------------------------------------------------- events
test('event bus delivers, records history and isolates listener errors', () => {
  const bus = new EventBus();
  const got = [];
  bus.on('x', () => { throw new Error('boom'); });
  bus.on('x', (p) => got.push(p.v));
  const origError = console.error; console.error = () => {};
  bus.emit('x', { v: 1 });
  console.error = origError;
  assert.deepEqual(got, [1]);
  assert.equal(bus.counts.x, 1);
  assert.equal(bus.history.at(-1).type, 'x');
});

test('event history is a ring buffer stamped with bus.tick; since() filters by tick and type', () => {
  const bus = new EventBus({ historySize: 4 });
  for (let i = 0; i < 6; i++) { bus.tick = i * 10; bus.emit(i % 2 ? 'odd' : 'even', { i }); }
  assert.equal(bus.history.length, 4, 'history capped at historySize');
  assert.deepEqual(bus.history.map((e) => e.payload.i), [2, 3, 4, 5], 'oldest entries dropped first');
  assert.deepEqual(bus.history.map((e) => e.tick), [20, 30, 40, 50]);
  assert.deepEqual(bus.since(30).map((e) => e.payload.i), [3, 4, 5]);
  assert.deepEqual(bus.since(0, 'odd').map((e) => e.payload.i), [3, 5]);
  assert.equal(bus.counts.even, 3, 'counts are totals, not limited by the ring');
  assert.equal(bus.counts.odd, 3);
  bus.clearHistory();
  assert.equal(bus.history.length, 0);
  assert.equal(bus.counts.even, undefined);
});

test('event bus: off/unsubscribe, once, wildcard and listener removal during emit', () => {
  const bus = new EventBus();
  const log = [];
  const off = bus.on('a', (p) => log.push(`a${p.n}`));
  bus.once('a', (p) => log.push(`once${p.n}`));
  bus.on('*', (p, type) => log.push(`*${type}`));
  const selfRemoving = () => { log.push('self'); bus.off('a', selfRemoving); };
  bus.on('a', selfRemoving);
  bus.emit('a', { n: 1 });
  bus.emit('a', { n: 2 });
  off();
  bus.emit('a', { n: 3 });
  bus.emit('b');
  assert.deepEqual(log, ['a1', 'once1', 'self', '*a', 'a2', '*a', '*a', '*b']);
  assert.deepEqual(bus.history.at(-1).payload, {}, 'payload defaults to {}');
});

// ---------------------------------------------------------------- rng
test('rng is deterministic per seed', () => {
  const a = createRng(42), b = createRng(42);
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
});

test('rng: seeds differ, getState/setState resumes the stream, helpers stay in range', () => {
  const a = createRng(1), b = createRng(2);
  assert.notEqual(a.next(), b.next());
  const r = createRng(123);
  r.next(); r.next();
  const saved = r.getState();
  const expect = [r.next(), r.next(), r.next()];
  r.setState(saved);
  assert.deepEqual([r.next(), r.next(), r.next()], expect);
  for (let i = 0; i < 500; i++) {
    const n = r.next(); assert.ok(n >= 0 && n < 1);
    const k = r.int(3, 5); assert.ok(Number.isInteger(k) && k >= 3 && k <= 5);
    const x = r.range(-2, 2); assert.ok(x >= -2 && x < 2);
    assert.ok([-1, 1].includes(r.sign()));
    assert.ok(Number.isFinite(r.gaussian()));
  }
  const seen = new Set(); for (let i = 0; i < 200; i++) seen.add(r.int(0, 2));
  assert.deepEqual([...seen].sort(), [0, 1, 2], 'int() is inclusive on both ends');
  assert.ok(['p', 'q'].includes(r.pick(['p', 'q'])));
});

// ---------------------------------------------------------------- state
test('state snapshot/restore round-trips and keeps identity', () => {
  const s = createInitialState(7);
  const snap = snapshot(s);
  s.player.hp = 5; s.enemies.push({ id: 'x' });
  const ref = s;
  restore(s, snap);
  assert.equal(ref, s);
  assert.equal(s.player.hp, 100);
  assert.equal(s.enemies.length, 0);
  assert.equal(hashState(s), hashState(snapshot(s)));
  assert.ok(diffState(snap, { ...snap, mode: 'playing' }).includes('mode'));
});

test('snapshot is a deep copy; restore drops keys missing from the snapshot and does not alias it', () => {
  const s = createInitialState(3);
  const snap = snapshot(s);
  s.player.pos.x = 9;
  assert.equal(snap.player.pos.x, 0, 'mutating state does not touch the snapshot');
  s.extraSystemData = { foo: 1 };
  restore(s, snap);
  assert.equal('extraSystemData' in s, false);
  s.player.pos.x = 4;
  assert.equal(snap.player.pos.x, 0, 'restored state does not alias the snapshot');
  assert.deepEqual(JSON.parse(JSON.stringify(createInitialState(3))), createInitialState(3), 'initial state is plain JSON');
});

test('diffState reports nested, array, added and removed paths', () => {
  const a = createInitialState(1);
  const b = snapshot(a);
  b.player.pos.x = 1;
  b.player.weaponState.recoil.pitch = 0.2;
  b.enemies.push({ id: 'en1', hp: 100 });
  b.mission.flags.gateOpen = true;
  delete b.timeOfDay;
  const d = diffState(a, b);
  for (const p of ['player.pos.x', 'player.weaponState.recoil.pitch', 'enemies.0', 'mission.flags.gateOpen', 'timeOfDay']) {
    assert.ok(d.includes(p), `missing ${p} in ${JSON.stringify(d)}`);
  }
  assert.equal(d.length, 5, JSON.stringify(d));
  assert.deepEqual(diffState(a, snapshot(a)), []);
  assert.deepEqual(diffState(1, 2), ['(root)']);
});

test('hashState covers the contractual fields and ignores the rest', () => {
  const base = createInitialState(1);
  base.enemies.push({ id: 'en1', pos: { x: 1, y: 0, z: 2 }, hp: 100, state: 'idle' });
  base.objectives.push({ id: 'o1', status: 'active' });
  const h0 = hashState(base);
  const mutations = {
    tick: (s) => { s.time.tick++; },
    mode: (s) => { s.mode = 'playing'; },
    missionId: (s) => { s.missionId = 'm01_silent_tide'; },
    pos: (s) => { s.player.pos.z -= 0.01; },
    hp: (s) => { s.player.hp -= 1; },
    yaw: (s) => { s.player.yaw += 0.001; },
    pitch: (s) => { s.player.pitch += 0.001; },
    enemyPos: (s) => { s.enemies[0].pos.x += 0.05; },
    enemyHp: (s) => { s.enemies[0].hp -= 1; },
    enemyState: (s) => { s.enemies[0].state = 'combat'; },
    objective: (s) => { s.objectives[0].status = 'complete'; },
    step: (s) => { s.mission.stepIndex++; },
  };
  for (const [name, fn] of Object.entries(mutations)) {
    const s = snapshot(base); fn(s);
    assert.notEqual(hashState(s), h0, `hash must change with ${name}`);
  }
  const s = snapshot(base);
  s.settings.fov = 99; s.stats.kills = 3; s.debug.god = true;
  assert.equal(hashState(s), h0, 'settings/stats/debug are not part of the sim hash');
  assert.match(h0, /^[0-9a-f]{8}$/);
});

test('allocId is deterministic and stored in state', () => {
  const s = createInitialState(1);
  assert.equal(allocId(s, 'en'), 'en1');
  assert.equal(allocId(s), 'e2');
  assert.equal(s.nextId, 3);
});

test('StateTracker samples every N ticks, keeps markers, caps both and clears', () => {
  const tr = new StateTracker({ every: 10, max: 3 });
  const s = createInitialState(1);
  for (let t = 0; t <= 50; t++) { s.time.tick = t; tr.sample(s); }
  const { samples, markers } = tr.export();
  assert.deepEqual(samples.map((x) => x.tick), [30, 40, 50], 'ring keeps the newest `max` samples');
  const smp = samples[0];
  for (const k of ['tick', 'hash', 'mode', 'hp', 'pos', 'enemiesAlive', 'step']) assert.ok(k in smp, `sample.${k}`);
  assert.equal(smp.hash, (() => { const c = snapshot(s); c.time.tick = 30; return hashState(c); })());
  for (let i = 0; i < 5; i++) tr.mark(i, 'm', { i });
  assert.deepEqual(markers.map((m) => m.data.i), [2, 3, 4]);
  tr.clear();
  assert.equal(tr.export().samples.length + tr.export().markers.length, 0);
});

// ---------------------------------------------------------------- input
const edges = (inp, a) => ({ down: inp.isDown(a), pressed: inp.pressed(a), released: inp.released(a) });

test('input: setVirtual edges are latched until the next tick and visible for exactly one tick', () => {
  const inp = createInput();
  inp.setVirtual('fire', true);
  assert.deepEqual(edges(inp, 'fire'), { down: true, pressed: false, released: false }, 'press not visible before beginTick');
  inp.beginTick();
  assert.deepEqual(edges(inp, 'fire'), { down: true, pressed: true, released: false });
  inp.setVirtual('fire', true); // repeat while held: no new edge
  inp.beginTick();
  assert.deepEqual(edges(inp, 'fire'), { down: true, pressed: false, released: false });
  inp.setVirtual('fire', false);
  inp.beginTick();
  assert.deepEqual(edges(inp, 'fire'), { down: false, pressed: false, released: true });
  inp.beginTick();
  assert.deepEqual(edges(inp, 'fire'), { down: false, pressed: false, released: false });
  inp.setVirtual('fire', false); // release while up: no edge
  inp.beginTick();
  assert.equal(inp.released('fire'), false);
});

test('input: tapVirtual gives press+release in one tick without holding; press+release between ticks is not lost', () => {
  const inp = createInput();
  inp.tapVirtual('reload');
  inp.beginTick();
  assert.deepEqual(edges(inp, 'reload'), { down: false, pressed: true, released: true });
  inp.beginTick();
  assert.deepEqual(edges(inp, 'reload'), { down: false, pressed: false, released: false });
  inp.setVirtual('jump', true); inp.setVirtual('jump', false);
  inp.beginTick();
  assert.deepEqual(edges(inp, 'jump'), { down: false, pressed: true, released: true });
  assert.equal(inp.pressed('fire'), false, 'other actions untouched');
});

test('input: clearVirtual releases held actions; setEnabled(false) masks everything', () => {
  const inp = createInput();
  inp.setVirtual('forward', true); inp.setVirtual('sprint', true);
  inp.beginTick();
  inp.clearVirtual();
  inp.beginTick();
  assert.deepEqual(edges(inp, 'forward'), { down: false, pressed: false, released: true });
  assert.equal(inp.released('sprint'), true);
  inp.setVirtual('fire', true); inp.beginTick();
  inp.setEnabled(false);
  assert.deepEqual(edges(inp, 'fire'), { down: false, pressed: false, released: false });
  inp.setEnabled(true);
  assert.equal(inp.isDown('fire'), false, 'disabling drops held virtual actions');
});

test('input: injectLook accumulates and consumeLook returns then clears', () => {
  const inp = createInput();
  inp.injectLook(10, -2); inp.injectLook(5, 1);
  assert.deepEqual(inp.consumeLook(), { x: 15, y: -1 });
  assert.deepEqual(inp.consumeLook(), { x: 0, y: 0 });
});

test('input: setBindings / keyFor / bindings, null restores defaults', () => {
  const inp = createInput();
  assert.deepEqual(Object.keys(DEFAULT_BINDINGS), ACTIONS);
  for (const a of ['forward', 'back', 'left', 'right', 'jump', 'crouch', 'sprint', 'fire', 'ads', 'reload', 'interact', 'weapon1', 'weapon2', 'swap', 'frag', 'tactical', 'melee', 'pause', 'objectives', 'debug']) {
    assert.ok(ACTIONS.includes(a), `contract action ${a}`);
    assert.ok(inp.keyFor(a), `default key for ${a}`);
  }
  assert.equal(inp.keyFor('interact'), 'KeyF');
  assert.equal(inp.keyFor('nope'), '');
  inp.setBindings({ interact: ['KeyE', 'KeyF'] });
  assert.equal(inp.keyFor('interact'), 'KeyE');
  assert.deepEqual(inp.bindings.interact, ['KeyE', 'KeyF']);
  assert.equal(inp.keyFor('reload'), 'KeyR', 'partial map keeps other defaults');
  inp.setBindings(null);
  assert.equal(inp.keyFor('interact'), 'KeyF');
  const custom = createInput({ bindings: { fire: ['KeyK'] } });
  assert.equal(custom.keyFor('fire'), 'KeyK');
  assert.equal(custom.keyFor('ads'), 'Mouse2');
});

test('input: physical keys map through current bindings with per-tick edges (fake DOM)', () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  const win = new EventTarget(), doc = new EventTarget(), canvas = new EventTarget();
  globalThis.window = win; globalThis.document = doc;
  const key = (type, code, extra = {}) => win.dispatchEvent(Object.assign(new Event(type), { code, repeat: false, preventDefault() {}, ...extra }));
  try {
    const inp = createInput({ target: canvas });
    inp.attach();
    key('keydown', 'KeyW');
    inp.beginTick();
    assert.deepEqual(edges(inp, 'forward'), { down: true, pressed: true, released: false });
    key('keydown', 'KeyW', { repeat: true });
    inp.beginTick();
    assert.equal(inp.pressed('forward'), false, 'auto-repeat is not a new press');
    key('keyup', 'KeyW');
    inp.beginTick();
    assert.deepEqual(edges(inp, 'forward'), { down: false, pressed: false, released: true });
    inp.setBindings({ interact: ['KeyE'] });
    key('keydown', 'KeyE');
    inp.beginTick();
    assert.equal(inp.pressed('interact'), true, 'rebound key drives the action');
    key('keyup', 'KeyE');
    key('keydown', 'KeyF');
    inp.beginTick();
    assert.equal(inp.isDown('interact'), false, 'old key no longer bound');
    key('keyup', 'KeyF');
    canvas.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -1, preventDefault() {} }));
    inp.beginTick();
    assert.deepEqual(edges(inp, 'swap'), { down: false, pressed: true, released: true }, 'wheel is a tap');
    key('keydown', 'ShiftLeft');
    win.dispatchEvent(new Event('blur'));
    inp.beginTick();
    assert.deepEqual(edges(inp, 'sprint'), { down: false, pressed: true, released: true }, 'blur releases held keys');
    inp.detach();
    key('keydown', 'KeyW');
    inp.beginTick();
    assert.equal(inp.isDown('forward'), false, 'detach removes listeners');
  } finally {
    globalThis.window = saved.window; globalThis.document = saved.document;
    if (saved.window === undefined) delete globalThis.window;
    if (saved.document === undefined) delete globalThis.document;
  }
});

// ---------------------------------------------------------------- world (A4 owns physics; smoke-check contract)
test('world raycast hits boxes and enemy heads', () => {
  const w = createWorld();
  const s = createInitialState();
  w.bindState(s);
  w.addCollider({ min: { x: -1, y: 0, z: -11 }, max: { x: 1, y: 3, z: -10 }, surface: 'concrete' });
  const r = w.raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 100);
  assert.ok(r.hit); assert.equal(r.type, 'world'); assert.ok(Math.abs(r.distance - 10) < 1e-6);
  s.enemies.push({ id: 'e1', alive: true, pos: { x: 0, y: 0, z: -5 }, stance: 'stand' });
  const h = w.raycast({ x: 0, y: 1.63, z: 0 }, { x: 0, y: 0, z: -1 }, 100);
  assert.equal(h.type, 'enemy'); assert.equal(h.headshot, true);
});

// ---------------------------------------------------------------- loop
test('loop.step advances fixed ticks synchronously', () => {
  let n = 0;
  const loop = createLoop({ update: () => n++, render: () => {} });
  loop.step(10);
  assert.equal(n, 10);
  assert.equal(loop.stats.ticks, 10);
  assert.equal(loop.running, false);
});

/** Drive createLoop's frame callback by hand: fake rAF + fake clock (ms). */
function manualLoop(opts = {}) {
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  let queued = null, clock = 1000;
  globalThis.requestAnimationFrame = (fn) => { queued = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { queued = null; };
  const updates = [], renders = [];
  // 1/64 s ticks keep the accumulator maths exact in binary floating point
  const loop = createLoop({ fixedDt: 1 / 64, update: (dt) => updates.push(dt), render: (alpha, dt) => renders.push({ alpha, dt }), now: () => clock, ...opts });
  const restoreGlobals = () => {
    for (const [k, g] of [['raf', 'requestAnimationFrame'], ['caf', 'cancelAnimationFrame']]) {
      if (saved[k] === undefined) delete globalThis[g]; else globalThis[g] = saved[k];
    }
  };
  return {
    loop, updates, renders, restoreGlobals,
    frameAfter(ms) { clock += ms; const fn = queued; queued = null; fn?.(clock); return !!fn; },
    get scheduled() { return !!queued; },
  };
}

test('loop accumulator: whole ticks per frame, remainder carried, alpha = remainder / fixedDt', () => {
  const m = manualLoop();
  try {
    m.loop.start();
    assert.equal(m.loop.running, true);
    const tick = 1000 / 64; // 15.625 ms
    m.frameAfter(tick * 2.5);
    assert.equal(m.updates.length, 2);
    assert.ok(m.updates.every((dt) => dt === 1 / 64), 'update always gets fixedDt');
    assert.equal(m.renders.at(-1).alpha, 0.5);
    assert.equal(m.renders.at(-1).dt, 2.5 / 64);
    m.frameAfter(tick * 0.5); // remainder 0.5 + 0.5 -> exactly one more tick
    assert.equal(m.updates.length, 3);
    assert.equal(m.renders.at(-1).alpha, 0);
    m.frameAfter(tick * 0.25);
    assert.equal(m.updates.length, 3, 'sub-tick frame renders without updating');
    assert.equal(m.renders.length, 3, 'render runs every frame');
    m.frameAfter(0);
    assert.equal(m.updates.length, 3, 'zero dt frame');
    assert.equal(m.loop.stats.ticks, 3);
    assert.equal(m.loop.stats.frames, 4);
    m.loop.stop();
    assert.equal(m.loop.running, false);
    assert.equal(m.scheduled, false, 'stop cancels the pending frame');
  } finally { m.restoreGlobals(); }
});

test('loop caps sub-steps per frame, drops the backlog and clamps huge frame gaps', () => {
  const m = manualLoop({ maxSubSteps: 4 });
  try {
    m.loop.start();
    const tick = 1000 / 64;
    m.frameAfter(tick * 10);        // 10 ticks due, 4 allowed -> 6 dropped
    assert.equal(m.updates.length, 4);
    assert.equal(m.loop.stats.droppedTicks, 6);
    assert.equal(m.renders.at(-1).alpha, 0, 'backlog discarded, accumulator reset');
    m.frameAfter(5000);             // tab hidden 5 s: clamped to 0.25 s = 16 ticks -> 4 run, 12 dropped
    assert.equal(m.updates.length, 8);
    assert.equal(m.loop.stats.droppedTicks, 18);
    assert.equal(m.renders.at(-1).dt, 0.25, 'frame dt is clamped to 0.25 s');
    m.frameAfter(tick);
    assert.equal(m.updates.length, 9, 'normal pacing resumes');
    m.loop.stop();
  } finally { m.restoreGlobals(); }
});
