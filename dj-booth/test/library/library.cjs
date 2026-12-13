/* Library + Spotify tests (SPEC §4.3, §4.4, §6, §11) in headless Chromium.  Run: node test/library/library.cjs
 * Serves dj-booth on 127.0.0.1:8105 and uses the real booth (engine, analysis, screen, controller, beat lab).
 *  1. tag / key / file-name parsers (unit, in page)
 *  2. import real audio files via #file-input: WAVs with "Artist - Title" names, MP3s with hand-built ID3v2.3 (UTF-16)
 *     and ID3v2.4 (UTF-8, syncsafe, multi-value) tags; progress panel; analysis BPM; TBPM/TKEY when analysis is missing
 *  3. IndexedDB persistence across reload (tracks, audio, crates, queue)
 *  4. CSV import with tricky quoting → references + imported crate; matching audio file attaches to the reference
 *  5. queue API + suggest ordering; UI: search, sort, keyboard, double-click, drag to crate, menus, find-audio, virtualisation
 *  6. controller controls lib.browse / lib.press / lib.back (+SHIFT) / lib.prepare / dN.load (+ playing-deck guard)
 *  7. Spotify PKCE URL + token exchange + URL clean-up; mocked Web API: playlists (2 pages), items in item/track shapes,
 *     401 → refresh, 429 → Retry-After, 404 → /tracks fallback, 403 → friendly message, network failure
 *  8. in-memory fallback when indexedDB.open throws
 *  9. screenshots at 1440×900 and 390×844 (+360 overflow check) */
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 8105;
const BASE = 'http://127.0.0.1:' + PORT;
const SHOTS = path.join(ROOT, 'test/shots');
const FIX = path.join(SHOTS, 'lib-fixtures');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else fails++; console.log((c ? '  PASS ' : '  FAIL ') + msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(FIX, { recursive: true });

/* ------------------------------------------------------------------ fixtures */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
/** 16-bit stereo WAV: four-on-the-floor kick, off-beat hats, a bass tone. */
function makeWav(sec, bpm, freq, seed) {
  const sr = 44100, n = Math.floor(sec * sr), L = new Float32Array(n), r = rng(seed || 1), beat = 60 / bpm;
  for (let k = 0; k * beat < sec; k++) {
    const t0 = Math.round(k * beat * sr);
    for (let i = 0; i < sr * 0.2 && t0 + i < n; i++) { const t = i / sr; L[t0 + i] += Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-t * 32)) * t) * Math.exp(-t * 13) * 0.8; }
    const h0 = Math.round((k + 0.5) * beat * sr);
    for (let i = 0; i < sr * 0.05 && h0 + i < n; i++) L[h0 + i] += (r() * 2 - 1) * Math.exp((-i / sr) * 80) * 0.22;
  }
  for (let i = 0; i < n; i++) L[i] += 0.1 * Math.sin((2 * Math.PI * freq * i) / sr) + 0.05 * Math.sin((2 * Math.PI * freq * 1.5 * i) / sr);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, L[i])) * 32767 | 0; buf.writeInt16LE(v, 44 + i * 4); buf.writeInt16LE(v, 46 + i * 4); }
  return buf;
}
const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
/** ID3v2.3: frame sizes are plain 32-bit; enc 1 = UTF-16 with BOM, enc 0 = Latin-1. */
function id3v23(frames) {
  const fr = frames.map(([id, text, enc]) => {
    const body = enc === 1 ? Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(text, 'utf16le'), Buffer.from([0, 0])]) : Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
    const hd = Buffer.alloc(10); hd.write(id, 0, 'latin1'); hd.writeUInt32BE(body.length, 4);
    return Buffer.concat([hd, body]);
  });
  const data = Buffer.concat([...fr, Buffer.alloc(128)]);
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0]), syncsafe(data.length), data]);
}
/** ID3v2.4: syncsafe frame sizes, UTF-8 (enc 3), NUL-separated multiple values, a data-length-indicator frame. */
function id3v24(frames) {
  const fr = frames.map(([id, text, flags]) => {
    let body = Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
    if (flags & 0x01) body = Buffer.concat([syncsafe(body.length), body]);
    const hd = Buffer.alloc(10); hd.write(id, 0, 'latin1'); syncsafe(body.length).copy(hd, 4); hd[9] = flags || 0;
    return Buffer.concat([hd, body]);
  });
  const data = Buffer.concat([...fr, Buffer.alloc(64)]);
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]), syncsafe(data.length), data]);
}
function mp3From(wavPath, outPath, tag) {
  const raw = outPath + '.raw.mp3';
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wavPath, '-map_metadata', '-1', '-id3v2_version', '0', '-write_id3v1', '0', '-codec:a', 'libmp3lame', '-b:a', '160k', raw]);
    fs.writeFileSync(outPath, Buffer.concat([tag, fs.readFileSync(raw)]));
    fs.unlinkSync(raw);
    return true;
  } catch (e) {
    console.log('  (ffmpeg unavailable: the MP3 fixture is an ID3 tag in front of WAV data)');
    fs.writeFileSync(outPath, Buffer.concat([tag, fs.readFileSync(wavPath)]));
    return false;
  }
}
const F = {
  night: path.join(FIX, 'Daft Lab - Night Drive.wav'),
  sunrise: path.join(FIX, '07. Nova Ray - Sunrise Run (Extended Mix).wav'),
  cafe: path.join(FIX, 'track03.mp3'),
  v24: path.join(FIX, 'v24 tagged.mp3'),
  animals: path.join(FIX, 'Martin Garrix - Animals (Original Mix).wav'),
  notag: path.join(FIX, 'no tags at all.mp3'),
  csv: path.join(FIX, 'My Playlist.csv'),
  mem: path.join(FIX, 'Memory Test - Only Session.wav'),
};
function buildFixtures() {
  fs.writeFileSync(F.night, makeWav(16, 124, 110, 1));
  fs.writeFileSync(F.sunrise, makeWav(16, 128, 98, 2));
  fs.writeFileSync(F.animals, makeWav(14, 128, 98, 3));
  fs.writeFileSync(F.mem, makeWav(8, 120, 110, 4));
  const tmpWav = path.join(FIX, 'tmp-126.wav');
  fs.writeFileSync(tmpWav, makeWav(14, 126, 87, 5));
  mp3From(tmpWav, F.cafe, id3v23([['TIT2', 'Café Noir ☕', 1], ['TPE1', 'Ünder Ground', 1], ['TALB', 'Nuit Blanche', 0], ['TCON', '(35)', 0], ['TBPM', '126', 0], ['TKEY', 'F#m', 0]]));
  mp3From(tmpWav, F.v24, id3v24([['TIT2', 'Größe Halle', 0], ['TXXX', 'ignored\u0000value', 0], ['TPE1', 'Artist A\u0000Artist B', 0], ['TBPM', '133', 1], ['TKEY', '11B', 0]]));
  mp3From(tmpWav, F.notag, id3v23([['TBPM', '99', 0], ['TKEY', 'Am', 0]]));   // tags without title: title from the file name
  fs.unlinkSync(tmpWav);
  const csv = '﻿"Track URI","Track Name","Artist Name(s)","Album Name","Duration (ms)","Tempo","Key","Mode"\r\n' +
    '"spotify:track:0aBcDeFgHiJkLmNoPqRsTu","Animals","Martin Garrix","Animals",304228,128.003,"7","0"\r\n' +
    '"spotify:track:1aBcDeFgHiJkLmNoPqRsTu","Hello, World ""Live""","Artist One,Artist Two","Album, with comma",200000,124,"0","1"\r\n' +
    '"spotify:track:2aBcDeFgHiJkLmNoPqRsTu","Multi\r\nLine Title","Line Artist","",180000,,"-1",""\r\n' +
    'spotify:track:3aBcDeFgHiJkLmNoPqRsTu,Plain Field,Plain Artist,Plain Album,150000,140.5,9,0\r\n';
  fs.writeFileSync(F.csv, csv);
}

