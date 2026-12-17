// Mission director (A5): every Action and Condition, optional-step rules, waves, the
// single voice channel, failure paths, graceful handling of missing data, debug API and
// checkpoint restore in the middle of a dialogue (both with a hand-built ctx and inside
// the real headless game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInitialState, snapshot, restore } from '../src/core/state.js';
import { createMissionSystem, dialogueDuration, validateMission } from '../src/mission/missionSystem.js';
import { createGame } from '../src/game.js';

const DT = 1 / 60;
const L = (speaker, text, duration) => (duration ? { speaker, text, duration } : { speaker, text });

function makeLevel() {
  const mk = (x, z, y = 0, yaw = 0) => ({ x, y, z, yaw });
  const markers = {
    player_start: mk(0, 0), alpha_zone: mk(0, -20), bravo_zone: mk(0, -40), roof: mk(0, -60, 6), extract: mk(0, -80), boom: mk(10, -10),
  };
  for (let i = 1; i <= 3; i++) markers[`sp_alpha_${i}`] = mk(-20 + i * 3, -30);
  for (let i = 1; i <= 4; i++) markers[`sp_bravo_${i}`] = mk(30 + i * 3, -50);
  return {
    id: 'testlevel', markers,
    interactables: [{ id: 'laptop', marker: 'bravo_zone', kind: 'hack', duration: 2 }, { id: 'valve', marker: 'alpha_zone', kind: 'use', duration: 1 }],
  };
}

/** Hand-built ctx: only the mission system, every other service is a recording mock. */
function harness(mission) {
  const state = createInitialState(1);
  const events = new EventBus({ historySize: 10000 });
  const level = makeLevel();
  const calls = [];
  const rec = (name) => (...args) => { calls.push([name, ...args]); };
  let checkpoint = null;
  let nextId = 1;
  const ctx = { headless: true, state, events, rng: createRng(1), mission, level, services: {} };
  const sys = createMissionSystem();
  const markersWithPrefix = (p) => Object.keys(level.markers).filter((k) => k.startsWith(p)).sort().map((k) => ({ name: k, ...level.markers[k] }));
  ctx.services.level = { marker: (n) => level.markers[n] || null, markersWithPrefix };
  ctx.services.ai = {
    spawnEnemy(type, pos, yaw, group) {
      const id = `en${nextId++}`;
      state.enemies.push({ id, type, group, pos: { ...pos }, alive: true, alert: 0 });
      calls.push(['spawnEnemy', type, group]);
      return id;
    },
    spawnGroup(group, opts = {}) {
      calls.push(['spawnGroup', group, opts]);
      return markersWithPrefix(`sp_${group}_`).slice(0, opts.count ?? 99).map((m) => {
        const id = `en${nextId++}`;
        state.enemies.push({ id, type: opts.enemyType || 'rifleman', group, pos: { x: m.x, y: m.y, z: m.z }, alive: true, alert: opts.alert ? 1 : 0 });
        return id;
      });
    },
    aliveCount: (g) => state.enemies.filter((e) => e.alive && (!g || e.group === g)).length,
    alertAll: rec('alertAll'),
    killAll(g) {
      for (const e of state.enemies) if (e.alive && (!g || e.group === g)) { e.alive = false; events.emit('enemy:killed', { id: e.id, type: e.type, group: e.group }); }
    },
  };
  ctx.services.game = {
    saveCheckpoint(id) { checkpoint = snapshot(state); calls.push(['saveCheckpoint', id]); events.emit('checkpoint:saved', { id }); },
    restartFromCheckpoint() { restore(state, checkpoint); sys.onCheckpointRestore(ctx); state.mode = 'playing'; },
    completeMission() { state.mission.complete = true; state.mode = 'debrief'; events.emit('mission:complete', { missionId: mission.id }); },
    failMission(reason) { state.mission.failed = true; state.mission.failReason = reason; state.mode = 'dead'; events.emit('mission:failed', { missionId: mission.id, reason }); },
  };
  ctx.services.interact = { setEnabled(id, v) { const it = state.interactables.find((i) => i.id === id); if (it) it.enabled = v; calls.push(['setEnabled', id, v]); } };
  ctx.services.weapons = { refillAmmo: rec('refillAmmo'), giveWeapon: rec('giveWeapon') };
  ctx.services.throwables = { spawnExplosion: rec('spawnExplosion') };
  ctx.services.cameraFx = { addTrauma: rec('addTrauma'), playCinematic: rec('playCinematic') };
  sys.init(ctx);
  state.interactables = level.interactables.map((d) => ({ id: d.id, kind: d.kind, pos: { ...level.markers[d.marker] }, done: false, enabled: false }));
  sys.onMissionLoad(ctx, mission, level);
  const h = {
    ctx, state, events, sys, calls, level,
    start() { state.mode = 'playing'; events.emit('mission:start', { missionId: mission.id }); },
    tick(n = 1) {
      for (let i = 0; i < n; i++) {
        if (state.mode !== 'playing' && state.mode !== 'cutscene') return;
        state.time.tick++; events.tick = state.time.tick;
        sys.update(ctx, DT);
      }
    },
    run(seconds) { h.tick(Math.round(seconds / DT)); },
    goto(name) { const m = level.markers[name]; state.player.pos = { x: m.x, y: m.y, z: m.z }; },
    obj(id) { return state.objectives.find((o) => o.id === id); },
    ev(type) { return events.history.filter((e) => e.type === type).map((e) => e.payload); },
    called(name) { return calls.filter((c) => c[0] === name); },
    mission: () => ctx.services.mission,
    get checkpoint() { return checkpoint; },
  };
  return h;
}

