// Settings model (S1): schema coverage, validation, presets, rebinding, migration, events.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createInput, DEFAULT_BINDINGS, ACTIONS } from '../src/core/input.js';
import { createInitialState, restore } from '../src/core/state.js';
import {
  SETTINGS_SCHEMA, SETTINGS_CATEGORIES, QUALITY_PRESETS, PRESET_KEYS, defaultSettings, coerceValue, formatValue, schemaEntry,
} from '../src/settings/schema.js';
import { createSettingsService, migrateSettings, bindingLabel, sanitizeBindings } from '../src/settings/settings.js';

const CONTRACT_KEYS = {
  gameplay: ['sensitivity', 'adsSensitivity', 'invertY', 'fov', 'toggleAds', 'toggleCrouch', 'difficulty'],
  graphics: ['quality', 'renderScale', 'shadows', 'antialias', 'bloom', 'filmGrain', 'vignette', 'brightness', 'showFps'],
  audio: ['masterVolume', 'musicVolume', 'sfxVolume', 'dialogueVolume', 'voiceOver'],
  accessibility: ['subtitles', 'subtitleSize', 'subtitleBackground', 'speakerNames', 'speakerColors', 'soundCaptions',
    'colorblind', 'reduceMotion', 'cameraShake', 'headBob', 'crosshair', 'hudScale'],
};
const ALL_KEYS = Object.values(CONTRACT_KEYS).flat();

function setup({ headless = true, settings } = {}) {
  const state = createInitialState(1);
  if (settings) state.settings = settings;
  const events = new EventBus();
  const input = createInput();
  const ctx = { headless, state, events, input };
  const svc = createSettingsService(ctx);
  const changes = [];
  events.on('settings:changed', (p) => changes.push(p));
  return { ctx, state, events, input, svc, changes };
}

function quietly(fn) {
  const orig = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  try { return { result: fn(), warnings }; } finally { console.warn = orig; }
}

test('schema covers every contract key and every input action', () => {
  for (const [cat, keys] of Object.entries(CONTRACT_KEYS)) {
    for (const k of keys) {
      const row = schemaEntry(k);
      assert.ok(row, `missing schema row for ${k}`);
      assert.equal(row.category, cat, `${k} category`);
    }
  }
  for (const a of ACTIONS) {
    const row = schemaEntry(`bind:${a}`);
    assert.ok(row, `missing keybind row for ${a}`);
    assert.equal(row.type, 'keybind');
    assert.equal(row.category, 'controls');
    assert.deepEqual(row.default, DEFAULT_BINDINGS[a]);
  }
  const cats = new Set(SETTINGS_CATEGORIES.map((c) => c.id));
  const keys = new Set();
  for (const row of SETTINGS_SCHEMA) {
    assert.ok(!keys.has(row.key), `duplicate row ${row.key}`); keys.add(row.key);
    assert.ok(cats.has(row.category), `${row.key} category`);
    assert.ok(['range', 'toggle', 'select', 'keybind'].includes(row.type), `${row.key} type`);
    assert.ok(row.label && row.description && row.description.length > 12, `${row.key} copy`);
    assert.ok(/[.!?]$/.test(row.description), `${row.key} description is a sentence`);
    if (row.type === 'range') {
      assert.ok(row.min < row.max && row.step > 0, `${row.key} range`);
      assert.ok(row.default >= row.min && row.default <= row.max, `${row.key} default in range`);
    }
    if (row.type === 'select') {
      assert.ok(row.options.every((o) => typeof o.value === 'string' && o.label), `${row.key} options`);
      assert.ok(row.options.some((o) => o.value === row.default), `${row.key} default is an option`);
    }
  }
});

test('defaultSettings returns every key with schema-valid values; high preset matches defaults', () => {
  const d = defaultSettings();
  for (const k of ALL_KEYS) assert.ok(k in d, `default for ${k}`);
  assert.equal(d.bindings, null);
  assert.deepEqual(d.customized, []);
  for (const k of ALL_KEYS) {
    const c = coerceValue(schemaEntry(k), d[k]);
    assert.ok(c.ok && c.value === d[k], `${k} default round-trips`);
  }
  for (const k of PRESET_KEYS) assert.equal(d[k], QUALITY_PRESETS[d.quality][k], `${k} matches ${d.quality} preset`);
  for (const name of ['low', 'medium', 'high', 'ultra']) {
    for (const k of PRESET_KEYS) assert.ok(coerceValue(schemaEntry(k), QUALITY_PRESETS[name][k]).ok, `${name}.${k} valid`);
  }
  assert.deepEqual(createInitialState().settings, d);
});