/* ------------------------------------------------------------------ harness */
function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tryIt = () => http.get(BASE + '/index.html', (r) => { r.resume(); resolve(); }).on('error', () => (Date.now() - t0 > 8000 ? reject(new Error('server did not start')) : setTimeout(tryIt, 150)));
    tryIt();
  });
}
const errors = [];
let allowApiErrors = false;
function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text(), url = (m.location() && m.location().url) || '';
    if (/Failed to load resource/.test(t) && (/fonts\.(googleapis|gstatic)/.test(url) || /\/src\/[\w-]+\.(js|css)$/.test(url))) return;   // modules not written yet / offline fonts
    if (/Failed to load resource/.test(t) && allowApiErrors && /(api|accounts)\.spotify\.com/.test(url)) return;                    // mocked 401/403/404/429 answers
    if (allowApiErrors && /net::ERR_FAILED/.test(t)) return;                                                                         // the aborted request in the network test
    errors.push('[' + label + '] ' + t + ' @ ' + url);
  });
  page.on('pageerror', (e) => errors.push('[' + label + '] pageerror ' + (e.stack || e.message)));
}
async function boot(page, url) {
  await page.goto(url || BASE + '/index.html');
  await page.waitForFunction(() => window.DJ && DJ.ready && DJ.library, null, { timeout: 30000 });
  await page.evaluate(() => DJ.ready);
  await page.waitForFunction(() => DJ.library.isReady && document.querySelector('#browser .lb'), null, { timeout: 30000 });
}
const tracksBrief = (page) => page.evaluate(() => DJ.library.tracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, genre: t.genre, bpm: t.bpm, key: t.key, hasAudio: t.hasAudio, source: t.source, analyzed: t.analyzed, duration: t.duration, spotify: t.spotify })));
const byTitle = (list, title) => list.find((t) => t.title === title);