/** Silence + count console.warn while fn runs. */
function captureWarnings(fn) {
  const orig = console.warn;
  const got = [];
  console.warn = (...a) => got.push(a.join(' '));
  try { fn(); } finally { console.warn = orig; }
  return got;
}

const BIG = {
  id: 'test_all', title: 'Every action and condition', levelId: 'testlevel',
  intro: [
    { type: 'music', mood: 'stealth' },
    { type: 'cinematic', shot: 'flyIn', marker: 'alpha_zone', duration: 3 },
    { type: 'shake', amount: 0.4 },
    { type: 'caption', text: '[Distant gunfire]' },
    { type: 'dialogue', channel: 'radio', lines: [L('okoro', 'Two lines.', 1), L('brennan', 'Copy that.', 1)] },
    { type: 'setFlag', flag: 'introDone' },
  ],
  steps: [
    {
      id: 'reach', objective: 'Reach alpha', marker: 'alpha_zone',
      onStart: [{ type: 'spawn', group: 'alpha', count: 2, alert: true }, { type: 'objective', text: 'Reach alpha quickly' }],
      complete: { type: 'all', of: [{ type: 'reachMarker', marker: 'alpha_zone', radius: 4 }, { type: 'flag', flag: 'introDone' }] },
      onComplete: [{ type: 'checkpoint' }],
    },
    {
      id: 'intel', optional: true, objective: 'Grab the laptop', marker: 'bravo_zone',
      onStart: [{ type: 'enableInteract', id: 'laptop', enabled: true }],
      complete: { type: 'interact', id: 'laptop' },
      onComplete: [{ type: 'giveAmmo' }, { type: 'giveWeapon', weapon: 'smg' }],
    },
    { id: 'bonus', optional: true, objective: 'Bonus', marker: null, complete: { type: 'flag', flag: 'neverSet' }, onComplete: [{ type: 'setFlag', flag: 'bonusRan' }] },
    {
      id: 'clear', objective: 'Clear alpha', marker: null,
      complete: { type: 'killAll', group: 'alpha' },
      onComplete: [{ type: 'explosion', marker: 'boom', radius: 8 }, { type: 'alert', group: 'bravo' }],
    },
    {
      id: 'defend', objective: 'Hold', marker: 'bravo_zone',
      onStart: [{ type: 'wave', group: 'bravo', count: 3, interval: 2 }],
      complete: { type: 'all', of: [{ type: 'survive', seconds: 5 }, { type: 'killAll', group: 'bravo' }] },
    },
    {
      id: 'count', objective: 'Kill two', marker: null,
      onStart: [{ type: 'spawn', group: 'bravo', count: 2 }],
      complete: { type: 'killCount', count: 2, group: 'bravo' },
    },
    {
      id: 'timed', objective: 'Quick', marker: 'roof', timeLimit: 30, failReason: 'Too slow',
      complete: { type: 'any', of: [{ type: 'flag', flag: 'door', value: 'open' }, { type: 'timer', seconds: 3 }] },
    },
    {
      id: 'talk', objective: 'Listen', marker: null,
      onStart: [{ type: 'dialogue', lines: [L('hale', 'A long speech that goes on for quite a while, as they do.')] }],
      complete: { type: 'dialogueDone' },
      onComplete: [{ type: 'wait', seconds: 1 }, { type: 'setFlag', flag: 'done', value: 1 }, { type: 'music', mood: 'victory' }],
    },
  ],
};