test('set validates, coerces and clamps', () => {
  const { svc } = setup();
  assert.equal(svc.set('fov', 500), true); assert.equal(svc.get('fov'), schemaEntry('fov').max);
  svc.set('renderScale', 0.1); assert.equal(svc.get('renderScale'), 0.5);
  svc.set('renderScale', 0.67); assert.equal(svc.get('renderScale'), 0.65); // snapped to 0.05 steps
  svc.set('sensitivity', '1.234'); assert.equal(svc.get('sensitivity'), 1.25);
  svc.set('masterVolume', -3); assert.equal(svc.get('masterVolume'), 0);
  svc.set('invertY', 'true'); assert.equal(svc.get('invertY'), true);
  svc.set('invertY', 0); assert.equal(svc.get('invertY'), false);
  svc.set('difficulty', 'Veteran'); assert.equal(svc.get('difficulty'), 'veteran');
  svc.set('subtitleSize', 'Extra large'); assert.equal(svc.get('subtitleSize'), 'xl');

  const bad = quietly(() => [
    svc.set('difficulty', 'nightmare'), svc.set('fov', 'wide'), svc.set('fov', NaN), svc.set('bloom', { on: true }),
  ]);
  assert.deepEqual(bad.result, [false, false, false, false]);
  assert.equal(svc.get('difficulty'), 'veteran');
  assert.equal(svc.get('fov'), schemaEntry('fov').max);
  assert.equal(bad.warnings.length, 4);

  const unknown = quietly(() => svc.set('godMode', true));
  assert.equal(unknown.result, false);
  assert.match(unknown.warnings[0], /unknown setting "godMode"/);
  assert.ok(!('godMode' in svc.snapshot()));
});

test('settings:changed fires once per real change with {key, value}', () => {
  const { svc, changes } = setup();
  svc.set('musicVolume', 0.3);
  svc.set('musicVolume', 0.3); // unchanged: silent
  svc.set('musicVolume', 0.31); // snaps to 0.3: silent
  assert.deepEqual(changes, [{ key: 'musicVolume', value: 0.3 }]);
  const res = svc.setMany({ subtitles: false, hudScale: 1.1, nope: 1 });
  assert.deepEqual(res.rejected, ['nope']);
  assert.deepEqual(changes.slice(1).map((c) => c.key), ['subtitles', 'hudScale']);
});

test('quality preset cascades, tracks customisation and keeps custom keys', () => {
  const { svc, changes } = setup();
  svc.set('quality', 'low');
  for (const k of PRESET_KEYS) assert.equal(svc.get(k), QUALITY_PRESETS.low[k], `low ${k}`);
  assert.deepEqual(changes.map((c) => c.key), ['quality', ...PRESET_KEYS.filter((k) => QUALITY_PRESETS.low[k] !== QUALITY_PRESETS.high[k])]);
  assert.ok(changes.slice(1).every((c) => c.source === 'preset'));
  assert.equal(svc.presetState().custom, false);

  svc.set('bloom', true); // player customises a preset key
  assert.deepEqual(svc.get('customized'), ['bloom']);
  assert.deepEqual(svc.presetState(), { quality: 'low', custom: true, customized: ['bloom'], label: 'Custom', base: 'Low' });

  svc.set('quality', 'medium'); // medium has bloom on: the key rejoins the preset
  assert.deepEqual(svc.get('customized'), []);

  svc.set('filmGrain', true);
  svc.set('quality', 'low'); // customised filmGrain survives the preset change
  assert.equal(svc.get('filmGrain'), true);
  assert.equal(svc.get('shadows'), 'off');
  assert.deepEqual(svc.get('customized'), ['filmGrain']);

  svc.set('filmGrain', false); // back to the preset value: no longer custom
  assert.deepEqual(svc.get('customized'), []);

  svc.set('renderScale', 1);
  svc.applyPreset('low', { keepCustom: false });
  assert.equal(svc.get('renderScale'), QUALITY_PRESETS.low.renderScale);
  assert.equal(svc.presetState().custom, false);
});