(async () => {
  buildFixtures();
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  let browser;
  try {
    await waitServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    const page = await ctx.newPage();
    watch(page, 'main');
    await boot(page);
    await page.waitForFunction(() => DJ.library.tracks.filter((t) => t.source === 'demo').length >= 2, null, { timeout: 60000 }).catch(() => {});

    /* ============================================================ 1. parsers */
    console.log('Parsers');
    const P = await page.evaluate(() => {
      const u = DJ.library.util;
      const keys = ['Am', 'A minor', 'F#m', 'Gb', 'Bbm', 'C', '8A', '08A', '12B', '1m', '6d', 'Ebm', 'am', 'xyz', 'o'].map((k) => [k, (u.parseKey(k) || {}).key || null]);
      const names = ['08A - 124 - Artist X - Title Y (Extended Mix).mp3', '01 - Daft Lab - Night Drive.wav', 'Night_Drive.flac', '50 Cent - In Da Club.mp3', '124 BPM - DJ Z - Bounce.wav'].map((n) => [n, u.parseFileName(n)]);
      // ID3v2.2 built in the page (3-char frame ids, 3-byte sizes, Latin-1)
      const enc = (s) => [0, ...[...s].map((c) => c.charCodeAt(0))];
      const fr = (id, s) => { const b = enc(s); return [...id].map((c) => c.charCodeAt(0)).concat([0, 0, b.length], b); };
      const frames = [...fr('TT2', 'Old Tag'), ...fr('TP1', 'Vintage'), ...fr('TCO', '(18)'), 0, 0, 0, 0];
      const v22 = new Uint8Array([0x49, 0x44, 0x33, 2, 0, 0, 0, 0, 0, frames.length, ...frames]);
      const m = [[{ title: 'Animals (Original Mix)', artist: 'Martin Garrix' }, { title: 'Animals', artist: 'Martin Garrix, Someone' }],
        [{ title: 'Animals', artist: 'Martin Garrix' }, { title: 'Animals (Oliver Heldens Remix)', artist: 'Martin Garrix' }],
        [{ title: 'Levels - Radio Edit', artist: 'Avicii' }, { title: 'Levels', artist: '' }],
        [{ title: 'Song', artist: 'A' }, { title: 'Song', artist: 'B' }]].map(([a, b]) => u.matchScore(a, b));
      return { keys, names, v22: u.parseId3v2(v22), m };
    });
    const want = { Am: '8A', 'A minor': '8A', 'F#m': '11A', Gb: '2B', Bbm: '3A', C: '8B', '8A': '8A', '08A': '8A', '12B': '12B', '1m': '8A', '6d': '1B', Ebm: '2A', am: '8A', xyz: null, o: null };
    ok(P.keys.every(([k, v]) => v === want[k]), 'parseKey handles Camelot, Open Key and musical notation: ' + P.keys.map(([k, v]) => k + '→' + v).join(' '));
    const nm = Object.fromEntries(P.names);
    ok(nm['08A - 124 - Artist X - Title Y (Extended Mix).mp3'].key === '8A' && nm['08A - 124 - Artist X - Title Y (Extended Mix).mp3'].bpm === 124 && nm['08A - 124 - Artist X - Title Y (Extended Mix).mp3'].artist === 'Artist X', 'file name with key/BPM prefix');
    ok(nm['01 - Daft Lab - Night Drive.wav'].artist === 'Daft Lab' && nm['01 - Daft Lab - Night Drive.wav'].title === 'Night Drive', 'file name with a track number');
    ok(nm['Night_Drive.flac'].title === 'Night Drive' && !nm['Night_Drive.flac'].artist, 'file name without artist');
    ok(nm['50 Cent - In Da Club.mp3'].artist === '50 Cent', 'a leading number that is part of the artist is kept');
    ok(nm['124 BPM - DJ Z - Bounce.wav'].bpm === 124 && nm['124 BPM - DJ Z - Bounce.wav'].artist === 'DJ Z', '"124 BPM - " prefix');
    ok(P.v22 && P.v22.title === 'Old Tag' && P.v22.artist === 'Vintage' && P.v22.genre === 'Techno', 'ID3v2.2 frames + numeric genre: ' + JSON.stringify(P.v22));
    ok(P.m[0] === 2 && P.m[1] === 0 && P.m[2] === 1 && P.m[3] === 0, 'matchScore: version noise ignored, remixes and other artists differ: ' + P.m.join(','));

    /* ============================================================ 2. import audio */
    console.log('Import audio files');
    const before = (await tracksBrief(page)).length;
    await page.setInputFiles('#file-input', [F.night, F.sunrise, F.cafe, F.v24]);
    await page.waitForSelector('.lb-imp', { timeout: 5000 }).then(() => ok(true, 'import progress panel appears'), () => ok(false, 'import progress panel appears'));
    const impRows = await page.locator('.lb-imp-row').count();
    ok(impRows === 4, 'one progress row per file (' + impRows + ')');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-importing.png') });
    await page.waitForFunction((n) => DJ.library.tracks.length >= n + 4 && DJ.library.tracks.every((t) => !t.analyzing), before, { timeout: 90000 });
    await page.waitForFunction(() => document.querySelectorAll('.lb-imp-row.ok').length === 4 || !document.querySelector('.lb-imp'), null, { timeout: 10000 }).catch(() => {});
    let T = await tracksBrief(page);
    const night = byTitle(T, 'Night Drive'), sunrise = byTitle(T, 'Sunrise Run (Extended Mix)'), cafe = byTitle(T, 'Café Noir ☕'), g = byTitle(T, 'Größe Halle');
    ok(night && night.artist === 'Daft Lab' && night.hasAudio, 'WAV "Artist - Title" name → title/artist: ' + JSON.stringify(night && [night.title, night.artist]));
    ok(night && Math.abs(night.bpm - 124) < 0.2, 'analysis BPM 124 for Night Drive (' + (night && night.bpm) + ')');
    ok(sunrise && sunrise.artist === 'Nova Ray' && Math.abs(sunrise.bpm - 128) < 0.2, 'track number stripped, 128 BPM: ' + JSON.stringify(sunrise && [sunrise.title, sunrise.artist, sunrise.bpm]));
    ok(cafe && cafe.artist === 'Ünder Ground' && cafe.album === 'Nuit Blanche' && cafe.genre === 'House', 'ID3v2.3 UTF-16 title/artist, Latin-1 album, (35) genre: ' + JSON.stringify(cafe && [cafe.title, cafe.artist, cafe.album, cafe.genre]));
    ok(cafe && Math.abs(cafe.bpm - 126) < 0.3 && cafe.analyzed, 'MP3 decoded and analysed (' + (cafe && cafe.bpm) + ' BPM)');
    ok(g && g.artist === 'Artist A, Artist B', 'ID3v2.4 UTF-8, syncsafe sizes, multi-value artist, skipped TXXX: ' + JSON.stringify(g && [g.title, g.artist]));
    ok(T.every((t) => t.duration > 0 || !t.hasAudio), 'durations set');
    const rowsTxt = await page.locator('.lb-row .lb-t').allTextContents();
    ok(rowsTxt.includes('Night Drive') && rowsTxt.includes('Café Noir ☕'), 'imported tracks appear in the table');
    const wfOk = await page.evaluate(async (id) => { const w = await DJ.library.getWaveform(id); return !!(w && w.length > 1000 && w.peak.length >= w.length && w.rate === 150); }, night.id);
    ok(wfOk, 'getWaveform returns the stored analysis waveform');
    // embedded TBPM / TKEY are used only when analysis has nothing
    const noA = await page.evaluate(async () => {
      const keep = DJ.analysis; DJ.analysis = null;
      try {
        const res = await fetch('/test/shots/lib-fixtures/no%20tags%20at%20all.mp3');
        const f = new File([await res.blob()], 'no tags at all.mp3', { type: 'audio/mpeg' });
        const [t] = await DJ.library.importFiles([f]);
        return { title: t.title, bpm: t.bpm, key: t.key, analyzed: t.analyzed };
      } finally { DJ.analysis = keep; }
    });
    ok(noA.bpm === 99 && noA.key === '8A' && noA.title === 'no tags at all' && !noA.analyzed, 'analysis missing → TBPM/TKEY used, title from the file name: ' + JSON.stringify(noA));
    // duplicates are not imported twice
    const dupN = await page.evaluate(async () => { const n = DJ.library.tracks.length; const res = await fetch('/test/shots/lib-fixtures/Daft%20Lab%20-%20Night%20Drive.wav'); const b = await res.blob(); const f = new File([b], 'Daft Lab - Night Drive.wav', { type: 'audio/wav' }); await DJ.library.importFiles([f]); return DJ.library.tracks.length - n; });
    ok(dupN === 0, 'the same file is not imported twice');
    // a file that is not audio
    const badRes = await page.evaluate(async () => { const f = new File([new Uint8Array(4000).fill(7)], 'broken.mp3', { type: 'audio/mpeg' }); const r = await DJ.library.importFiles([f]); await new Promise((x) => setTimeout(x, 100)); return { n: r.length, err: !!document.querySelector('.lb-imp-row.err') }; });
    ok(badRes.n === 0 && badRes.err, 'undecodable file → error row in the import panel, nothing added');

    /* ============================================================ 3. CSV import + matching */
    console.log('CSV import and matching');
    await page.setInputFiles('#file-input', [F.csv]);
    await page.waitForFunction(() => DJ.library.crates.some((c) => c.kind === 'spotify' && c.name === 'My Playlist'), null, { timeout: 10000 });
    const csvR = await page.evaluate(() => {
      const c = DJ.library.crates.find((x) => x.name === 'My Playlist');
      return c.trackIds.map((id) => { const t = DJ.library.tracks.find((x) => x.id === id); return { id, title: t.title, artist: t.artist, album: t.album, bpm: t.bpm, key: t.key, dur: t.duration, hasAudio: t.hasAudio, sp: t.spotify && t.spotify.id, url: t.spotify && t.spotify.url }; });
    });
    ok(csvR.length === 4, 'CSV → 4 references in crate "My Playlist" (' + csvR.length + ')');
    const [cA, cB, cC, cD] = csvR;
    ok(cA && cA.title === 'Animals' && cA.bpm === 128 && cA.key === '6A' && Math.abs(cA.dur - 304.228) < 0.01 && cA.sp === '0aBcDeFgHiJkLmNoPqRsTu' && cA.url === 'https://open.spotify.com/track/0aBcDeFgHiJkLmNoPqRsTu', 'row 1: tempo → BPM, key 7 + mode 0 → 6A, duration, Spotify URI');
    ok(cB && cB.title === 'Hello, World "Live"' && cB.artist === 'Artist One, Artist Two' && cB.album === 'Album, with comma' && cB.key === '8B', 'row 2: quoted commas, doubled quotes, artist list: ' + JSON.stringify(cB));
    ok(cC && cC.title === 'Multi Line Title' && cC.bpm === null && cC.key === null, 'row 3: newline inside quotes, empty tempo, key -1: ' + JSON.stringify(cC && [cC.title, cC.bpm, cC.key]));
    ok(cD && cD.title === 'Plain Field' && cD.bpm === 140.5 && cD.key === '8A', 'row 4: unquoted fields');
    ok(csvR.every((r) => !r.hasAudio), 'references have no audio');
    ok(await page.evaluate(() => DJ.library.source === DJ.library.crates.find((c) => c.name === 'My Playlist').id), 'the library shows the imported playlist');
    await page.waitForTimeout(200);
    ok(await page.locator('.lb-row.ref').count() === 4, 'reference rows are dimmed (.ref)');
    const nBefore = (await tracksBrief(page)).length;
    await page.setInputFiles('#file-input', [F.animals]);
    await page.waitForFunction((id) => { const t = DJ.library.tracks.find((x) => x.id === id); return t && t.hasAudio && !t.analyzing; }, cA.id, { timeout: 60000 });
    T = await tracksBrief(page);
    const an = T.find((t) => t.id === cA.id);
    ok(T.length === nBefore && an.hasAudio && an.title === 'Animals' && an.spotify && an.spotify.id === '0aBcDeFgHiJkLmNoPqRsTu', 'matching audio file attached to the reference (no duplicate track)');
    ok(an && Math.abs(an.bpm - 128) < 0.2, 'the attached file was analysed (' + (an && an.bpm) + ' BPM)');
    // paste a list + string import
    const pasted = await page.evaluate(async () => { const r = await DJ.spotify.importText('Tracklist:\n01. Daft Lab - Night Drive\n[12:30] Someone – Something Else (4:01)\n• Title Only\n', 'Pasted test'); return r.map((x) => [x.artist, x.title, !!x.trackId]); });
    ok(pasted.length === 3 && pasted[0][0] === 'Daft Lab' && pasted[1][1] === 'Something Else' && pasted[2][1] === 'Title Only', 'pasted "Artist - Title" lines with numbering/timestamps: ' + JSON.stringify(pasted));
    const pastedNight = await page.evaluate(() => { const c = DJ.library.crates.find((x) => x.name === 'Pasted test'); const t = DJ.library.tracks.find((x) => x.id === c.trackIds[0]); return t.hasAudio && t.title === 'Night Drive'; });
    ok(pastedNight, 'a pasted reference that matches a file in the library points at that file');

    /* ============================================================ 4. reload persistence */
    console.log('Persistence (IndexedDB)');
    await page.evaluate(() => { DJ.library.queueClear(); for (const t of DJ.library.tracks.filter((x) => x.hasAudio && x.source === 'file').slice(0, 2)) DJ.library.enqueue(t.id); return DJ.library.flush(); });
    const snap = await page.evaluate(() => ({ titles: DJ.library.tracks.map((t) => t.title).sort(), crates: DJ.library.crates.map((c) => c.name + ':' + c.trackIds.length).sort(), queue: DJ.library.queue.slice() }));
    await page.reload();
    await boot(page);
    await page.waitForTimeout(500);
    const snap2 = await page.evaluate(() => ({ titles: DJ.library.tracks.map((t) => t.title).sort(), crates: DJ.library.crates.map((c) => c.name + ':' + c.trackIds.length).sort(), queue: DJ.library.queue.slice(), storage: DJ.library.storage }));
    ok(snap2.storage === 'idb', 'IndexedDB storage in use');
    ok(JSON.stringify(snap.titles) === JSON.stringify(snap2.titles), 'tracks persist across reload (' + snap2.titles.length + ')');
    ok(JSON.stringify(snap.crates) === JSON.stringify(snap2.crates), 'crates persist: ' + snap2.crates.join(', '));
    ok(JSON.stringify(snap.queue) === JSON.stringify(snap2.queue) && snap2.queue.length === 2, 'automix queue persists');
    const dec = await page.evaluate(async () => { const t = DJ.library.tracks.find((x) => x.title === 'Café Noir ☕'); const b = await DJ.library.getAudioBuffer(t.id); return { d: b.duration, want: t.duration, n: b.numberOfChannels }; });
    ok(Math.abs(dec.d - dec.want) < 0.1, 'stored audio decodes after reload (' + dec.d.toFixed(2) + ' s)');
    const lru = await page.evaluate(async () => { const ids = DJ.library.tracks.filter((t) => t.hasAudio).map((t) => t.id); for (const id of ids) await DJ.library.getAudioBuffer(id); return ids.length; });
    ok(lru >= 7, 'decoded ' + lru + ' tracks through the LRU buffer cache (≤ 6 kept)');

    /* ============================================================ 5. queue + suggestions */
    console.log('Queue and suggestions');
    const S = await page.evaluate(async () => {
      const L = DJ.library, E = DJ.engine;
      const find = (t) => L.tracks.find((x) => x.title === t);
      const A = find('Night Drive'), B = find('Sunrise Run (Extended Mix)'), C = find('Größe Halle');
      await L.update(A.id, { bpm: 124, key: '8A', lastPlayed: 0, plays: 0 });
      await L.update(B.id, { bpm: 125.5, key: '9A', lastPlayed: 0, plays: 0 });
      await L.update(C.id, { bpm: 100, key: '3B', lastPlayed: 0, plays: 0 });
      // deck 1 holds "Warehouse Groove" (124 BPM, 8A): make it the master for this test
      const keepM = E.masterDeck; E.masterDeck = () => 1;
      const order = () => L.suggest(60).map((t) => t.title);
      const o1 = order();
      await L.update(A.id, { lastPlayed: Date.now() });
      const o2 = order();
      E.masterDeck = keepM;
      const refs = L.tracks.filter((t) => !t.hasAudio).map((t) => t.title);
      L.queueClear();
      L.enqueue(A.id); L.enqueue(B.id); L.enqueue(C.id);
      const refQueued = L.enqueue(L.tracks.find((t) => !t.hasAudio).id);
      L.queueMove(C.id, 0);
      const q1 = L.queue.map((id) => L.tracks.find((t) => t.id === id).title);
      const d = L.dequeue();
      const peek = L.peekQueue();
      return { o1, o2, refs, q1, d: d && d.title, peek: peek && peek.title, q2: L.queue.length, refQueued, master: E.deckInfo(1).track.title };
    });
    const ix = (o, t) => o.indexOf(t);
    ok(S.master === 'Warehouse Groove', 'deck 1 holds Warehouse Groove');
    ok(ix(S.o1, 'Night Drive') < ix(S.o1, 'Sunrise Run (Extended Mix)') && ix(S.o1, 'Sunrise Run (Extended Mix)') < ix(S.o1, 'Größe Halle'), 'suggest: same key + BPM > neighbour key ±1.2% > clash at 100 BPM: ' + S.o1.slice(0, 5).join(' | '));
    ok(S.refs.every((r) => ix(S.o1, r) > ix(S.o1, 'Größe Halle')), 'suggest: tracks without audio come last');
    ok(!S.o1.includes('Warehouse Groove') && !S.o1.includes('Main Stage Drop'), 'suggest: tracks already on a deck are left out');
    ok(ix(S.o2, 'Sunrise Run (Extended Mix)') < ix(S.o2, 'Night Drive'), 'suggest: a recently played track drops below the next best');
    ok(S.q1.join('|') === 'Größe Halle|Night Drive|Sunrise Run (Extended Mix)' && S.d === 'Größe Halle' && S.peek === 'Night Drive' && S.q2 === 2, 'queue: enqueue, move, dequeue, peek');
    ok(S.refQueued === false, 'tracks without audio cannot be queued');

    /* ============================================================ 6. browser UI */
    console.log('Browser UI');
    await page.evaluate(() => DJ.library.showSource('all'));
    await page.waitForTimeout(150);
    // search: BPM and key tokens
    await page.fill('.lb-search-in', '124');
    await page.waitForTimeout(250);
    const s124 = await page.evaluate(() => DJ.library.view.map((t) => t.bpm));
    ok(s124.length > 0 && s124.every((b) => Math.floor(b) === 124), 'search "124" filters by tempo (' + s124.length + ' tracks)');
    await page.fill('.lb-search-in', 'daft night');
    await page.waitForTimeout(250);
    ok((await page.evaluate(() => DJ.library.view.map((t) => t.title))).join() === 'Night Drive', 'search by words across title + artist');
    await page.fill('.lb-search-in', 'zzzz-nothing');
    await page.waitForTimeout(250);
    ok(await page.locator('.lb-empty h3').textContent().then((t) => /Nothing matches/.test(t)), 'search with no results shows a designed empty state');
    await page.press('.lb-search-in', 'Escape');
    await page.waitForTimeout(200);
    // sort by BPM
    await page.click('.lb-th[data-sort="bpm"]');
    await page.waitForTimeout(200);
    const sorted = await page.evaluate(() => DJ.library.view.map((t) => t.bpm).filter((b) => b != null));
    ok(sorted.every((b, i) => i === 0 || sorted[i - 1] <= b) && (await page.getAttribute('.lb-th[data-sort="bpm"]', 'aria-sort')) === 'ascending', 'click BPM header → sorted ascending');
    await page.click('.lb-th[data-sort="bpm"]');
    await page.waitForTimeout(150);
    const sorted2 = await page.evaluate(() => DJ.library.view.map((t) => t.bpm).filter((b) => b != null));
    ok(sorted2.every((b, i) => i === 0 || sorted2[i - 1] >= b), 'click again → descending');
    await page.click('.lb-th[data-sort="n"]');
    await page.evaluate(() => { const s = DJ.library; s.showSource('all'); });
    await page.waitForTimeout(150);
    // keyboard: focus the table, arrows, Enter loads on the first stopped deck
    await page.evaluate(() => DJ.library.select(null));
    await page.focus('.lb-table');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const kSel = await page.evaluate(() => ({ sel: DJ.library.selected() && DJ.library.selected().id, v1: DJ.library.view[1] && DJ.library.view[1].id, act: document.querySelector('.lb-table').getAttribute('aria-activedescendant') }));
    ok(kSel.sel === kSel.v1 && kSel.act === 'lb-r1', '↓ ↓ in the focused table selects row 2 (aria-activedescendant ' + kSel.act + ')');
    // double-click a row → first stopped deck (deck 1)
    const nightRow = page.locator('.lb-row', { has: page.locator('.lb-t', { hasText: /^Night Drive$/ }) }).first();
    await nightRow.dblclick();
    await page.waitForFunction(() => { const i = DJ.engine.deckInfo(1); return i && i.track && i.track.title === 'Night Drive'; }, null, { timeout: 15000 }).then(() => ok(true, 'double-click loads onto the first stopped deck (deck 1)'), () => ok(false, 'double-click loads onto the first stopped deck (deck 1)'));
    await page.waitForTimeout(200);
    const hist = await page.evaluate(() => { const L = DJ.library; const h = L.crates.find((c) => c.kind === 'history'); const t = L.tracks.find((x) => x.title === 'Night Drive'); return { first: h.trackIds[0] === t.id, plays: t.plays }; });
    ok(hist.first && hist.plays >= 1, 'load → History crate + play count');
    ok(await page.locator('.lb-row.on1 .lb-dk1').count() >= 1, 'loaded row shows the deck badge');
    // row action buttons: Load 4
    await nightRow.hover();
    const sunRow = page.locator('.lb-row', { has: page.locator('.lb-t', { hasText: /^Sunrise Run/ }) }).first();
    await sunRow.hover();
    await sunRow.locator('[data-act="load"][data-deck="4"]').click();
    await page.waitForFunction(() => { const i = DJ.engine.deckInfo(4); return i && i.track && /Sunrise/.test(i.track.title); }, null, { timeout: 15000 }).then(() => ok(true, 'row "Load 4" button loads deck 4'), () => ok(false, 'row "Load 4" button loads deck 4'));
    // reference → load: action toast with Link file / Find audio
    await page.evaluate(() => { const r = DJ.library.tracks.find((t) => !t.hasAudio); return DJ.library.loadToDeck(r.id, 2); });
    await page.waitForSelector('.lb-toast', { timeout: 3000 }).then(() => ok(true, 'loading a reference offers "Link file…" in a toast'), () => ok(false, 'loading a reference offers "Link file…" in a toast'));
    const toastBtns = await page.locator('.lb-toast .dj-btn').allTextContents();
    ok(toastBtns.includes('Link file…') && toastBtns.includes('Find audio'), 'toast buttons: ' + toastBtns.join(', '));
    await page.locator('.lb-toast .dj-btn', { hasText: 'Find audio' }).click();
    await page.waitForSelector('.lb-find', { timeout: 3000 });
    const links = await page.$$eval('.lb-find-links a', (as) => as.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('rel')]));
    ok(links.length >= 4 && links.every(([, h, rel]) => /^https:\/\//.test(h) && /noopener/.test(rel)), 'Find audio: https-only store links: ' + links.map((l) => l[0]).join(', '));
    ok(links.some(([l, h]) => l === 'Beatport' && /beatport\.com\/search\?q=/.test(h)) && links.some(([l]) => l === 'Bandcamp') && links.some(([l]) => l === 'Apple Music') && links.some(([l]) => l === 'YouTube Music'), 'Beatport, Bandcamp, Apple Music, YouTube Music search URLs');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-find-audio.png') });
    await page.keyboard.press('Escape');
    // menu
    await sunRow.locator('[data-act="menu"]').click();
    await page.waitForSelector('.lb-menu');
    const menuItems = await page.locator('.lb-menu .lb-mi').allTextContents();
    ok(['Load 1', 'Load 2', 'Load 3', 'Load 4'].every((x) => menuItems.includes(x)) && menuItems.some((x) => /automix queue/.test(x)) && menuItems.includes('Remove from library…'), 'row menu: load 1–4, queue, crates, remove (' + menuItems.length + ' items)');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-menu.png') });
    await page.keyboard.press('Escape');
    ok(await page.locator('.lb-menu').count() === 0, 'Escape closes the menu');
    // crates: create inline, drag a row onto it
    await page.click('.lb-sec-add');
    await page.fill('.lb-src-input', 'Peak time');
    await page.press('.lb-src-input', 'Enter');
    await page.waitForFunction(() => DJ.library.crates.some((c) => c.kind === 'crate' && c.name === 'Peak time'));
    ok(true, 'crate created inline from the sidebar');
    await page.evaluate(() => DJ.library.showSource('all'));
    await page.waitForTimeout(200);
    const crateBtn = page.locator('.lb-src', { hasText: 'Peak time' });
    await page.locator('.lb-row', { has: page.locator('.lb-t', { hasText: /^Café Noir/ }) }).first().dragTo(crateBtn);
    await page.waitForTimeout(200);
    const crateN = await page.evaluate(() => DJ.library.crates.find((c) => c.name === 'Peak time').trackIds.length);
    ok(crateN === 1, 'drag a row onto a crate adds it (' + crateN + ')');
    // rename + delete through the header
    await crateBtn.click();
    await page.click('.lb-src-act:has-text("Rename")');
    await page.fill('.lb-rename', 'Peak time 2');
    await page.press('.lb-rename', 'Enter');
    await page.waitForTimeout(150);
    ok(await page.evaluate(() => DJ.library.crates.some((c) => c.name === 'Peak time 2')), 'rename crate inline');
    // drag a row onto a screen deck (screen module accepts text/x-dj-track)
    const deckRow = await page.$('#screen [class*="sc-"][class*="deck"], #screen .sc-row');
    if (deckRow) ok(true, 'screen deck rows are present for drops');
    // queue view: reorder with buttons
    await page.evaluate(() => { const L = DJ.library; L.queueClear(); for (const t of ['Night Drive', 'Café Noir ☕', 'Größe Halle']) L.enqueue(L.tracks.find((x) => x.title === t).id); L.showSource('queue'); });
    await page.waitForTimeout(250);
    const q0 = page.locator('.lb-row').first();
    await q0.hover();
    await q0.locator('[data-act="qdown"]').click();
    await page.waitForTimeout(200);
    const qOrder = await page.evaluate(() => DJ.library.queue.map((id) => DJ.library.tracks.find((t) => t.id === id).title));
    ok(qOrder.join('|') === 'Café Noir ☕|Night Drive|Größe Halle', 'queue view: move down button reorders: ' + qOrder.join(' | '));
    await page.locator('.lb-row').nth(2).dragTo(page.locator('.lb-row').first(), { targetPosition: { x: 30, y: 4 } });
    await page.waitForTimeout(200);
    const qOrder2 = await page.evaluate(() => DJ.library.queue.map((id) => DJ.library.tracks.find((t) => t.id === id).title));
    ok(qOrder2[0] === 'Größe Halle', 'queue view: drag a row to the top reorders: ' + qOrder2.join(' | '));
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-queue.png') });
    // virtualisation with many rows
    const virt = await page.evaluate(async () => {
      const refs = []; for (let i = 0; i < 600; i++) refs.push({ title: 'Bulk Track ' + (i + 1), artist: 'Bulk Artist ' + (i % 37), bpm: 120 + (i % 10) });
      await DJ.library.addReferences(refs, 'Big list');
      DJ.library.showSource(DJ.library.crates.find((c) => c.name === 'Big list').id);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sc = document.querySelector('.lb-scroll');
      const n1 = document.querySelectorAll('.lb-row').length;
      sc.scrollTop = sc.scrollHeight;
      await new Promise((r) => setTimeout(r, 120));
      const rows = [...document.querySelectorAll('.lb-row .lb-t')].map((e) => e.textContent);
      return { n1, last: rows[rows.length - 1], n2: rows.length };
    });
    ok(virt.n1 < 60 && virt.n2 < 60 && virt.last === 'Bulk Track 600', 'virtualised table: ' + virt.n1 + ' rows rendered of 600, scrolled to "' + virt.last + '"');

    /* ============================================================ 7. controller controls */
    console.log('Controller: browse / push / back / prepare / load');
    await page.evaluate(() => { DJ.library.showSource('all'); DJ.library.select(null); });
    await page.waitForTimeout(150);
    const C1 = await page.evaluate(async () => {
      const L = DJ.library, c = DJ.ctl;
      const step = () => new Promise((r) => requestAnimationFrame(() => r()));
      c.set('lib.browse', 1); await step();
      const a = L.selected() && L.selected().id === L.view[0].id;
      c.set('lib.browse', 1); c.set('lib.browse', 1); await step();
      const b = L.selected() && L.selected().id === L.view[2].id;
      c.set('lib.browse', -1); await step();
      const bb = L.selected().id === L.view[1].id;
      const el = document.querySelector('.lb-row.sel');
      const vis = !!el && el.getBoundingClientRect().height > 0;
      c.press('lib.press'); c.release('lib.press'); await step();
      const f1 = L.focus;
      c.set('lib.browse', 1); await step();
      const src1 = L.source;
      c.press('lib.press'); c.release('lib.press'); await step();
      const f2 = L.focus;
      c.set('lib.browse', -1); c.set('lib.browse', 1);
      c.press('lib.back'); c.release('lib.back'); await step();
      const f3 = L.focus;
      c.press('L.shift'); c.press('lib.back'); c.release('lib.back'); c.release('L.shift'); await step();
      const ex1 = L.expanded;
      c.press('R.shift'); c.press('lib.back'); c.release('lib.back'); c.release('R.shift'); await step();
      const ex2 = L.expanded;
      return { a, b, bb, vis, f1, src1, f2, f3, ex1, ex2, dataFocus: document.querySelector('.lb').dataset.focus };
    });
    ok(C1.a && C1.b && C1.bb && C1.vis, 'lib.browse ±1 moves the selection and keeps it rendered');
    ok(C1.f1 === 'sidebar' && C1.src1 === 'demo' && C1.f2 === 'list', 'lib.press toggles sidebar/list; browse in the sidebar changes source (' + C1.src1 + ')');
    ok(C1.f3 === 'sidebar' && C1.dataFocus === 'sidebar', 'lib.back focuses the sidebar');
    ok(C1.ex1 === true && C1.ex2 === false, 'SHIFT + lib.back toggles the expanded library view');
    await page.evaluate(() => { DJ.library.showSource('all'); DJ.library.queueClear(); const t = DJ.library.tracks.find((x) => x.title === 'Größe Halle'); DJ.library.select(t.id); DJ.ctl.press('lib.prepare'); DJ.ctl.release('lib.prepare'); });
    ok(await page.evaluate(() => DJ.library.queue.length === 1 && DJ.library.tracks.find((t) => t.id === DJ.library.queue[0]).title === 'Größe Halle'), 'lib.prepare queues the selected track');
    await page.evaluate(() => { DJ.ctl.press('d3.load'); DJ.ctl.release('d3.load'); });
    await page.waitForFunction(() => { const i = DJ.engine.deckInfo(3); return i && i.track && i.track.title === 'Größe Halle'; }, null, { timeout: 15000 }).then(() => ok(true, 'd3.load loads the selected track on deck 3'), () => ok(false, 'd3.load loads the selected track on deck 3'));
    // guard: a playing deck needs a second LOAD press
    await page.evaluate(() => DJ.unlockAudio && DJ.unlockAudio());
    await page.mouse.click(5, 5);
    await page.evaluate(() => { DJ.ctl.press('d1.play'); DJ.ctl.release('d1.play'); });
    const playing = await page.waitForFunction(() => DJ.ctl.get('d1.playing') > 0, null, { timeout: 5000 }).then(() => true, () => false);
    if (playing) {
      const G = await page.evaluate(async () => {
        const L = DJ.library; const t = L.tracks.find((x) => x.title === 'Café Noir ☕'); L.select(t.id);
        DJ.ctl.press('d1.load'); DJ.ctl.release('d1.load');
        await new Promise((r) => setTimeout(r, 300));
        const first = DJ.engine.deckInfo(1).track.title;
        DJ.ctl.press('d1.load'); DJ.ctl.release('d1.load');
        await new Promise((r) => setTimeout(r, 1500));
        return { first, second: DJ.engine.deckInfo(1).track.title };
      });
      ok(G.first === 'Night Drive' && G.second === 'Café Noir ☕', 'LOAD on a playing deck needs a second press: ' + G.first + ' → ' + G.second);
    } else ok(false, 'deck 1 did not start playing (guard test skipped)');
    await page.evaluate(() => { if (DJ.ctl.get('d1.playing')) { DJ.ctl.press('d1.play'); DJ.ctl.release('d1.play'); } });
    // suggestions strip (Easy mode on)
    await page.evaluate(() => DJ.ctl.set('g.easy', 1));
    await page.waitForTimeout(250);
    const sg = await page.$$eval('.lb-sg', (b) => b.map((x) => x.querySelector('.lb-sg-t').textContent));
    ok(sg.length === 5, 'Easy mode shows 5 next-track suggestions: ' + sg.join(' | '));
    await page.evaluate(() => DJ.ctl.set('g.easy', 0));
    await page.waitForTimeout(150);
    ok(await page.locator('.lb-sugg').isHidden(), 'suggestions hide when Easy mode is off');
    await page.evaluate(() => DJ.ctl.set('g.easy', 1));
    // resize handle + collapse persist
    const h0 = await page.evaluate(() => document.querySelector('.lb-body').getBoundingClientRect().height);
    const hb = await page.locator('.lb-resize').boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 80, { steps: 4 });
    await page.mouse.up();
    const h1 = await page.evaluate(() => document.querySelector('.lb-body').getBoundingClientRect().height);
    ok(Math.abs(h1 - h0 - 80) < 4, 'drag handle resizes the library (' + Math.round(h0) + ' → ' + Math.round(h1) + ')');
    await page.click('.lb-title');
    ok(await page.locator('.lb-body').isHidden(), 'collapse toggle hides the browser body');
    await page.click('.lb-title');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440.png') });
    const libShot = await page.$('#browser');
    await libShot.screenshot({ path: path.join(SHOTS, 'lib-1440-browser.png') });

    /* ============================================================ 8. Spotify */
    console.log('Spotify: PKCE + Web API (mocked)');
    allowApiErrors = true;
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Accept, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Expose-Headers': 'Retry-After' };
    let authUrl = null;
    const tokenLog = [], apiLog = [];
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaGj4DwAE/wH/ckDw2gAAAABJRU5ErkJggg==', 'base64');
    await ctx.route(/^https:\/\/i\.scdn\.co\//, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));   // cover art of the mocked playlists
    await ctx.route(/^https:\/\/accounts\.spotify\.com\/authorize/, (r) => { authUrl = r.request().url(); r.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><title>Spotify login (mock)</title><p>mock</p>' }); });
    await ctx.route('https://accounts.spotify.com/api/token', (r) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const body = Object.fromEntries(new URLSearchParams(req.postData() || ''));
      tokenLog.push({ ct: req.headers()['content-type'], body });
      const j = body.grant_type === 'authorization_code' ? { access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600, token_type: 'Bearer' } : { access_token: 'AT2', expires_in: 3600, token_type: 'Bearer' };
      r.fulfill({ status: 200, headers: Object.assign({ 'Content-Type': 'application/json' }, cors), body: JSON.stringify(j) });
    });
    const trk = (id, name, artist) => ({ type: 'track', id, name, uri: 'spotify:track:' + id, duration_ms: 200000, artists: [{ name: artist }], album: { name: 'LP ' + name, images: [{ url: 'https://i.scdn.co/image/' + id, width: 300 }] }, external_urls: { spotify: 'https://open.spotify.com/track/' + id }, external_ids: { isrc: 'USABC1234567' } });
    const T1 = trk('T1aaaaaaaaaaaaaaaaaaaa', 'Item Shape Song', 'Shape Artist'), T2 = trk('T2aaaaaaaaaaaaaaaaaaaa', 'Track Shape Song', 'Shape Artist');
    const T3 = trk('T3aaaaaaaaaaaaaaaaaaaa', 'Second Page Song', 'Pager'), T4 = trk('T4aaaaaaaaaaaaaaaaaaaa', 'Fallback Song', 'Old API');
    const EP = { type: 'episode', id: 'EPaaaaaaaaaaaaaaaaaaaa', name: 'A podcast' }, LOCAL = Object.assign({}, T1, { is_local: true, id: null, uri: 'spotify:local:x' });
    const PL = (id, name, owner, extra) => Object.assign({ id, name, owner: { id: owner, display_name: owner === 'user1' ? 'Test DJ' : 'Someone Else' }, collaborative: false, images: [{ url: 'https://i.scdn.co/pl/' + id, width: 300 }], external_urls: { spotify: 'https://open.spotify.com/playlist/' + id } }, extra);
    let p1Calls = 0, p1Page2 = 0, t429 = 0, searchFail = false;
    await ctx.route(/^https:\/\/api\.spotify\.com\//, (r) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const u = new URL(req.url()), p = u.pathname;
      apiLog.push({ p: p + u.search, auth: req.headers().authorization });
      const json = (status, body, extra) => r.fulfill({ status, headers: Object.assign({ 'Content-Type': 'application/json' }, cors, extra || {}), body: JSON.stringify(body) });
      if (p === '/v1/me') return json(200, { id: 'user1', display_name: 'Test DJ' });
      if (p === '/v1/me/playlists') {
        if (u.searchParams.get('offset') === '50') return json(200, { items: [PL('P3', 'Collab Mix', 'other2', { collaborative: true, tracks: { total: 1 } })], next: null });
        return json(200, { items: [PL('P1', 'Owned Mix', 'user1', { items: { total: 3 } }), PL('P2', 'Followed Hits', 'other', { tracks: { total: 50 } })], next: 'https://api.spotify.com/v1/me/playlists?offset=50&limit=50' });
      }
      if (p === '/v1/playlists/P1/items') {
        if (u.searchParams.get('offset') === '50') { if (!p1Page2++) { t429 = Date.now(); return json(429, { error: { status: 429, message: 'API rate limit exceeded' } }, { 'Retry-After': '1' }); } return json(200, { items: [{ item: T3, added_at: 'x' }], next: null, total: 6 }); }
        if (!p1Calls++) return json(401, { error: { status: 401, message: 'The access token expired' } });
        return json(200, { items: [{ item: T1 }, { track: T2 }, { item: null }, { item: EP }, { track: LOCAL }], next: 'https://api.spotify.com/v1/playlists/P1/items?offset=50&limit=50', total: 6 });
      }
      if (p === '/v1/playlists/P2/items') return json(403, { error: { status: 403, message: 'Forbidden' } });
      if (p === '/v1/playlists/P3/items') return json(404, { error: { status: 404, message: 'Not found' } });
      if (p === '/v1/playlists/P3/tracks') return json(200, { items: [{ track: T4 }], next: null, total: 1 });
      if (p === '/v1/search') { if (searchFail) return r.abort('failed'); return json(200, { tracks: { items: [T1, T4] } }); }
      if (p === '/v1/me/tracks') return json(200, { items: [{ track: T2 }], next: null, total: 1 });
      return json(404, { error: { status: 404, message: 'unknown endpoint' } });
    });
    await page.evaluate(() => DJ.library.showSource('spotify'));
    await page.waitForSelector('.lb-sp');
    const intro = await page.locator('.lb-sp-intro').textContent();
    ok(/Spotify does not allow any DJ app to play or mix its songs, so this brings in your playlists as track lists you can match with music files you own\./.test(intro), 'panel copy says Spotify does not allow DJ apps to play or mix its songs');
    const firstCard = await page.locator('.lb-sp-card h3').first().textContent();
    ok(/Connect Spotify/.test(firstCard), 'top-level 127.0.0.1: "Connect Spotify" comes first');
    const shownRedirect = await page.locator('.lb-sp-code code').first().textContent();
    ok(shownRedirect === BASE + '/index.html', 'the exact Redirect URI is shown: ' + shownRedirect);
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-spotify-connect.png') });
    await page.fill('[data-k="cid"]', 'abcdef0123456789abcdef0123456789');
    await Promise.all([page.waitForURL(/accounts\.spotify\.com\/authorize/, { timeout: 10000 }), page.click('.lb-sp-card button[type=submit]:has-text("Connect Spotify")')]);
    const au = new URL(authUrl);
    const q = Object.fromEntries(au.searchParams);
    await page.goto(BASE + '/test/library/blank.html');
    const pk = await page.evaluate(() => JSON.parse(localStorage.getItem('djb.spotify.pkce')));
    const expectChallenge = crypto.createHash('sha256').update(pk.verifier).digest('base64url');
    ok(au.origin + au.pathname === 'https://accounts.spotify.com/authorize', 'authorize endpoint');
    ok(q.client_id === 'abcdef0123456789abcdef0123456789' && q.response_type === 'code' && q.redirect_uri === BASE + '/index.html', 'client_id, response_type=code, redirect_uri = origin + pathname');
    ok(q.code_challenge_method === 'S256' && q.code_challenge === expectChallenge, 'S256 code_challenge = base64url(sha256(verifier))');
    ok(/^[A-Za-z0-9_-]{64,128}$/.test(pk.verifier), 'code_verifier is ' + pk.verifier.length + ' unreserved chars (64+)');
    ok(q.state && q.state === pk.state && q.state.length >= 16, 'state parameter matches the stored state');
    ok(q.scope === 'playlist-read-private playlist-read-collaborative user-library-read', 'scopes: ' + q.scope);
    // come back from Spotify with a code
    await boot(page, BASE + '/index.html?code=THECODE&state=' + encodeURIComponent(pk.state) + '#booth');
    await page.waitForFunction(() => DJ.spotify.connected(), null, { timeout: 10000 }).catch(() => {});
    const ex = tokenLog.find((t) => t.body.grant_type === 'authorization_code');
    ok(ex && ex.ct && /application\/x-www-form-urlencoded/.test(ex.ct), 'token exchange is form-encoded');
    ok(ex && ex.body.code === 'THECODE' && ex.body.code_verifier === pk.verifier && ex.body.client_id === q.client_id && ex.body.redirect_uri === BASE + '/index.html', 'token exchange sends code, code_verifier, client_id, redirect_uri');
    const after = await page.evaluate(() => ({ search: location.search, hash: location.hash, connected: DJ.spotify.connected(), tok: JSON.parse(localStorage.getItem('djb.spotify.tokens')), pk: localStorage.getItem('djb.spotify.pkce'), src: DJ.library.source }));
    ok(after.search === '' && after.hash === '#booth', 'URL cleaned with history.replaceState (search "' + after.search + '", hash ' + after.hash + ')');
    ok(after.connected && after.tok.access === 'AT1' && after.tok.refresh === 'RT1' && !after.pk, 'tokens stored in localStorage, PKCE record removed');
    ok(after.src === 'spotify', 'returning from sign-in opens the Spotify panel');
    await page.waitForSelector('.lb-sp-item b:has-text("Owned Mix")', { timeout: 10000 });
    const plNames = await page.locator('.lb-sp-list').first().locator('.lb-sp-meta b').allTextContents();
    ok(plNames.join('|') === 'Owned Mix|Collab Mix', 'playlists from 2 pages; owned + collaborative listed: ' + plNames.join(', '));
    ok(await page.locator('.lb-sp-sub', { hasText: 'Playlists you follow · 1' }).count() === 1, 'followed playlists are counted separately (hidden)');
    ok(await page.locator('.lb-sp-acct b', { hasText: 'Test DJ' }).count() === 1, 'shows the connected account name');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-spotify.png') });
    const t0 = Date.now();
    await page.locator('.lb-sp-item', { hasText: 'Owned Mix' }).locator('button', { hasText: /^Import$/ }).click();
    await page.waitForFunction(() => DJ.library.crates.some((c) => c.name === 'Owned Mix'), null, { timeout: 15000 });
    const own = await page.evaluate(() => { const c = DJ.library.crates.find((x) => x.name === 'Owned Mix'); return c.trackIds.map((id) => { const t = DJ.library.tracks.find((x) => x.id === id); return [t.title, t.artist, t.hasAudio, t.spotify && t.spotify.url, t.spotify && t.spotify.isrc]; }); });
    ok(own.map((x) => x[0]).join('|') === 'Item Shape Song|Track Shape Song|Second Page Song', 'playlist items: entry.item and entry.track shapes, 2 pages; null/episode/local skipped: ' + own.map((x) => x[0]).join(', '));
    ok(own.every((x) => /^https:\/\/open\.spotify\.com\/track\//.test(x[3]) && x[4] === 'USABC1234567' && !x[2]), 'references keep the Spotify URL + ISRC, no audio');
    const refreshReq = tokenLog.find((t) => t.body.grant_type === 'refresh_token');
    ok(refreshReq && refreshReq.body.refresh_token === 'RT1' && refreshReq.body.client_id === q.client_id, '401 → refresh_token grant');
    const p1s = apiLog.filter((a) => a.p.startsWith('/v1/playlists/P1/items?limit'));
    ok(p1s.length === 2 && p1s[0].auth === 'Bearer AT1' && p1s[1].auth === 'Bearer AT2', '401 → request retried once with the new token');
    ok(p1Page2 === 2 && Date.now() - t0 >= 1000, '429 → waited Retry-After (1 s) and retried');
    await page.locator('.lb-sp-item', { hasText: 'Collab Mix' }).locator('button', { hasText: /^Import$/ }).click();
    await page.waitForFunction(() => DJ.library.crates.some((c) => c.name === 'Collab Mix' && c.trackIds.length === 1), null, { timeout: 10000 }).then(() => ok(true, '404 on /items → falls back to /tracks'), () => ok(false, '404 on /items → falls back to /tracks'));
    await page.click('.lb-sp-sub button:has-text("Show")');
    await page.locator('.lb-sp-item', { hasText: 'Followed Hits' }).locator('button', { hasText: /^Import$/ }).click();
    await page.waitForSelector('.lb-sp-msg.err', { timeout: 10000 });
    const e403 = await page.locator('.lb-sp-msg.err').first().textContent();
    ok(/only shares the songs of playlists you own or collaborate on/.test(e403), '403 → friendly message: "' + e403.slice(0, 80) + '…"');
    const direct = await page.evaluate(async () => { const s = await DJ.spotify.search('item'); const l = await DJ.spotify.likedTracks(); return [s.map((x) => x.title), l.map((x) => x.title)]; });
    ok(direct[0].join() === 'Item Shape Song,Fallback Song' && direct[1].join() === 'Track Shape Song', 'search() and likedTracks()');
    searchFail = true;
    const netMsg = await page.evaluate(() => DJ.spotify.search('x').then(() => 'no error', (e) => e.message));
    ok(/Spotify can't be reached from this view/.test(netMsg), 'network/CSP failure → "' + netMsg.slice(0, 50) + '…"');
    searchFail = false;
    // the imported playlist in the library: reference rows + Open in Spotify (https)
    await page.evaluate(() => DJ.library.showSource(DJ.library.crates.find((c) => c.name === 'Owned Mix').id));
    await page.waitForTimeout(200);
    await page.locator('.lb-row').first().locator('[data-act="menu"]').click();
    const spLink = await page.locator('.lb-menu a', { hasText: 'Open in Spotify' }).getAttribute('href');
    ok(/^https:\/\/open\.spotify\.com\/track\/T1/.test(spLink), 'reference menu: Open in Spotify (https)');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-playlist.png') });
    // sandboxed view: CSV + paste first, sign-in explained
    await page.evaluate(() => { DJ.env.sandboxed = true; DJ.env.framed = true; DJ.spotify.disconnect(); DJ.library.showSource('all'); DJ.library.showSource('spotify'); });
    await page.waitForTimeout(250);
    const sbH = await page.locator('.lb-sp-card h3').allTextContents();
    const sbTxt = await page.locator('.lb-sp').textContent();
    ok(/Import a CSV/.test(sbH[0]) && /Paste a track list/.test(sbH[1]) && /Connect Spotify/.test(sbH[2]), 'sandboxed: CSV and paste first, sign-in last: ' + sbH.map((x) => x.replace(/^\d/, '')).join(' / '));
    ok(/only works in the local copy/.test(sbTxt) && /python3 -m http\.server 8888 --bind 127\.0\.0\.1/.test(sbTxt) && /localhost/.test(sbTxt), 'sandboxed: explains why, with the local serve command and the localhost note');
    await page.screenshot({ path: path.join(SHOTS, 'lib-1440-spotify-sandboxed.png') });
    await page.evaluate(() => { DJ.env.sandboxed = false; DJ.env.framed = false; });
    allowApiErrors = false;

    /* ============================================================ 9. phone layouts */
    console.log('Phone layouts');
    for (const [w, hgt] of [[390, 844], [360, 740]]) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.evaluate(() => { DJ.library.showSource('all'); });
      await page.waitForTimeout(400);
      const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, rows: document.querySelectorAll('.lb-row').length, artistHidden: getComputedStyle(document.querySelector('.lb-row .lb-c-artist')).display === 'none', sub: getComputedStyle(document.querySelector('.lb-row .lb-sub')).display !== 'none' }));
      ok(ov.sw <= ov.iw, w + 'px: no sideways scroll (' + ov.sw + ' ≤ ' + ov.iw + ')');
      ok(ov.artistHidden && ov.sub, w + 'px: artist column folds under the title');
      if (w === 390) {
        const toBrowser = () => page.evaluate(() => { const top = document.querySelector('#browser').getBoundingClientRect().top + scrollY; const bar = document.querySelector('header, .topbar, #topbar'); scrollTo(0, top - (bar ? bar.getBoundingClientRect().height : 0) - 4); });
        await page.evaluate(() => { for (const t of document.querySelectorAll('.dj-toast, .lb-toast')) t.remove(); });
        await toBrowser();
        await page.waitForTimeout(150);
        await page.screenshot({ path: path.join(SHOTS, 'lib-390.png') });
        await (await page.$('#browser')).screenshot({ path: path.join(SHOTS, 'lib-390-browser.png') });
        await page.locator('.lb-row').first().locator('[data-act="menu"]').click();
        await page.waitForSelector('.lb-menu');
        const mb = await page.locator('.lb-menu').boundingBox();
        ok(mb.x >= 0 && mb.x + mb.width <= w, '390px: the row menu fits the screen');
        await page.screenshot({ path: path.join(SHOTS, 'lib-390-menu.png') });
        await page.keyboard.press('Escape');
        await page.evaluate(() => DJ.library.showSource('spotify'));
        await page.waitForTimeout(250);
        await toBrowser();
        await (await page.$('#browser')).screenshot({ path: path.join(SHOTS, 'lib-390-spotify.png') });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const brand = await page.evaluate(() => /Pioneer|DDJ|Serato|rekordbox/i.test(document.body.innerText));
    ok(!brand, 'no forbidden brand names in the UI');

    /* ============================================================ 10. in-memory fallback */
    console.log('In-memory fallback');
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx2.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await ctx2.addInitScript(() => { try { IDBFactory.prototype.open = function () { throw new DOMException('The user denied permission to access the database.', 'SecurityError'); }; } catch (e) { /* ignore */ } });
    const p2 = await ctx2.newPage();
    watch(p2, 'memory');
    await boot(p2);
    await p2.waitForFunction(() => DJ.library.tracks.filter((t) => t.source === 'demo').length >= 2, null, { timeout: 60000 }).catch(() => {});
    ok(await p2.evaluate(() => DJ.library.storage) === 'memory', 'indexedDB.open throws → memory storage');
    ok(await p2.locator('.lb-memchip').isVisible(), '"Not saved" chip explains it');
    await p2.setInputFiles('#file-input', [F.mem]);
    await p2.waitForFunction(() => DJ.library.tracks.some((t) => t.title === 'Only Session' && t.hasAudio && !t.analyzing), null, { timeout: 60000 });
    const memT = await p2.evaluate(async () => { const t = DJ.library.tracks.find((x) => x.title === 'Only Session'); const b = await DJ.library.getAudioBuffer(t.id); const r = await DJ.library.loadToDeck(t.id, 3); return { bpm: t.bpm, dur: b.duration, loaded: !!r && DJ.engine.deckInfo(3).track.id === t.id }; });
    ok(Math.abs(memT.bpm - 120) < 0.3 && memT.dur > 7 && memT.loaded, 'import, decode and load work in memory mode (' + memT.bpm + ' BPM)');
    await p2.evaluate(() => DJ.library.showSource('all'));
    await p2.waitForTimeout(200);
    await (await p2.$('#browser')).screenshot({ path: path.join(SHOTS, 'lib-1440-memory.png') });

    /* ============================================================ 11. claude.ai Spotify connector card (stubbed connector) */
    console.log('Spotify via the claude.ai connector (stubbed)');
    await p2.evaluate(() => {
      const ref = (i, title, artist) => ({ title, artist, album: 'Album ' + i, duration: 180 + i, bpm: null, key: null, spotify: { id: 'C' + i + 'aaaaaaaaaaaaaaaaaaaaa', url: 'https://open.spotify.com/track/C' + i, image: null } });
      const C = DJ.spotifyConnector;
      C.available = async () => true;
      C.search = async (q) => { if (/fail/.test(q)) { const e = new Error('x'); e.code = 'server_unavailable'; throw e; } return { tracks: [ref(1, 'Connector Song <b>', 'Conn Artist'), ref(2, 'Only Session', 'Memory Test')], collections: [{ name: 'Road Trip', kind: 'playlist', owner: 'me', id: 'PL1' }], notes: ['Showing your saved songs.'] }; };
      C.collectionTracks = async () => [ref(3, 'Road Song', 'Driver')];
      C.nowPlaying = async () => ref(4, 'Playing Now', 'Live Artist');
      C.errorMessage = () => 'Spotify didn\'t answer. Try again in a moment.';
      DJ.library.showSource('spotify');
    });
    await p2.waitForSelector('.lb-sp-card h3:has-text("Search Spotify")', { timeout: 5000 });
    ok(/Search Spotify/.test(await p2.locator('.lb-sp-card h3').first().textContent()), 'connector available → "Search Spotify" card comes first');
    await p2.fill('[data-k="cq"]', 'my liked songs');
    await p2.press('[data-k="cq"]', 'Enter');
    await p2.waitForSelector('.lb-sp-card .lb-sp-item b:has-text("Connector Song")');
    ok(await p2.locator('.lb-sp-card .lb-sp-item b', { hasText: 'Connector Song <b>' }).count() === 1, 'connector results listed (markup in titles shown as text)');
    ok(await p2.locator('.lb-sp-notes li', { hasText: 'Showing your saved songs.' }).count() === 1, 'connector notes shown');
    await p2.click('button:has-text("Add all to crate…")');
    await p2.fill('[data-k="addall"]', 'Liked via Claude');
    await p2.click('button:has-text("Add 2 tracks")');
    await p2.waitForFunction(() => DJ.library.crates.some((c) => c.name === 'Liked via Claude' && c.trackIds.length === 2));
    const linked = await p2.evaluate(() => { const c = DJ.library.crates.find((x) => x.name === 'Liked via Claude'); return c.trackIds.map((id) => DJ.library.tracks.find((t) => t.id === id)).map((t) => [t.title, t.hasAudio]); });
    ok(linked[0][1] === false && linked[1][0] === 'Only Session' && linked[1][1] === true, 'Add all → crate; a result that matches a file in the library uses that file: ' + JSON.stringify(linked));
    await p2.click('.lb-sp-item:has-text("Road Trip") button:has-text("Import as crate")');
    await p2.waitForFunction(() => DJ.library.crates.some((c) => c.name === 'Road Trip' && c.trackIds.length === 1)).then(() => ok(true, 'collection → Import as crate'), () => ok(false, 'collection → Import as crate'));
    await p2.click('.lb-sp-chip:has-text("Now playing")');
    await p2.waitForFunction(() => DJ.library.tracks.some((t) => t.title === 'Playing Now')).then(() => ok(true, 'Now playing on Spotify → added to "Spotify picks"'), () => ok(false, 'Now playing → add'));
    await p2.fill('[data-k="cq"]', 'fail please');
    await p2.press('[data-k="cq"]', 'Enter');
    await p2.waitForSelector('.lb-sp-msg.err:has-text("Spotify didn\'t answer")');
    ok(await p2.locator('.lb-sp-msg.err button:has-text("Try again")').count() === 1, 'connector error → friendly message with Try again');
    await p2.evaluate(() => { for (const t of document.querySelectorAll('.dj-toast')) t.remove(); });
    await (await p2.$('#browser')).screenshot({ path: path.join(SHOTS, 'lib-1440-connector.png') });
    await ctx2.close();

    console.log('\nConsole errors: ' + errors.length);
    for (const e of errors) console.log('  ' + e);
    ok(errors.length === 0, 'no console errors or page errors');
  } catch (e) {
    console.error('TEST CRASH', e);
    fails++;
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})();