test('dialogueDuration follows the contract formula and clamps', () => {
  assert.equal(dialogueDuration('hi'), 2);
  assert.equal(dialogueDuration('x'.repeat(500)), 9);
  assert.ok(Math.abs(dialogueDuration('x'.repeat(60)) - (1.4 + 0.055 * 60)) < 1e-9);
});

test('synthetic mission exercises every action and condition headless', () => {
  const h = harness(BIG);
  assert.deepEqual(validateMission(BIG, h.level).filter((x) => !x.includes('warning:')), []);
  h.start();
  // intro: immediate actions all ran on mission:start, first line is playing
  assert.deepEqual(h.ev('music').map((e) => e.mood), ['stealth']);
  assert.equal(h.called('playCinematic')[0][1].shot, 'flyIn');
  assert.deepEqual(h.called('addTrauma')[0].slice(1), [0.4]);
  assert.deepEqual(h.ev('caption')[0], { text: '[Distant gunfire]', kind: 'sfx', direction: null });
  assert.deepEqual(h.ev('dialogue'), [{ speaker: 'okoro', text: 'Two lines.', duration: 1, channel: 'radio' }]);
  // step 'reach' started together with the intro
  assert.deepEqual(h.called('spawnGroup')[0].slice(1), ['alpha', { count: 2, enemyType: undefined, alert: true }]);
  assert.equal(h.obj('reach').text, 'Reach alpha quickly');
  assert.deepEqual(h.obj('reach').marker, { x: 0, y: 1.5, z: -20 });
  assert.equal(h.mission().currentStep().id, 'reach');
  assert.ok(h.mission().isDialoguePlaying());

  // reachMarker + flag (setFlag after the dialogue blocks) inside 'all'
  h.goto('alpha_zone');
  h.run(1.5);
  assert.equal(h.obj('reach').status, 'active', 'intro flag not yet set');
  assert.equal(h.ev('dialogue').length, 2);
  h.run(0.6);
  assert.equal(h.state.mission.flags.introDone, true);
  assert.equal(h.obj('reach').status, 'complete');
  // optional steps start alongside the next mandatory step; checkpoint fired from onComplete
  assert.deepEqual(h.called('saveCheckpoint').map((c) => c[1]), ['clear']);
  assert.equal(h.mission().currentStep().id, 'clear');
  assert.deepEqual(h.mission().activeSteps().map((s) => s.id), ['intel', 'bonus', 'clear']);
  assert.equal(h.obj('intel').optional, true);
  assert.deepEqual(h.called('setEnabled')[0].slice(1), ['laptop', true]);

  // optional completed via interact -> its onComplete (giveAmmo, giveWeapon) runs
  h.events.emit('interact:complete', { id: 'laptop', kind: 'hack' });
  h.tick();
  assert.equal(h.obj('intel').status, 'complete');
  assert.equal(h.called('refillAmmo').length, 1);
  assert.deepEqual(h.called('giveWeapon')[0].slice(1), ['smg']);

  // killAll(alpha) completes the mandatory step -> the other optional is skipped
  h.ctx.services.ai.killAll('alpha');
  h.tick();
  assert.equal(h.obj('clear').status, 'complete');
  assert.equal(h.obj('bonus').status, 'skipped');
  assert.equal(h.ev('objective:skipped')[0].id, 'bonus');
  assert.equal(h.state.mission.flags.bonusRan, undefined, 'skipped steps never run onComplete');
  assert.deepEqual(h.called('spawnExplosion')[0].slice(1), [{ x: 10, y: 0, z: -10 }, { radius: 8, damage: 0, source: 'set_piece', persistent: true }]);
  assert.deepEqual(h.called('alertAll')[0].slice(1), ['bravo']);

  // wave: first enemy immediately, one every 2 s; pending spawns keep killAll false
  assert.equal(h.mission().currentStep().id, 'defend');
  assert.equal(h.called('spawnEnemy').length, 1);
  h.run(1);
  h.ctx.services.ai.killAll('bravo');
  h.tick();
  assert.equal(h.obj('defend').status, 'active', 'wave still has pending spawns');
  assert.ok(h.obj('defend').timeLeft > 3.5 && h.obj('defend').timeLeft < 4.1, `survive countdown ${h.obj('defend').timeLeft}`);
  assert.equal(h.obj('defend').timer, 'survive');
  h.run(4.5);
  assert.equal(h.called('spawnEnemy').length, 3);
  assert.equal(h.state.mission.waves.length, 0);
  assert.equal(h.obj('defend').status, 'active', 'wave enemies still alive');
  h.ctx.services.ai.killAll('bravo');
  h.tick();
  assert.equal(h.obj('defend').status, 'complete');

  // killCount since step start, filtered by group
  assert.equal(h.mission().currentStep().id, 'count');
  h.events.emit('enemy:killed', { id: 'x', group: 'alpha' });
  h.tick();
  assert.equal(h.obj('count').status, 'active', 'other groups do not count');
  h.ctx.services.ai.killAll('bravo');
  h.tick();
  assert.equal(h.obj('count').status, 'complete');

  // timeLimit countdown + any(flag value, timer)
  assert.deepEqual(h.obj('timed').marker, { x: 0, y: 7.5, z: -60 });
  h.run(1);
  assert.ok(Math.abs(h.obj('timed').timeLeft - 29) < 0.05);
  assert.equal(h.obj('timed').timer, 'limit');
  h.mission().runActions([{ type: 'setFlag', flag: 'door', value: 'open' }]);
  h.tick();
  assert.equal(h.obj('timed').status, 'complete');
  assert.equal(h.obj('timed').timeLeft, undefined);

  // dialogueDone, then the mission completes only after onComplete (wait 1) drains
  const speech = h.ev('dialogue').at(-1);
  assert.equal(speech.speaker, 'hale');
  assert.equal(speech.duration, dialogueDuration(speech.text));
  h.run(speech.duration - 0.2);
  assert.equal(h.obj('talk').status, 'active');
  h.run(0.4);
  assert.equal(h.obj('talk').status, 'complete');
  assert.equal(h.state.mission.complete, false, 'waits for onComplete to drain');
  h.run(1.1);
  assert.equal(h.state.mission.flags.done, 1);
  assert.equal(h.ev('music').at(-1).mood, 'victory');
  assert.equal(h.state.mission.complete, true);
  assert.equal(h.state.mode, 'debrief');
  assert.equal(h.ev('mission:complete').length, 1);
  assert.deepEqual(h.ev('objective:completed').map((e) => e.id), ['reach', 'intel', 'clear', 'defend', 'count', 'timed', 'talk']);
  // the whole runtime is plain JSON
  assert.deepEqual(JSON.parse(JSON.stringify(h.state.mission)), h.state.mission);
});