test('setMany applies quality first so explicit graphics values win', () => {
  const { svc } = setup();
  svc.setMany({ shadows: 'low', quality: 'ultra', bloom: false });
  assert.equal(svc.get('quality'), 'ultra');
  assert.equal(svc.get('shadows'), 'low');
  assert.equal(svc.get('bloom'), false);
  assert.deepEqual(svc.get('customized').sort(), ['bloom', 'shadows']);
});

test('reset restores one category or everything', () => {
  const { svc } = setup();
  svc.setMany({ fov: 60, masterVolume: 0.2, quality: 'low', subtitles: false });
  svc.rebind('fire', 'KeyJ');
  svc.reset('audio');
  assert.equal(svc.get('masterVolume'), schemaEntry('masterVolume').default);
  assert.equal(svc.get('fov'), 60);
  svc.reset('graphics');
  assert.equal(svc.get('quality'), 'high');
  assert.equal(svc.get('shadows'), 'high');
  assert.equal(svc.get('bind:fire')[0], 'KeyJ');
  svc.reset('controls');
  assert.equal(svc.get('bindings'), null);
  svc.reset();
  assert.deepEqual(svc.snapshot(), defaultSettings());
  assert.equal(quietly(() => svc.reset('video')).result, false);
});

test('rebind swaps conflicting keys by default and updates input', () => {
  const { svc, input, changes } = setup();
  const r = svc.rebind('reload', 'KeyF');
  assert.deepEqual(r, { ok: true, changed: true, policy: 'swap', conflict: 'interact', conflictSlot: 0, swapped: 'KeyR' });
  assert.equal(input.keyFor('reload'), 'KeyF');
  assert.equal(input.keyFor('interact'), 'KeyR');
  assert.deepEqual(svc.get('bindings'), { reload: ['KeyF'], interact: ['KeyR'] });
  assert.equal(changes.at(-1).key, 'bindings');
  assert.deepEqual(changes.at(-1).actions, ['reload', 'interact']);

  // swapping back returns both actions to their defaults
  svc.rebind('reload', 'KeyR');
  assert.equal(svc.get('bindings'), null);
  assert.equal(svc.findConflict('KeyF', 'reload').action, 'interact');

  // input actually fires the rebound action
  svc.rebind('jump', 'KeyK', 1);
  input.setVirtual('jump', false);
  assert.deepEqual(svc.bindingsFor('jump'), ['Space', 'KeyK', null]);
});

test('rebind clear/reject policies, empty slots, own-slot moves and reserved keys', () => {
  const { svc, input } = setup();
  const rej = svc.rebind('fire', 'KeyG', 0, { policy: 'reject' });
  assert.deepEqual(rej, { ok: false, reason: 'conflict', conflict: 'frag', conflictSlot: 0, policy: 'reject' });
  assert.equal(input.keyFor('fire'), 'Mouse0');

  const clr = svc.rebind('fire', 'KeyG', 1, { policy: 'clear' });
  assert.equal(clr.conflict, 'frag');
  assert.equal(clr.swapped, null);
  assert.deepEqual(svc.get('bind:frag'), []);
  assert.deepEqual(svc.unboundActions(), ['frag']);
  assert.equal(input.keyFor('frag'), '');

  // swapping into an empty slot leaves the other action without that key
  const sw = svc.rebind('melee', 'Mouse0', 1);
  assert.equal(sw.conflict, 'fire');
  assert.equal(sw.swapped, null);
  assert.deepEqual(svc.get('bind:fire'), [null, 'KeyG']);
  assert.equal(input.keyFor('fire'), 'KeyG'); // input skips the empty primary slot

  // moving a key between an action's own slots swaps the slots
  svc.rebind('forward', 'ArrowUp', 0);
  assert.deepEqual(svc.get('bind:forward'), ['ArrowUp', 'KeyW']);

  assert.equal(svc.rebind('fire', 'Escape').reason, 'reserved');
  assert.equal(svc.rebind('pause', 'Escape').ok, true);
  assert.equal(svc.rebind('fire', 'F5').reason, 'reserved');
  assert.equal(svc.rebind('fire', '').reason, 'invalid-code');
  assert.equal(svc.rebind('fire', 'KeyL', 7).reason, 'invalid-slot');
  assert.equal(quietly(() => svc.rebind('teleport', 'KeyT')).result.reason, 'unknown-action');

  svc.clearBinding('sprint', 1);
  assert.deepEqual(svc.get('bind:sprint'), ['ShiftLeft']);
  svc.clearBinding('sprint');
  assert.deepEqual(svc.get('bind:sprint'), []);

  // resetting one action reclaims its defaults from whoever took them
  const rr = svc.resetBindings('frag');
  assert.deepEqual(svc.get('bind:frag'), ['KeyG']);
  assert.deepEqual(rr.cleared, [{ action: 'fire', code: 'KeyG' }]);
  svc.resetBindings();
  assert.equal(svc.get('bindings'), null);
  for (const a of ACTIONS) assert.equal(input.keyFor(a), DEFAULT_BINDINGS[a][0]);
});

