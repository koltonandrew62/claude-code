// Fast, browser-free checks for the e2e/perf helpers. Not part of `npm test`'s
// tests/*.test.js glob; run with: node --test tests/e2e/*.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './lib.mjs';

test('parseArgs handles values, flags and =', () => {
  assert.deepEqual(L.parseArgs(['--missions', 'm01,m02', '--quick', '--batch=2']), { missions: 'm01,m02', quick: true, batch: '2' });
});

test('resolveMissions: all, prefixes, unknown', () => {
  const ids = L.CONTRACT_MISSIONS;
  assert.equal(L.resolveMissions('all', ids).length, 12);
  assert.deepEqual(L.resolveMissions('m02,m01_silent_tide,m02', ids), ['m02_ash_market', 'm01_silent_tide']);
  assert.throws(() => L.resolveMissions('m99', ids), /Unknown mission/);
});

test('classifyConsole ignores GPU driver noise, keeps real errors', () => {
  assert.equal(L.classifyConsole({ type: 'warning', text: '[.WebGL-0x1234]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels' }), 'ignored');
  assert.equal(L.classifyConsole({ type: 'error', text: 'Failed to load resource', url: 'http://x/favicon.ico' }), 'ignored');
  assert.equal(L.classifyConsole({ type: 'error', text: 'THREE.WebGLProgram: Shader Error 0' }), 'error');
  assert.equal(L.classifyConsole({ type: 'pageerror', text: 'TypeError: x is undefined' }), 'error');
  assert.equal(L.classifyConsole({ type: 'warning', text: '[level] missing marker' }), 'warning');
  assert.equal(L.classifyConsole({ type: 'warning', text: 'WebGL: CONTEXT_LOST_WEBGL: loseContext' }), 'error');
  assert.deepEqual(L.parseShotEntry('[pageerror] boom'), { type: 'pageerror', text: 'boom' });
});

test('findNonFinite reports paths and is self-contained (evaluable from source)', () => {
  const state = { player: { pos: { x: 1, y: NaN, z: 0 } }, enemies: [{ hp: Infinity }, { hp: 3 }], ok: 'str', n: null };
  assert.deepEqual(L.findNonFinite(state), ['player.pos.y=NaN', 'enemies[0].hp=Infinity']);
  const copy = (0, eval)('(' + L.findNonFinite.toString() + ')');
  assert.deepEqual(copy({ a: [1, -Infinity] }), ['a[1]=-Infinity']);
  const cyc = { a: 1 }; cyc.self = cyc;
  assert.deepEqual(L.findNonFinite(cyc), []);
});

test('summarizeFrames computes avg / p95 / calls', () => {
  const rows = Array.from({ length: 100 }, (_, i) => [i < 95 ? 10 : 50, 1, 2, 100 + i, 1000]);
  const s = L.summarizeFrames(rows);
  assert.equal(s.frames, 100);
  assert.equal(s.avgMs, 12);
  assert.equal(s.p95Ms, 10);
  assert.equal(L.percentile([1, 2, 3, 4], 50), 2);
  assert.equal(s.maxMs, 50);
  assert.equal(s.callsMax, 199);
  assert.equal(L.summarizeFrames([]).frames, 0);
});

test('input script is ordered and scales for --quick', () => {
  const full = L.inputScript(1), q = L.inputScript(0.4);
  assert.equal(full.seconds, 10);
  assert.equal(q.seconds, 4);
  for (const h of full.holds) assert.ok(h.from < h.to && h.to <= full.seconds, JSON.stringify(h));
  for (const a of ['forward', 'left', 'right', 'fire', 'ads', 'frag']) assert.ok(full.holds.some((h) => h.a === a), a);
  assert.ok(full.taps.some((t) => t.a === 'reload'));
});

test('contact sheet escapes content and shows pass/fail', () => {
  const html = L.renderContactSheet({
    startedAt: 'now', durationMs: 1, summary: { ok: false, passed: 0, total: 1 },
    missions: [{ id: 'm01_silent_tide', ok: false, failures: ['<script>x</script>'], errors: [], warnings: [], screenshot: 'm01_silent_tide.png' }],
    frontend: { ok: true, path: 'dom', steps: [{ phase: 'deploy', via: 'dom', detail: '[data-action="deploy"]', modeBefore: 'briefing', modeAfter: 'playing' }], shots: [] },
  });
  assert.match(html, /FAIL/);
  assert.match(html, /m01_silent_tide\.png/);
  assert.ok(!html.includes('<script>x</script>'));
  assert.match(L.formatTable([{ a: 1, b: null }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]), /A {2}B/);
});