test('reachMarker uses XZ radius plus a small Y tolerance', () => {
  const h = harness({ id: 'y', intro: [], steps: [{ id: 'roof', objective: 'Roof', marker: 'roof', complete: { type: 'reachMarker', marker: 'roof', radius: 3 } }, { id: 'end', complete: { type: 'flag', flag: 'never' } }] });
  h.start();
  h.state.player.pos = { x: 0, y: 0, z: -60 };
  h.tick(3);
  assert.equal(h.obj('roof').status, 'active', 'ground below the roof does not count');
  h.state.player.pos = { x: 3.5, y: 6, z: -60 };
  h.tick(3);
  assert.equal(h.obj('roof').status, 'active', 'outside XZ radius');
  h.state.player.pos = { x: 2, y: 6.2, z: -60 };
  h.tick();
  assert.equal(h.obj('roof').status, 'complete');
});

test('one voice channel: dialogue never overlaps; wait:false runs in the background', () => {
  const h = harness({ id: 'v', intro: [], steps: [{ id: 'hold', complete: { type: 'flag', flag: 'never' } }] });
  h.start();
  const svc = h.mission();
  svc.runActions([{ type: 'dialogue', lines: [L('okoro', 'A1', 2), L('okoro', 'A2', 2)] }, { type: 'setFlag', flag: 'aDone' }]);
  svc.runActions([{ type: 'dialogue', channel: 'local', lines: [L('brennan', 'B1', 2)] }, { type: 'setFlag', flag: 'bDone' }]);
  svc.runActions([{ type: 'dialogue', wait: false, lines: [L('kade', 'C1', 1)] }, { type: 'setFlag', flag: 'cGoesOn' }]);
  const texts = () => h.ev('dialogue').map((d) => d.text);
  assert.deepEqual(texts(), ['A1']);
  assert.equal(h.state.mission.flags.cGoesOn, true, 'wait:false does not block its list');
  h.run(2.05);
  assert.deepEqual(texts(), ['A1', 'A2'], 'a conversation keeps the channel between its lines');
  h.run(2);
  assert.deepEqual(texts(), ['A1', 'A2', 'B1']);
  assert.equal(h.state.mission.flags.aDone, true);
  assert.equal(h.ev('dialogue')[2].channel, 'local');
  h.run(2);
  assert.deepEqual(texts(), ['A1', 'A2', 'B1', 'C1']);
  assert.equal(h.state.mission.flags.bDone, true);
  h.run(1.1);
  assert.equal(svc.isDialoguePlaying(), false);
});