test('set bind:<action> and bindings go through validation', () => {
  const { svc, input } = setup();
  assert.equal(svc.set('bind:interact', ['KeyE', 'KeyR']), true);
  assert.deepEqual(svc.get('bind:interact'), ['KeyE', 'KeyR']);
  assert.deepEqual(svc.get('bind:reload'), []); // new codes win over other actions
  assert.equal(input.keyFor('interact'), 'KeyE');
  assert.equal(svc.set('bind:interact', null), true); // null = that action's defaults
  assert.deepEqual(svc.get('bind:interact'), ['KeyF']);
  assert.equal(quietly(() => svc.set('bind:interact', ['Escape'])).result, false);
  assert.equal(quietly(() => svc.set('bindings', 'KeyW')).result, false);
  svc.set('bindings', { fire: ['Mouse2'], bogus: ['KeyZ'] });
  assert.deepEqual(svc.get('bind:fire'), ['Mouse2']);
  assert.deepEqual(svc.get('bind:ads'), []); // customised fire keeps the contested button
  assert.ok(!('bogus' in svc.get('bindings')));
});

test('bindingLabel gives readable names', () => {
  assert.equal(bindingLabel('Mouse0'), 'Mouse 1');
  assert.equal(bindingLabel('Mouse2'), 'Mouse 2');
  assert.equal(bindingLabel('Mouse1'), 'Mouse 3');
  assert.equal(bindingLabel('Mouse4'), 'Mouse 5');
  assert.equal(bindingLabel('ShiftLeft'), 'Left Shift');
  assert.equal(bindingLabel('ControlLeft'), 'Left Ctrl');
  assert.equal(bindingLabel('KeyF'), 'F');
  assert.equal(bindingLabel('Digit1'), '1');
  assert.equal(bindingLabel('Numpad5'), 'Num 5');
  assert.equal(bindingLabel('F3'), 'F3');
  assert.equal(bindingLabel('WheelUp'), 'Wheel Up');
  assert.equal(bindingLabel('Backquote'), '`');
  assert.equal(bindingLabel('Escape'), 'Esc');
  assert.equal(bindingLabel(''), 'Unbound');
  assert.equal(bindingLabel('LaunchMail'), 'Launch Mail');
  assert.equal(bindingLabel('KeyQ', new Map([['KeyQ', 'a']])), 'A'); // AZERTY layout map

  const { svc } = setup();
  assert.equal(svc.keyLabel('interact'), 'F');
  assert.equal(svc.format('bind:swap'), 'Wheel Up / Wheel Down / X');
  svc.setKeyboardLayout(new Map([['KeyF', 'f'], ['KeyW', 'z']]));
  assert.equal(svc.format('bind:forward'), 'Z / Up Arrow');
});

test('formatValue renders percent, degrees, multiplier, toggles and options', () => {
  assert.equal(formatValue(schemaEntry('masterVolume'), 0.8), '80%');
  assert.equal(formatValue(schemaEntry('fov'), 72), '72°');
  assert.equal(formatValue(schemaEntry('adsSensitivity'), 0.8), '0.80×');
  assert.equal(formatValue(schemaEntry('sensitivity'), 1), '1.00');
  assert.equal(formatValue(schemaEntry('bloom'), false), 'Off');
  assert.equal(formatValue(schemaEntry('subtitleSize'), 'xl'), 'Extra large');
});