test('failIf and timeLimit fail the mission with failReason; optional failures do not', () => {
  const a = harness({ id: 'f1', intro: [], steps: [{ id: 'sneak', objective: 'Sneak', complete: { type: 'reachMarker', marker: 'extract' }, failIf: { type: 'flag', flag: 'spotted' }, failReason: 'Compromised' }] });
  a.start();
  a.run(1);
  assert.equal(a.state.mode, 'playing');
  a.mission().runActions([{ type: 'setFlag', flag: 'spotted' }]);
  a.tick();
  assert.equal(a.state.mode, 'dead');
  assert.equal(a.state.mission.failReason, 'Compromised');
  assert.equal(a.obj('sneak').status, 'failed');
  assert.equal(a.ev('objective:failed')[0].id, 'sneak');

  const b = harness({ id: 'f2', intro: [], steps: [
    { id: 'side', optional: true, objective: 'Side', timeLimit: 1, complete: { type: 'flag', flag: 'never' }, onFail: [{ type: 'setFlag', flag: 'sideFailed' }] },
    { id: 'bomb', objective: 'Defuse', timeLimit: 2, failReason: 'Boom', complete: { type: 'flag', flag: 'defused' } },
  ] });
  b.start();
  assert.equal(b.obj('bomb').timeLeft, 2);
  b.run(1.5);
  assert.equal(b.obj('side').status, 'failed');
  assert.equal(b.state.mission.flags.sideFailed, true);
  assert.equal(b.state.mode, 'playing', 'optional failure keeps the mission going');
  b.run(0.6);
  assert.equal(b.state.mode, 'dead');
  assert.equal(b.state.mission.failReason, 'Boom');

  // timeLimit only counts while playing (not during cinematics)
  const c = harness({ id: 'f3', intro: [], steps: [{ id: 't', timeLimit: 1, complete: { type: 'flag', flag: 'never' } }] });
  c.start();
  c.state.mode = 'cutscene';
  c.run(2);
  assert.equal(c.state.mission.failed, false);
  c.state.mode = 'playing';
  c.run(1.05);
  assert.equal(c.state.mission.failed, true);
});

test('complete / fail actions end the mission immediately', () => {
  const a = harness({ id: 'c', intro: [], steps: [{ id: 's', complete: { type: 'flag', flag: 'never' } }] });
  a.start();
  a.mission().runActions([{ type: 'complete' }, { type: 'setFlag', flag: 'after' }]);
  assert.equal(a.state.mission.complete, true);
  assert.equal(a.state.mission.flags.after, undefined, 'nothing runs after the mission ends');
  const b = harness({ id: 'd', intro: [], steps: [{ id: 's', complete: { type: 'flag', flag: 'never' } }] });
  b.start();
  b.mission().runActions([{ type: 'fail', reason: 'Abort' }]);
  assert.equal(b.state.mission.failReason, 'Abort');
  assert.equal(b.state.mode, 'dead');
});

test('killAll waits for spawns still queued behind dialogue', () => {
  const h = harness({ id: 'k', intro: [], steps: [
    { id: 'fight', onStart: [{ type: 'dialogue', lines: [L('okoro', 'Contact!', 2)] }, { type: 'spawn', group: 'alpha' }], complete: { type: 'killAll', group: 'alpha' } },
    { id: 'end', complete: { type: 'flag', flag: 'never' } },
  ] });
  h.start();
  h.run(1);
  assert.equal(h.obj('fight').status, 'active');
  h.run(1.1);
  assert.equal(h.ctx.services.ai.aliveCount('alpha'), 3);
  h.ctx.services.ai.killAll('alpha');
  h.tick();
  assert.equal(h.obj('fight').status, 'complete');
});

test('waves: batch, maxAlive cap, enemyType cycling, step-owned waves stop, persist keeps going', () => {
  const h = harness({ id: 'w', intro: [], steps: [
    { id: 'hold', onStart: [
      { type: 'wave', group: 'bravo', count: 10, interval: 1, batch: 2, maxAlive: 3, enemyType: ['smg', 'heavy'] },
      { type: 'wave', group: 'alpha', count: 4, interval: 2, persist: true, alert: false },
    ], complete: { type: 'flag', flag: 'stop' } },
    { id: 'end', complete: { type: 'flag', flag: 'never' } },
  ] });
  h.start();
  const bravo = () => h.called('spawnEnemy').filter((c) => c[2] === 'bravo');
  assert.deepEqual(bravo().map((c) => c[1]), ['smg', 'heavy']);
  h.run(3);
  assert.equal(h.ctx.services.ai.aliveCount('bravo'), 3, 'capped at maxAlive');
  h.mission().setFlag('stop');
  h.tick();
  assert.deepEqual(h.state.mission.waves.map((w) => w.group), ['alpha'], 'owned wave stopped with its step');
  h.run(5);
  assert.equal(h.called('spawnEnemy').filter((c) => c[2] === 'alpha').length, 4);
  assert.equal(h.ctx.services.ai.aliveCount('bravo'), 3);
  assert.equal(h.called('alertAll').filter((c) => c[1] === 'alpha').length, 0, 'alert:false');
});

test('missing markers, groups and interactables warn once and are skipped gracefully', () => {
  const h = harness({ id: 'm', intro: [{ type: 'spawn', group: 'ghost' }, { type: 'wave', group: 'ghost', count: 3, interval: 1 }, { type: 'explosion', marker: 'nowhere' }, { type: 'bogus' }], steps: [
    { id: 'a', marker: 'nowhere', complete: { type: 'reachMarker', marker: 'nowhere' } },
    { id: 'b', complete: { type: 'interact', id: 'nope' } },
    { id: 'c', complete: { type: 'killAll', group: 'ghost' }, failIf: { type: 'reachMarker', marker: 'nowhere' } },
    { id: 'd', complete: { type: 'flag', flag: 'never' } },
  ] });
  const warnings = captureWarnings(() => { h.start(); h.run(2); });
  assert.equal(h.mission().currentStep().id, 'd');
  assert.equal(h.state.mode, 'playing', 'a failIf that cannot be evaluated never fails');
  assert.equal(h.obj('a').marker, null);
  assert.equal(warnings.filter((w) => w.includes('"nowhere"')).length, 1);
  assert.equal(warnings.filter((w) => w.includes('sp_ghost_')).length, 1);
  assert.equal(warnings.filter((w) => w.includes('"nope"')).length, 1);
  assert.equal(warnings.filter((w) => w.includes('"bogus"')).length, 1);
  assert.equal(warnings.length, 4);
});

test('optional rules: trailing optional is played as mandatory; step without condition completes when onStart drains', () => {
  const h = harness({ id: 'o', intro: [], steps: [
    { id: 'beat', onStart: [{ type: 'wait', seconds: 1 }] },
    { id: 'last', optional: true, complete: { type: 'flag', flag: 'x' } },
  ] });
  h.start();
  h.run(0.5);
  assert.equal(h.mission().currentStep().id, 'beat');
  h.run(0.6);
  assert.equal(h.mission().currentStep().id, 'last');
  assert.equal(h.obj('last').optional, false);
  h.run(2);
  assert.equal(h.state.mission.complete, false);
  h.mission().setFlag('x');
  h.tick();
  assert.equal(h.state.mission.complete, true);
});