test('migrate drops unknown keys, fills missing ones and repairs bad values', () => {
  const saved = {
    fov: 300, quality: 'medium', shadows: 'high', bloom: 'yes-please', difficulty: 'impossible',
    oldKey: 42, customized: ['vignette', 'nonsense'],
    bindings: { fire: ['Mouse0', 'Mouse0', 'NotA Code', 'Escape'], reload: ['KeyF'], warp: ['KeyT'] },
  };
  const out = migrateSettings(saved);
  assert.deepEqual(Object.keys(out).sort(), Object.keys(defaultSettings()).sort());
  assert.equal(out.fov, schemaEntry('fov').max);
  assert.equal(out.quality, 'medium');
  assert.equal(out.shadows, 'high');
  assert.equal(out.bloom, true); // invalid -> default
  assert.equal(out.difficulty, 'regular');
  assert.equal(out.musicVolume, defaultSettings().musicVolume); // filled
  assert.ok(!('oldKey' in out));
  assert.deepEqual(out.customized.sort(), ['antialias', 'filmGrain', 'renderScale', 'shadows']); // derived from values vs medium
  assert.deepEqual(out.bindings, { reload: ['KeyF'], interact: [] }); // fire cleaned back to default, interact lost F
  assert.equal(sanitizeBindings('junk'), null);
  assert.deepEqual(migrateSettings(null), defaultSettings());
  assert.deepEqual(migrateSettings([1, 2]), defaultSettings());
});

test('construction migrates state.settings in place and applies bindings to input', () => {
  const settings = { ...defaultSettings(), legacy: true, sfxVolume: 7, bindings: { interact: ['KeyE'] } };
  const { state, svc, input } = setup({ settings });
  assert.equal(state.settings, settings); // identity kept
  assert.ok(!('legacy' in state.settings));
  assert.equal(svc.get('sfxVolume'), 1);
  assert.equal(input.keyFor('interact'), 'KeyE');
});

test('persists through localStorage only when not headless', () => {
  const writes = [];
  const prev = globalThis.localStorage;
  globalThis.localStorage = { setItem: (k, v) => writes.push([k, v]), getItem: () => null };
  try {
    setup({ headless: true }).svc.set('fov', 66);
    assert.equal(writes.length, 0);
    const { svc } = setup({ headless: false });
    svc.setMany({ fov: 66, quality: 'low' });
    assert.equal(writes.length, 1); // one write for the whole batch
    const saved = JSON.parse(writes[0][1]);
    assert.equal(saved.settings.fov, 66);
    assert.equal(saved.settings.shadows, 'off');
  } finally {
    if (prev === undefined) delete globalThis.localStorage; else globalThis.localStorage = prev;
  }
});

test('checkpoint restore keeps the latest player settings', () => {
  const { state, events, svc, input, changes } = setup();
  const checkpointSettings = JSON.parse(JSON.stringify(state.settings));
  svc.set('fov', 85);
  svc.rebind('fire', 'KeyJ');
  state.settings = checkpointSettings; // what core/state restore() does
  changes.length = 0;
  events.emit('checkpoint:restored', {});
  assert.equal(state.settings, checkpointSettings);
  assert.equal(svc.get('fov'), 85);
  assert.equal(input.keyFor('fire'), 'KeyJ');
  assert.deepEqual(changes.map((c) => c.key).sort(), ['bindings', 'fov']);
  assert.ok(changes.every((c) => c.source === 'restore'));
});

test('mission reset (restore with kept settings) keeps the service working', () => {
  const { state, svc, input } = setup();
  svc.rebind('interact', 'KeyE');
  // game.js resetMissionState: restore(state, { ...fresh, ...keep }) copies settings into a new object
  restore(state, { ...createInitialState(1), settings: state.settings });
  assert.equal(svc.get('bind:interact')[0], 'KeyE');
  svc.set('fov', 60);
  assert.equal(state.settings.fov, 60);
  assert.equal(input.keyFor('interact'), 'KeyE');
});