test('skipStep completes the current step and teleports to the next marker', () => {
  const h = harness({ id: 's', intro: [], steps: [
    { id: 'a', marker: 'alpha_zone', complete: { type: 'reachMarker' }, onComplete: [{ type: 'setFlag', flag: 'aDone' }] },
    { id: 'b', marker: 'bravo_zone', complete: { type: 'interact', id: 'laptop' } },
    { id: 'c', complete: { type: 'reachMarker', marker: 'extract' } },
  ] });
  h.start();
  assert.equal(h.mission().skipStep(), true);
  assert.equal(h.state.mission.flags.aDone, true);
  assert.equal(h.mission().currentStep().id, 'b');
  assert.deepEqual(h.state.player.pos, { x: 0, y: 0, z: -40 });
  h.state.interactables.find((i) => i.id === 'laptop').done = true;   // interactable state also counts
  h.tick();
  assert.equal(h.mission().currentStep().id, 'c');
  h.mission().skipStep();
  assert.equal(h.state.mission.complete, true);
});

test('checkpoint mid-dialogue: restore resumes the same line and the rest of the script', () => {
  const mission = { id: 'cp', intro: [{ type: 'music', mood: 'tension' }, { type: 'dialogue', lines: [L('okoro', 'one', 2), L('okoro', 'two', 2), L('okoro', 'three', 2)] }, { type: 'setFlag', flag: 'talked' }], steps: [
    { id: 'a', onStart: [{ type: 'wait', seconds: 3 }, { type: 'checkpoint' }, { type: 'wave', group: 'bravo', count: 4, interval: 1.5 }], complete: { type: 'flag', flag: 'talked' } },
    { id: 'b', complete: { type: 'killCount', count: 1 } },
  ] };
  const h = harness(mission);
  h.start();
  h.run(3.0);
  assert.deepEqual(h.called('saveCheckpoint').map((c) => c[1]), ['a']);
  const saved = h.checkpoint.mission;
  assert.equal(saved.queues.find((q) => q.kind === 'intro').dlg.line, 1, 'snapshot taken while line two plays');
  h.run(2.5);
  assert.equal(h.ev('dialogue').at(-1).text, 'three');
  const spawnedBefore = h.called('spawnEnemy').length;
  assert.equal(spawnedBefore, 2);

  const mark = h.events.history.length;
  h.ctx.services.game.restartFromCheckpoint();
  const after = () => h.events.history.slice(mark);
  assert.deepEqual(after().filter((e) => e.type === 'dialogue').map((e) => e.payload.text), ['two'], 'current line is re-announced');
  assert.deepEqual(after().filter((e) => e.type === 'music').map((e) => e.payload.mood), ['tension']);
  assert.equal(h.state.mission.flags.talked, undefined);
  assert.equal(h.ctx.services.ai.aliveCount('bravo'), 0, 'enemies restored with the state (the wave started after the save)');
  h.tick();
  // the wave action came after the checkpoint in the same list, so it starts now and only once
  assert.equal(h.state.mission.waves.length, 1);
  assert.equal(h.ctx.services.ai.aliveCount('bravo'), 1);
  h.run(2.0);
  assert.deepEqual(after().filter((e) => e.type === 'dialogue').map((e) => e.payload.text), ['two', 'three']);
  h.run(2.1);
  assert.equal(h.state.mission.flags.talked, true);
  assert.equal(h.mission().currentStep().id, 'b');
  assert.equal(after().filter((e) => e.type === 'dialogue').length, 2, 'no line is repeated or lost');
});

test('restoring the pre-start checkpoint replays the intro', () => {
  const h = harness({ id: 'pre', intro: [{ type: 'setFlag', flag: 'introRan' }], steps: [{ id: 'a', complete: { type: 'flag', flag: 'never' } }] });
  h.ctx.services.game.saveCheckpoint('load');   // what loadMission does before mission:start
  h.start();
  h.run(1);
  h.ctx.services.game.restartFromCheckpoint();
  assert.equal(h.state.mission.started, false);
  h.tick();
  assert.equal(h.state.mission.flags.introRan, true);
  assert.equal(h.mission().currentStep().id, 'a');
});

test('same mission + same inputs => identical event stream', () => {
  const run = () => {
    const h = harness(BIG);
    h.start(); h.goto('alpha_zone'); h.run(2.2);
    h.ctx.services.ai.killAll('alpha'); h.run(6); h.ctx.services.ai.killAll('bravo'); h.run(1);
    return JSON.stringify(h.events.history.map((e) => [e.tick, e.type, e.payload])) + JSON.stringify(h.state.mission);
  };
  assert.equal(run(), run());
});

test('validateMission reports broken references', () => {
  const level = makeLevel();
  const bad = { id: 'bad', intro: [{ type: 'dialoge', lines: [] }, { type: 'spawn', group: 'nobody' }], steps: [
    { id: 'x', marker: 'nowhere', complete: { type: 'reach', marker: 'alpha_zone' } },
    { id: 'x', complete: { type: 'all', of: [{ type: 'interact', id: 'nope' }, { type: 'flag', flag: 'unset' }] } },
  ] };
  const p = validateMission(bad, level, { characters: { okoro: {} } }).join('\n');
  for (const s of ['unknown action type "dialoge"', 'group "nobody"', 'missing marker "nowhere"', 'unknown condition type "reach"', 'duplicate step id', 'interactable "nope"', 'flag "unset" is never set']) {
    assert.ok(p.includes(s), `expected "${s}" in:\n${p}`);
  }
});

test('campaign missions validate against their levels (diagnostic only)', async (t) => {
  const game = await createGame({ headless: true });
  for (const m of game.campaign.missions) {
    for (const problem of validateMission(m, game.ctx.levels[m.levelId], { characters: game.campaign.characters })) t.diagnostic(problem);
  }
});

test('integration: real headless game plays a mission and restores a mid-dialogue checkpoint', async () => {
  const game = await createGame({ headless: true, seed: 3 });
  game.state.debug.god = true;
  const mission = {
    id: 'a5_integration', act: 0, title: 'A5 integration', location: 'harbor', dateline: 'test', levelId: 'harbor', timeOfDay: 'night', weather: 'clear',
    briefing: { lines: [], intel: [], objectives: [] },
    loadout: { primary: 'rifle', secondary: 'pistol', grenades: { frag: 1, flash: 1 } },
    playerStart: 'player_start',
    intro: [{ type: 'dialogue', lines: [L('okoro', 'Line one.', 1.5), L('brennan', 'Line two.', 1.5), L('okoro', 'Line three.', 1.5)] }, { type: 'setFlag', flag: 'briefed' }],
    steps: [
      { id: 'hold', objective: 'Wait for orders', marker: null, onStart: [{ type: 'wait', seconds: 2 }, { type: 'checkpoint' }], complete: { type: 'flag', flag: 'briefed' } },
      { id: 'go', objective: 'Reach the gate', marker: 'dock_gate', complete: { type: 'reachMarker', marker: 'dock_gate' } },
    ],
    outro: { lines: [] },
  };
  game.campaign.missions.push(mission);
  try {
    const lines = [];
    game.events.on('dialogue', (d) => lines.push(d.text));
    game.loadMission(mission.id);
    game.startMission();
    assert.equal(game.ctx.services.mission.currentStep().id, 'hold');
    game.step(150);                                  // 2.5 s: checkpoint taken at 2 s during line two
    assert.deepEqual(lines, ['Line one.', 'Line two.']);
    game.step(60);
    assert.deepEqual(lines, ['Line one.', 'Line two.', 'Line three.']);
    game.restartFromCheckpoint();
    assert.equal(game.state.mode, 'playing');
    assert.equal(lines.at(-1), 'Line two.');
    game.step(200);
    assert.deepEqual(lines.slice(3), ['Line two.', 'Line three.']);
    assert.equal(game.ctx.services.mission.currentStep()?.id, 'go');
    const gate = game.ctx.level.markers.dock_gate;
    game.state.player.pos = { x: gate.x, y: gate.y || 0, z: gate.z };
    game.state.player.prevPos = { ...game.state.player.pos };
    game.step(2);
    assert.equal(game.state.mode, 'debrief');
    assert.equal(game.state.mission.complete, true);
  } finally {
    game.campaign.missions.splice(game.campaign.missions.indexOf(mission), 1);
  }
});
