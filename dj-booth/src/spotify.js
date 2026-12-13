/* DJ Booth — spotify.js (LIBRARY module; SPEC §4.4, §11)
 *
 * Spotify does not allow any DJ app to play or mix its songs. This module brings playlists in as track
 * lists ("reference tracks") that the library matches with audio files the user owns:
 *   · Web API with the user's own Spotify app: Authorization Code + PKCE (S256, state), tokens in
 *     localStorage, refresh on 401, Retry-After on 429, friendly messages for 403 / network / CSP failures.
 *     API notes (Feb 2026): playlist contents at /playlists/{id}/items (fallback /tracks); each entry's track is
 *     entry.item || entry.track; only playlists the user owns or collaborates on return their items.
 *   · importText(): Exportify-style CSV (robust RFC 4180 parser, BOM, quotes, delimiters) or "Artist - Title" lines.
 *   · mountPanel(el): the Spotify panel inside the library (connector search first when the page runs inside
 *     claude.ai with DJ.spotifyConnector; otherwise Connect / CSV / Paste).
 * Classic script; publishes DJ.spotify only.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  const U = DJ.util;
  const h = U.h;

  const AUTH_URL = 'https://accounts.spotify.com/authorize';
  const TOKEN_URL = 'https://accounts.spotify.com/api/token';
  const API = 'https://api.spotify.com/v1';
  const SCOPES = ['playlist-read-private', 'playlist-read-collaborative', 'user-library-read'];
  const K = { tokens: 'spotify.tokens', client: 'spotify.clientId', pkce: 'spotify.pkce', me: 'spotify.me' };
  const SERVE_CMD = 'python3 -m http.server 8888 --bind 127.0.0.1';
  const LOCAL_URL = 'http://127.0.0.1:8888/';
  const PL_FORBIDDEN = 'Spotify only shares the songs of playlists you own or collaborate on. To bring this one in, add its songs to a playlist of your own in Spotify (or export it as a CSV with Exportify), then import that.';

  const toast = (msg, kind, ms) => { try { DJ.toast(msg, { kind: kind || 'info', ms }); } catch (e) { console.log('[spotify]', msg); } };
  const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const clean = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const plural = (n, w, ws) => n + ' ' + (n === 1 ? w : ws || w + 's');
  const unreachable = () => 'Spotify can\'t be reached from this view.' + (DJ.env && (DJ.env.sandboxed || DJ.env.framed)
    ? ' This embedded page blocks connections to other sites — use Import CSV or Paste a track list instead.'
    : ' Check your internet connection (or a content blocker) and try again.');

  class SpotifyError extends Error {
    constructor(code, message, status) { super(message); this.name = 'SpotifyError'; this.code = code; this.status = status || 0; }
  }

  /* ====================================================================== *
   * Auth state
   * ====================================================================== */
  let tokens = null;          // {access, refresh, expiresAt, scope, clientId}
  let me = null;              // {id, name, url}
  let notice = null;          // {kind, text} shown once in the panel (after the redirect)
  let returned = false;       // this page load came back from the Spotify sign-in page

  const connected = () => !!(tokens && tokens.access);
  const redirectUri = () => location.origin + location.pathname;
  function getClientId() { const v = U.store.get(K.client, ''); return typeof v === 'string' ? v : ''; }
  function setClientId(v) {
    v = String(v == null ? '' : v).trim();
    if (v && !/^[A-Za-z0-9]{16,64}$/.test(v)) throw new SpotifyError('bad_client', 'That does not look like a Spotify Client ID (32 letters and numbers).');
    if (v) U.store.set(K.client, v); else U.store.del(K.client);
    emit();
  }
  function emit() { try { DJ.bus.emit('spotify:changed', { connected: connected() }); } catch (e) { /* ignore */ } renderSoon(); }

  /** Can the PKCE sign-in run here? {ok, reason: 'file'|'sandboxed'|'framed'|'localhost'|'insecure', url?} */
  function canConnect() {
    const env = DJ.env || {};
    if (location.protocol === 'file:') return { ok: false, reason: 'file' };
    if (env.sandboxed) return { ok: false, reason: 'sandboxed' };
    if (env.framed) return { ok: false, reason: 'framed' };
    if (location.hostname === 'localhost') return { ok: false, reason: 'localhost', url: location.protocol + '//127.0.0.1' + (location.port ? ':' + location.port : '') + location.pathname };
    if (!window.isSecureContext || !(window.crypto && crypto.subtle && crypto.getRandomValues)) return { ok: false, reason: 'insecure' };
    if (location.protocol !== 'https:' && !env.loopback) return { ok: false, reason: 'insecure' };
    return { ok: true };
  }

  function b64url(bytes) {
    const b = new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomB64(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
  async function challengeOf(verifier) { return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))); }

  /** Start the PKCE sign-in: redirect the page to Spotify (top-level pages only). */
  async function connect() {
    const cc = canConnect();
    if (!cc.ok) throw new SpotifyError(cc.reason, connectBlockedText(cc));
    const clientId = getClientId();
    if (!clientId) throw new SpotifyError('no_client', 'Paste the Client ID of your Spotify app first.');
    const verifier = randomB64(64);                         // 86 characters of [A-Za-z0-9-_]
    const challenge = await challengeOf(verifier);
    const state = randomB64(18);
    U.store.set(K.pkce, { verifier, state, clientId, redirectUri: redirectUri(), at: Date.now(), hash: location.hash || '' });
    const q = new URLSearchParams({
      client_id: clientId, response_type: 'code', redirect_uri: redirectUri(),
      code_challenge_method: 'S256', code_challenge: challenge, state, scope: SCOPES.join(' '),
    });
    location.assign(AUTH_URL + '?' + q.toString());
  }
  function disconnect() {
    tokens = null; me = null;
    U.store.del(K.tokens); U.store.del(K.me);
    P.pl = null; P.plErr = null; P.sRes = null; P.liked = null;
    if (notice && notice.kind === 'ok') notice = null;   // "Spotify is connected" would be stale now
    emit();
  }
  function forget() { tokens = null; U.store.del(K.tokens); emit(); }

  function cleanUrl(pk) {
    try {
      const u = new URL(location.href);
      for (const k of ['code', 'state', 'error', 'error_description']) u.searchParams.delete(k);
      const qs = u.searchParams.toString();
      history.replaceState(history.state, '', u.pathname + (qs ? '?' + qs : '') + (u.hash || (pk && pk.hash) || ''));
    } catch (e) { /* ignore */ }
  }

  async function tokenRequest(params) {
    let res;
    try {
      res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    } catch (e) { throw new SpotifyError('network', unreachable()); }
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok || !j || !j.access_token) {
      const code = (j && j.error) || 'token_error';
      let msg;
      if (code === 'invalid_client') msg = 'Spotify did not accept the Client ID. Check it in your Spotify developer dashboard.';
      else if (code === 'invalid_grant') msg = params.grant_type === 'refresh_token' ? 'Your Spotify sign-in expired. Connect again.' : 'The sign-in code expired or the Redirect URI does not match exactly. Check the Redirect URI in your Spotify app and connect again.';
      else msg = 'Spotify sign-in failed' + (j && j.error_description ? ': ' + clean(j.error_description).slice(0, 140) : ' (' + res.status + ')') + '.';
      throw new SpotifyError(code, msg, res.status);
    }
    return j;
  }
  function saveTokens(j) {
    tokens = {
      access: String(j.access_token), refresh: j.refresh_token || (tokens && tokens.refresh) || null,
      expiresAt: Date.now() + (+j.expires_in || 3600) * 1000, scope: j.scope || '', clientId: (tokens && tokens.clientId) || getClientId(),
    };
    U.store.set(K.tokens, tokens);
  }
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      if (!tokens || !tokens.refresh) { forget(); throw new SpotifyError('expired', 'Your Spotify sign-in expired. Connect again.', 401); }
      try {
        saveTokens(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh, client_id: tokens.clientId || getClientId() }));
      } catch (e) { if (e.code !== 'network') forget(); throw e; }
    })();
    refreshing.then(() => { refreshing = null; }, () => { refreshing = null; });
    return refreshing;
  }

  /** Handles the redirect back from Spotify (?code=&state=), restores tokens. */
  async function init() {
    tokens = U.store.get(K.tokens, null);
    if (!tokens || typeof tokens.access !== 'string') tokens = null;
    me = U.store.get(K.me, null);
    let qs;
    try { qs = new URLSearchParams(location.search); } catch (e) { return; }
    const code = qs.get('code'), state = qs.get('state'), err = qs.get('error');
    if (!(code || err) || !state) return;
    const pk = U.store.get(K.pkce, null);
    if (!pk) return;                                         // not a sign-in this browser started: leave the URL alone
    U.store.del(K.pkce);
    cleanUrl(pk);
    returned = true;
    if (pk.state !== state) { notice = { kind: 'err', text: 'The Spotify sign-in could not be verified (it may have been started in another tab). Connect again.' }; return; }
    if (Date.now() - (pk.at || 0) > 30 * 60e3) { notice = { kind: 'err', text: 'The Spotify sign-in took too long. Connect again.' }; return; }
    if (err) {
      notice = err === 'access_denied' ? { kind: 'warn', text: 'Spotify sign-in was cancelled.' } : { kind: 'err', text: 'Spotify sign-in failed (' + clean(err).slice(0, 60) + ').' };
      return;
    }
    try {
      tokens = null;
      const j = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: pk.redirectUri, client_id: pk.clientId, code_verifier: pk.verifier });
      tokens = { clientId: pk.clientId };
      saveTokens(j);
      me = null; U.store.del(K.me);
      notice = { kind: 'ok', text: 'Spotify is connected. Import a playlist below.' };
      emit();
      getMe().catch(() => { /* shown when listing */ });
    } catch (e) { tokens = null; notice = { kind: 'err', text: e.message }; }
  }

  /* ====================================================================== *
   * Web API
   * ====================================================================== */
  async function api(path, o) {
    o = o || {};
    if (!tokens) throw new SpotifyError('not_connected', 'Connect Spotify first.');
    if (tokens.expiresAt && tokens.expiresAt - 60000 < Date.now() && tokens.refresh && !o.refreshed) { await refresh(); o = Object.assign({}, o, { refreshed: true }); }
    const url = /^https:\/\//.test(path) ? path : API + path;
    if (url.indexOf(API + '/') !== 0) throw new SpotifyError('bad_url', 'Unexpected Spotify address.');
    let res;
    try { res = await fetch(url, { headers: { Authorization: 'Bearer ' + tokens.access, Accept: 'application/json' } }); }
    catch (e) { throw new SpotifyError('network', unreachable()); }
    if (res.status === 401) {
      if (!o.retried401 && tokens && tokens.refresh) { await refresh(); return api(path, Object.assign({}, o, { retried401: true, refreshed: true })); }
      forget();
      throw new SpotifyError('expired', 'Your Spotify sign-in expired. Connect again.', 401);
    }
    if (res.status === 429) {
      const n = o.tries429 || 0;
      if (n >= 4) throw new SpotifyError('rate_limited', 'Spotify is busy (too many requests). Wait a minute and try again.', 429);
      let wait = parseFloat(res.headers.get('Retry-After'));
      if (!isFinite(wait) || wait < 0) wait = 2 * Math.pow(2, n);
      wait = Math.min(wait, 30);
      setStatus('Spotify asked to slow down — waiting ' + Math.ceil(wait) + ' s…');
      await U.sleep(wait * 1000);
      setStatus('');
      return api(path, Object.assign({}, o, { tries429: n + 1 }));
    }
    if (res.status === 204) return null;
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok) {
      const m = j && j.error && (j.error.message || j.error);
      if (res.status === 403) throw new SpotifyError('forbidden', 'Spotify refused this request' + (m ? ' (' + clean(m).slice(0, 100) + ')' : '') + '.', 403);
      if (res.status === 404) throw new SpotifyError('not_found', 'Spotify could not find that.', 404);
      throw new SpotifyError('http', 'Spotify answered with an error (' + res.status + (m ? ': ' + clean(m).slice(0, 100) : '') + ').', res.status);
    }
    return j;
  }
  const nextUrl = (j) => (j && typeof j.next === 'string' && j.next.indexOf(API + '/') === 0 ? j.next : null);

  async function getMe() {
    if (me && me.id && tokens && me.token === tokens.access.slice(-12)) return me;
    let j;
    try { j = await api('/me'); } catch (e) {
      if (e.status === 403) throw new SpotifyError('forbidden', 'Spotify refused access to your account. New Spotify apps start in development mode: add your Spotify account under User Management in the developer dashboard, then connect again.', 403);
      throw e;
    }
    me = { id: String(j && j.id || ''), name: clean(j && (j.display_name || j.id)) || 'Spotify user', url: httpsOnly(j && j.external_urls && j.external_urls.spotify), token: tokens ? tokens.access.slice(-12) : '' };
    U.store.set(K.me, me);
    return me;
  }
  function mapPlaylist(p, user) {
    const total = p.items && isFinite(p.items.total) ? p.items.total : p.tracks && isFinite(p.tracks.total) ? p.tracks.total : null;
    const ownerId = p.owner && p.owner.id ? String(p.owner.id) : '';
    const owned = !!(user && user.id && ownerId === user.id);
    const img = Array.isArray(p.images) ? p.images.filter(Boolean).sort((a, b) => (a.width || 999) - (b.width || 999)).find((i) => !i.width || i.width >= 60) : null;
    return {
      id: String(p.id), name: clean(p.name) || 'Untitled playlist', image: httpsOnly(img && img.url), count: total,
      owner: clean(p.owner && (p.owner.display_name || p.owner.id)), ownerId, collaborative: !!p.collaborative, owned,
      readable: owned || !!p.collaborative || !user, url: httpsOnly(p.external_urls && p.external_urls.spotify),
    };
  }
  /** Playlists of the signed-in user (all pages). `readable` = owned or collaborative (the ones whose songs Spotify shares). */
  async function playlists() {
    let user = null;
    try { user = await getMe(); } catch (e) { if (e.code === 'network' || e.code === 'expired' || e.status === 403) throw e; }
    const out = [];
    let url = '/me/playlists?limit=50';
    for (let page = 0; url && page < 40; page++) {
      const j = await api(url);
      for (const p of (j && j.items) || []) if (p && p.id) out.push(mapPlaylist(p, user));
      url = nextUrl(j);
    }
    return out;
  }
  function refFromTrack(t) {
    if (!t || typeof t !== 'object') return null;
    if (t.type && t.type !== 'track') return null;                 // podcast episodes etc.
    if (t.is_local || !t.id || !t.name) return null;               // local files have no Spotify id
    const imgs = (t.album && Array.isArray(t.album.images) ? t.album.images : []).filter(Boolean);
    const img = imgs.slice().sort((a, b) => (a.width || 999) - (b.width || 999)).find((i) => !i.width || i.width >= 60) || imgs[0];
    return {
      title: clean(t.name), artist: (t.artists || []).map((a) => a && clean(a.name)).filter(Boolean).join(', '),
      album: clean(t.album && t.album.name), duration: t.duration_ms ? t.duration_ms / 1000 : null,
      spotify: {
        id: String(t.id), uri: typeof t.uri === 'string' ? t.uri : 'spotify:track:' + t.id,
        url: httpsOnly(t.external_urls && t.external_urls.spotify) || 'https://open.spotify.com/track/' + encodeURIComponent(t.id),
        isrc: (t.external_ids && t.external_ids.isrc) || null, image: httpsOnly(img && img.url),
      },
    };
  }
  const friendly403 = (e) => (e && e.status === 403 ? new SpotifyError('forbidden', PL_FORBIDDEN, 403) : e);
  /** Songs of a playlist (owned / collaborative). opts.onProgress(countSoFar, total). */
  async function playlistTracks(id, opts) {
    opts = opts || {};
    const enc = encodeURIComponent(String(id));
    let j;
    try { j = await api('/playlists/' + enc + '/items?limit=50'); }
    catch (e) {
      if (e.status !== 404) throw friendly403(e);
      try { j = await api('/playlists/' + enc + '/tracks?limit=50'); } catch (e2) { throw friendly403(e2); }
    }
    const out = [];
    for (let page = 0; j && page < 200; page++) {
      for (const entry of j.items || []) { const r = refFromTrack(entry && (entry.item || entry.track)); if (r) out.push(r); }
      if (opts.onProgress) try { opts.onProgress(out.length, j.total || null); } catch (e) { /* ignore */ }
      const next = nextUrl(j);
      if (!next) break;
      try { j = await api(next); } catch (e) { throw friendly403(e); }
    }
    return out;
  }
  /** The user's Liked Songs (up to 5000). */
  async function likedTracks(opts) {
    opts = opts || {};
    const out = [];
    let url = '/me/tracks?limit=50';
    for (let page = 0; url && page < 100; page++) {
      const j = await api(url);
      for (const entry of (j && j.items) || []) { const r = refFromTrack(entry && (entry.item || entry.track)); if (r) out.push(r); }
      if (opts.onProgress) try { opts.onProgress(out.length, j && j.total); } catch (e) { /* ignore */ }
      url = nextUrl(j);
    }
    return out;
  }
  async function search(q) {
    q = String(q || '').trim();
    if (!q) return [];
    const j = await api('/search?type=track&limit=10&q=' + encodeURIComponent(q.slice(0, 200)));
    return ((j && j.tracks && j.tracks.items) || []).map(refFromTrack).filter(Boolean);
  }

  /* ====================================================================== *
   * Track lists: CSV (Exportify and friends) and "Artist - Title" lines
   * ====================================================================== */
  function detectDelim(text) {
    let line = '', q = false;
    for (let i = 0; i < text.length && i < 20000; i++) {
      const c = text[i];
      if (c === '"') q = !q;
      else if (!q && (c === '\n' || c === '\r')) { if (line.trim()) break; line = ''; continue; }
      if (!q) line += c;
    }
    const n = (ch) => line.split(ch).length - 1;
    const c = n(','), s = n(';'), t = n('\t');
    return t > c && t >= s ? '\t' : s > c ? ';' : ',';
  }
  /** RFC 4180 CSV → rows of fields. Quoted fields may contain delimiters, newlines and doubled quotes; BOM is ignored. */
  function parseCsv(text, delim) {
    text = String(text || '').replace(/^\uFEFF/, '');
    delim = delim || detectDelim(text);
    const rows = [];
    let row = [], field = '', q = false, quoted = false;
    const n = text.length;
    for (let i = 0; i < n; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
        continue;
      }
      if (c === '"' && !quoted && field.trim() === '') { q = true; quoted = true; field = ''; continue; }
      if (c === delim) { row.push(quoted ? field : field.trim()); field = ''; quoted = false; continue; }
      if (c === '\r' || c === '\n') {
        row.push(quoted ? field : field.trim()); field = ''; quoted = false;
        rows.push(row); row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
        continue;
      }
      if (quoted) continue;                                       // junk after a closing quote
      field += c;
    }
    if (field !== '' || quoted || row.length) { row.push(quoted ? field : field.trim()); rows.push(row); }
    return rows.filter((r) => r.some((f) => f !== ''));
  }
  const hnorm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const COLS = {
    title: ['trackname', 'title', 'name', 'track', 'songname', 'song', 'tracktitle', 'songtitle'],
    artist: ['artistnames', 'artistname', 'artist', 'artists', 'trackartist', 'trackartists', 'performer'],
    album: ['albumname', 'album', 'release', 'releasename'],
    uri: ['trackuri', 'uri', 'spotifyuri', 'spotifytrackuri'],
    sid: ['spotifyid', 'spotifytrackid', 'trackid', 'id'],
    url: ['spotifyurl', 'trackurl', 'url', 'link', 'spotifylink', 'spotifytrackurl'],
    durms: ['durationms', 'trackdurationms'],
    dur: ['duration', 'time', 'length', 'tracklength'],
    tempo: ['tempo', 'bpm'],
    key: ['key', 'camelot', 'initialkey', 'musicalkey', 'keycamelot'],
    mode: ['mode'],
    isrc: ['isrc'],
    image: ['albumimageurl', 'image', 'imageurl', 'artworkurl', 'albumart', 'albumimage'],
    genre: ['genres', 'genre', 'artistgenres'],
  };
  function headerMap(row) {
    const names = row.map(hnorm), m = {};
    for (const [f, aliases] of Object.entries(COLS)) { for (const a of aliases) { const i = names.indexOf(a); if (i >= 0) { m[f] = i; break; } } }
    return m;
  }
  function parseKeyAny(s) {
    const L = DJ.library && DJ.library.util && DJ.library.util.parseKey;
    if (L) { const k = L(s); return k ? k.key : null; }
    const c = U.parseCamelot(String(s || '').trim().replace(/^0/, '').toUpperCase());
    return c ? c.num + c.letter : null;
  }
  function durationOf(ms, txt) {
    const a = parseFloat(ms);
    if (isFinite(a) && a > 0) return a / 1000;
    const s = String(txt || '').trim();
    if (!s) return null;
    if (/^\d{1,2}(:\d{2}){1,2}(\.\d+)?$/.test(s)) return s.split(':').reduce((t, x) => t * 60 + parseFloat(x), 0);
    const v = parseFloat(s);
    return isFinite(v) && v > 0 ? (v > 10000 ? v / 1000 : v) : null;
  }
  function refFromCsvRow(r, m) {
    const get = (f) => (m[f] != null && r[m[f]] != null ? String(r[m[f]]).trim() : '');
    const title = clean(get('title'));
    if (!title) return null;
    let artist = clean(get('artist'));
    if (artist && !/,\s/.test(artist) && artist.includes(',')) artist = artist.split(/\s*,\s*/).filter(Boolean).join(', ');   // "A,B" → "A, B"
    let id = null;
    const uri = get('uri'), sid = get('sid'), url = get('url');
    let mm = /^spotify:track:([A-Za-z0-9]{8,40})$/.exec(uri);
    if (mm) id = mm[1];
    if (!id && /^[A-Za-z0-9]{22}$/.test(sid)) id = sid;
    if (!id && (mm = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{8,40})/.exec(url))) id = mm[1];
    const tempo = parseFloat(get('tempo'));
    const bpm = isFinite(tempo) && tempo >= 40 && tempo <= 300 ? Math.round(tempo * 100) / 100 : null;
    let key = null;
    const kraw = get('key'), mraw = get('mode').toLowerCase();
    if (/^-?\d{1,2}$/.test(kraw)) {
      const pc = +kraw;
      const minor = mraw === '0' || mraw === 'minor' ? true : mraw === '1' || mraw === 'major' ? false : null;
      if (pc >= 0 && pc <= 11 && minor != null) key = U.camelot(pc, minor);
    } else if (kraw) key = parseKeyAny(mraw && !/[mM]$/.test(kraw) && /^(minor|0)$/.test(mraw) ? kraw + 'm' : kraw);
    const isrc = get('isrc');
    return {
      title, artist, album: clean(get('album')), duration: durationOf(get('durms'), get('dur')), bpm, key,
      genre: clean(get('genre')).split(/\s*,\s*/)[0] || '',
      spotify: id || /^[A-Za-z0-9]{12}$/.test(isrc) ? { id, uri: id ? 'spotify:track:' + id : null, url: id ? 'https://open.spotify.com/track/' + id : httpsOnly(url), isrc: /^[A-Za-z0-9]{12}$/.test(isrc) ? isrc.toUpperCase() : null, image: httpsOnly(get('image')) } : null,
    };
  }
  /** One "Artist - Title" per line; tolerant of numbering, bullets, timestamps and durations. */
  function refsFromLines(text) {
    const out = [];
    for (let line of String(text || '').split(/\r\n|\r|\n/)) {
      if (out.length >= 10000) break;
      line = line.replace(/\u00a0/g, ' ').trim();
      if (!line || /^(#|\/\/)/.test(line) || /^(tracklist|track list|playlist|setlist)\s*:?\s*$/i.test(line)) continue;
      line = line
        .replace(/^[-*•·▪►>]+\s*/, '')
        .replace(/^\[?\(?\d{1,2}:\d{2}(?::\d{2})?\)?\]?\s*[-–—|.]?\s*/, '')          // [12:30] / 01:02:03 timestamps
        .replace(/^(?:\d{1,3}|#\d{1,3})\s*[.)\]:-]\s*/, '')                       // 01. / 3) / #4 -
        .replace(/^\d{1,3}\s+(?=\S+\s+[-–—]\s+)/, '')                             // "01 Artist - Title"
        .replace(/\s*[[(]?\b\d{1,2}:\d{2}\b[\])]?\s*$/, '')                        // trailing (3:45)
        .replace(/https?:\/\/\S+/g, '')
        .trim();
      if (!line) continue;
      let artist = '', title = line, m;
      if ((m = /\s+[-–—]\s+/.exec(line))) { artist = line.slice(0, m.index).trim(); title = line.slice(m.index + m[0].length).trim(); }
      else if ((m = /^(.+?)\s+by\s+(.+)$/i.exec(line))) { title = m[1].trim(); artist = m[2].trim(); }
      else if ((m = /^(.+?)\s*\t\s*(.+)$/.exec(line))) { artist = m[1].trim(); title = m[2].trim(); }
      title = clean(title.replace(/^["“]|["”]$/g, '')); artist = clean(artist);
      if (title) out.push({ title, artist, album: '', duration: null, spotify: null });
    }
    return out;
  }
  /** CSV with a recognisable header (or a headerless .csv) → refs; anything else → lines. */
  function refsFromText(text, fileName) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const firstLine = (text.split(/\r\n|\r|\n/).find((l) => l.trim()) || '');
    const csvName = /\.(csv|tsv)$/i.test(fileName || '');
    if (/[,;\t]/.test(firstLine) || csvName) {
      const rows = parseCsv(text);
      if (rows.length) {
        const m = headerMap(rows[0]);
        if (m.title != null) return rows.slice(1).map((r) => refFromCsvRow(r, m)).filter(Boolean);
        if (csvName && rows.every((r) => r.length >= 2)) return rows.map((r) => refFromCsvRow(r, { artist: 0, title: 1 })).filter(Boolean);
      }
    }
    return refsFromLines(text);
  }
  /** Import a track list (File or string) as an imported-playlist crate. Resolves Ref[] (each with .trackId). */
  async function importText(src, name) {
    let text = '', fileName = '';
    if (typeof src === 'string') text = src;
    else if (src && typeof src.text === 'function') {
      fileName = String(src.name || '');
      if (src.size > 25e6) throw new SpotifyError('too_big', 'That file is too big to be a track list.');
      text = await src.text();
    } else throw new SpotifyError('empty', 'Nothing to import.');
    const refs = refsFromText(text, fileName);
    if (!refs.length) {
      toast('No tracks found' + (fileName ? ' in ' + fileName : '') + '. Use a CSV with Track Name and Artist columns, or one "Artist - Title" per line.', 'warn', 6000);
      return [];
    }
    const d = new Date();
    const crateName = clean(name) || clean(fileName.replace(/\.(csv|tsv|txt)$/i, '').replace(/[_]+/g, ' ')) ||
      'Pasted list ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toTimeString().slice(0, 5);
    const L = DJ.library;
    if (L && typeof L.addReferences === 'function') {
      const tracks = await L.addReferences(refs, crateName);
      refs.forEach((r, i) => { if (tracks[i]) r.trackId = tracks[i].id; });
      const have = new Set(tracks.filter((t) => t && t.hasAudio).map((t) => t.id)).size;
      toast('Imported ' + plural(refs.length, 'track') + ' into “' + crateName + '”' + (have ? ' · ' + have + ' already have audio' : '') + '.', 'ok', 5000);
      if (L.source !== 'spotify' && L.lastImportedCrate && typeof L.showSource === 'function') L.showSource(L.lastImportedCrate);
    }
    return refs;
  }

  /* ====================================================================== *
   * The Spotify panel (inside the library's "Spotify playlists" source)
   * ====================================================================== */
  const P = {
    el: null,
    connector: null, connChecking: false,
    q: '', cBusy: false, cErr: null, cNotes: [], cRes: null, addAll: null,
    pl: null, plBusy: false, plErr: null, showFollowed: false, importing: {},
    sq: '', sBusy: false, sErr: null, sRes: null,
    liked: null, clientDraft: null, pasteText: '', pasteName: '', status: '', msg: null,
  };
  let renderQueued = false;
  function renderSoon() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); }
  function setStatus(s) { P.status = s; renderSoon(); }
  const svgIc = (paths) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'lb-ic'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = paths; return s; };
  const IC_LIST = '<path d="M4 6h10M4 10.5h10M4 15h6"/><circle cx="16.5" cy="17.5" r="2.5"/><path d="M19 17.5V6.5l2.5-1"/>';
  const IC_HEART = '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>';
  const btn = (label, onclick, cls, extra) => h('button', Object.assign({ class: 'dj-btn ' + (cls || ''), type: 'button', onclick }, extra || {}), label);
  const msgBox = (kind, text, extra) => h('div', { class: 'lb-sp-msg ' + (kind || ''), role: kind === 'err' ? 'alert' : 'status' }, h('span', { text }), extra || null);
  const lib = () => DJ.library || null;
  const crateFor = (name) => { const L = lib(); return L ? L.crates.find((c) => c.kind === 'spotify' && c.name.toLowerCase() === String(name).toLowerCase()) : null; };
  const openCrate = (c) => { const L = lib(); if (c && L && L.showSource) L.showSource(c.id); };
  async function copyText(s) {
    try { await navigator.clipboard.writeText(s); toast('Copied.', 'ok'); }
    catch (e) { toast('Copying is blocked here — select the text and copy it.', 'warn'); }
  }
  const codeBox = (text) => h('div', { class: 'lb-sp-code' }, h('code', { text }), btn('Copy', () => copyText(text), 'dj-btn-small'));

  function mountPanel(el) {
    if (!el) return;
    if (P.el !== el) {
      P.el = el;
      // typing in the panel never triggers keyboard shortcuts
      el.addEventListener('keydown', (e) => { if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) e.stopPropagation(); });
    }
    if (P.connector === null && !P.connChecking) {
      const C = DJ.spotifyConnector;
      if (C && typeof C.available === 'function') {
        P.connChecking = true;
        Promise.resolve().then(() => C.available()).then((v) => { P.connector = !!v; }, () => { P.connector = false; }).then(() => { P.connChecking = false; render(); });
      } else P.connector = false;
    }
    if (connected() && !P.pl && !P.plBusy && !P.plErr) loadPlaylists();
    render();
  }

  function render() {
    const el = P.el;
    if (!el || !el.isConnected || el.hidden) return;
    // keep focus + caret in the field being typed in
    const a = document.activeElement;
    const fk = a && el.contains(a) && a.getAttribute ? a.getAttribute('data-k') : null;
    const sel = fk && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
    const scroll = el.scrollTop;
    const cc = canConnect();
    const root = h('div', { class: 'lb-sp' });
    root.append(h('div', { class: 'lb-sp-intro' }, h('p', null,
      h('strong', { text: 'Spotify does not allow any DJ app to play or mix its songs, so this brings in your playlists as track lists you can match with music files you own.' }),
      ' Tracks without a file stay dimmed in your library, with links to find them; files you add later link up automatically when the title and artist match.')));
    if (notice) root.append(msgBox(notice.kind, notice.text, h('button', { class: 'dj-icon-btn', type: 'button', 'aria-label': 'Dismiss', text: '×', onclick: () => { notice = null; render(); } })));
    if (P.status) root.append(msgBox('warn', P.status));
    const grid = h('div', { class: 'lb-sp-grid' });
    const blocked = !cc.ok && (cc.reason === 'sandboxed' || cc.reason === 'file' || cc.reason === 'framed');
    let num = 1;
    if (P.connector) grid.append(connectorCard());
    else if (P.connChecking) grid.append(h('section', { class: 'lb-sp-card wide muted' }, h('p', null, h('span', { class: 'lb-sp-spin' }), 'Checking for a Spotify connection…')));
    if (connected()) {
      grid.append(connectedCard());
      grid.append(csvCard(null), pasteCard(null));
    } else if (blocked || P.connector) {
      grid.append(csvCard(num++), pasteCard(num++), connectCard(cc, num++));
    } else {
      grid.append(connectCard(cc, num++), csvCard(num++), pasteCard(num++));
    }
    root.append(grid);
    el.replaceChildren(root);
    el.scrollTop = scroll;
    if (fk) {
      const f = el.querySelector('[data-k="' + fk + '"]');
      if (f) { f.focus({ preventScroll: true }); if (sel && typeof f.setSelectionRange === 'function') try { f.setSelectionRange(sel[0], sel[1]); } catch (e) { /* ignore */ } }
    }
  }

  /* ---------- 0: Spotify via the claude.ai connector ---------- */
  function connectorCard() {
    const C = DJ.spotifyConnector;
    const card = h('section', { class: 'lb-sp-card wide' });
    card.append(h('h3', null, svgIc('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'), 'Search Spotify'),
      h('p', { text: 'Uses the Spotify connection of your Claude account (read-only). Ask in plain words; results come back as track lists you add to your library.' }));
    const inp = h('input', { class: 'dj-input', type: 'search', placeholder: 'For example: my liked songs, 128 bpm big room', value: P.q, 'data-k': 'cq', 'aria-label': 'Search Spotify', enterkeyhint: 'search' });
    inp.addEventListener('input', () => { P.q = inp.value; });
    card.append(h('form', { class: 'lb-sp-row', onsubmit: (e) => { e.preventDefault(); P.q = inp.value; connectorSearch(); } }, inp,
      h('button', { class: 'dj-btn dj-btn-primary', type: 'submit', disabled: P.cBusy || null }, P.cBusy ? 'Searching…' : 'Search')));
    const chips = h('div', { class: 'lb-sp-chips' });
    for (const c of ['my liked songs', 'my playlists', '128 bpm big room', 'tracks like …']) {
      chips.append(h('button', { class: 'lb-sp-chip', type: 'button', text: c, onclick: () => {
        if (c === 'tracks like …') { P.q = 'tracks like '; render(); const f = P.el.querySelector('[data-k="cq"]'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } return; }
        P.q = c; connectorSearch();
      } }));
    }
    chips.append(h('button', { class: 'lb-sp-chip', type: 'button', text: 'Now playing on Spotify → add', onclick: async () => {
      try {
        const r = await C.nowPlaying();
        if (!r) { toast('Nothing is playing on Spotify right now.'); return; }
        await addRefs([r], 'Spotify picks', true);
      } catch (e) { P.cErr = e; render(); }
    } }));
    card.append(chips);
    if (P.cErr) {
      const code = P.cErr && P.cErr.code;
      const retry = code === 'approval_required' || code === 'server_unavailable' ? btn('Try again', () => connectorSearch(), 'dj-btn-small') : null;
      card.append(msgBox('err', C && C.errorMessage ? C.errorMessage(P.cErr) : 'Spotify search failed.', retry));
    }
    if (P.cNotes && P.cNotes.length) card.append(h('ul', { class: 'lb-sp-notes' }, ...P.cNotes.slice(0, 4).map((n) => h('li', { text: n }))));
    const R = P.cRes;
    if (R) {
      if (R.tracks.length) {
        const head = h('div', { class: 'lb-sp-sub' }, h('span', { text: (R.title ? 'Tracks in “' + R.title + '”' : 'Tracks') + ' · ' + R.tracks.length }),
          btn('Add all to crate…', () => { P.addAll = { name: R.title || R.q }; render(); }, 'dj-btn-small'));
        card.append(head);
        if (R.partial) card.append(h('p', { class: 'dj-note', text: 'This list may be partial: the connector returns at most 20 songs per request.' }));
        if (P.addAll) {
          const ni = h('input', { class: 'dj-input', type: 'text', value: P.addAll.name, 'data-k': 'addall', 'aria-label': 'Crate name', maxlength: '80' });
          ni.addEventListener('input', () => { P.addAll.name = ni.value; });
          card.append(h('form', { class: 'lb-sp-row', onsubmit: async (e) => { e.preventDefault(); const n = clean(ni.value) || 'Spotify picks'; P.addAll = null; await addRefs(R.tracks, n, false); } },
            ni, h('button', { class: 'dj-btn dj-btn-primary', type: 'submit', text: 'Add ' + plural(R.tracks.length, 'track') }), btn('Cancel', () => { P.addAll = null; render(); })));
        }
        card.append(trackList(R.tracks));
      } else if (!R.collections.length) card.append(msgBox('', 'No tracks found for “' + R.q + '”.'));
      if (R.collections.length) {
        card.append(h('div', { class: 'lb-sp-sub' }, h('span', { text: 'Playlists and albums' })));
        const list = h('div', { class: 'lb-sp-list' });
        for (const c of R.collections.slice(0, 20)) {
          list.append(h('div', { class: 'lb-sp-item' }, h('span', { class: 'lb-sp-img' }, svgIc(IC_LIST)),
            h('span', { class: 'lb-sp-meta' }, h('b', { text: c.name }), h('span', { text: (c.kind === 'album' ? 'Album' : 'Playlist') + (c.owner ? ' · ' + c.owner : '') })),
            btn('Show tracks', async () => {
              P.cBusy = true; P.cErr = null; render();
              try { const t = await C.collectionTracks(c); P.cRes = { q: R.q, title: c.name, tracks: t, collections: [], partial: true }; }
              catch (e) { P.cErr = e; } finally { P.cBusy = false; render(); }
            }, 'dj-btn-small'),
            btn('Import as crate', async () => {
              try { const t = await C.collectionTracks(c); if (!t.length) { toast('No songs came back for “' + c.name + '”.', 'warn'); return; } await addRefs(t, c.name, false, true); }
              catch (e) { P.cErr = e; render(); }
            }, 'dj-btn-small')));
        }
        card.append(list);
      }
    }
    return card;
  }
  async function connectorSearch() {
    const q = String(P.q || '').trim();
    if (!q || !DJ.spotifyConnector) return;
    P.cBusy = true; P.cErr = null; P.addAll = null; render();
    try {
      const r = await DJ.spotifyConnector.search(q, { limit: 20 });
      P.cRes = { q, title: null, tracks: r.tracks || [], collections: r.collections || [], partial: false };
      P.cNotes = r.notes || [];
    } catch (e) { P.cErr = e; }
    finally { P.cBusy = false; render(); }
  }
  async function addRefs(refs, crateName, append, partialNote) {
    const L = lib();
    if (!L || typeof L.addReferences !== 'function') { toast('The library is not available.', 'error'); return null; }
    const tracks = await L.addReferences(refs, crateName, { append });
    const have = new Set(tracks.filter((t) => t && t.hasAudio).map((t) => t.id)).size;
    const c = crateFor(crateName);
    toast((refs.length === 1 ? 'Added “' + refs[0].title + '”' : 'Added ' + plural(refs.length, 'track')) + ' to “' + crateName + '”' +
      (have ? ' · ' + have + ' already ' + (have === 1 ? 'has' : 'have') + ' audio' : '') + (partialNote ? ' (the list may be partial)' : '') + '.', 'ok', 5000);
    render();
    return c;
  }
  /** Track rows for search results: title, artist, BPM, time, Open in Spotify, Add. */
  function trackList(refs) {
    const list = h('div', { class: 'lb-sp-list' });
    for (const r of refs.slice(0, 50)) {
      const img = h('span', { class: 'lb-sp-img' });
      if (r.spotify && httpsOnly(r.spotify.image)) img.style.backgroundImage = 'url("' + r.spotify.image.replace(/["\\]/g, '') + '")'; else img.append(svgIc('<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'));
      const url = r.spotify && httpsOnly(r.spotify.url);
      list.append(h('div', { class: 'lb-sp-item' }, img,
        h('span', { class: 'lb-sp-meta' }, h('b', { text: r.title }), h('span', { text: [r.artist, r.album].filter(Boolean).join(' · ') })),
        h('span', { class: 'lb-sp-bpm', text: r.bpm ? U.fmtBpm(r.bpm) + ' BPM' : '' }),
        h('span', { class: 'lb-sp-bpm', text: r.duration ? U.fmtTime(r.duration, false) : '' }),
        url ? h('a', { class: 'lb-sp-open', href: url, target: '_blank', rel: 'noopener noreferrer', text: 'Open in Spotify' }) : null,
        btn('Add', () => addRefs([r], 'Spotify picks', true), 'dj-btn-small')));
    }
    return list;
  }

  /* ---------- 1: own Spotify app (PKCE) ---------- */
  function connectBlockedText(cc) {
    switch (cc.reason) {
      case 'file': return 'Spotify sign-in can\'t run from a page opened as a file. In the dj-booth folder run the command below, then open ' + LOCAL_URL + ' (Spotify rejects "localhost" redirect URIs, so use 127.0.0.1).';
      case 'sandboxed': return 'Spotify sign-in only works in the local copy of the DJ booth: this embedded view blocks sign-in pages and connections to Spotify. Use Import CSV or Paste a track list here — or save the dj-booth folder, run the command below in it and open ' + LOCAL_URL + ' (Spotify rejects "localhost" redirect URIs, so use 127.0.0.1).';
      case 'framed': return 'Open the DJ booth in its own browser tab to connect Spotify: the sign-in page can\'t open inside a frame.';
      case 'localhost': return 'Spotify rejects "localhost" redirect URIs. Open this page at 127.0.0.1 instead (same port):';
      default: return 'Spotify only allows sign-in from https pages or from http://127.0.0.1. Serve the folder with the command below and open ' + LOCAL_URL + '.';
    }
  }
  function connectCard(cc, num) {
    const card = h('section', { class: 'lb-sp-card' + (cc.ok ? '' : ' muted') });
    const title = P.connector ? 'Connect with your own Spotify app' : 'Connect Spotify';
    card.append(h('h3', null, num ? h('span', { class: 'lb-sp-num', text: String(num) }) : null, title));
    if (!cc.ok) {
      card.append(h('p', { text: connectBlockedText(cc) }));
      if (cc.reason === 'localhost') card.append(codeBox(cc.url));
      else if (cc.reason !== 'framed') card.append(codeBox(SERVE_CMD));
      return card;
    }
    card.append(h('p', { text: 'Bring in your playlists and liked songs with a free Spotify developer app of your own (read-only). One-time setup:' }));
    const ol = h('ol');
    ol.append(h('li', null, 'Open the ', h('a', { href: 'https://developer.spotify.com/dashboard', target: '_blank', rel: 'noopener noreferrer', text: 'Spotify developer dashboard' }), ' and create an app (any name; tick "Web API").'));
    ol.append(h('li', null, 'Under Redirect URIs, add this address exactly:', codeBox(redirectUri())));
    ol.append(h('li', { text: 'Copy the app\'s Client ID and paste it here, then press Connect.' }));
    card.append(ol);
    if (P.clientDraft == null) P.clientDraft = getClientId();
    const inp = h('input', { class: 'dj-input', type: 'text', placeholder: 'Client ID', value: P.clientDraft, 'data-k': 'cid', 'aria-label': 'Spotify Client ID', autocomplete: 'off', spellcheck: 'false', maxlength: '64' });
    inp.addEventListener('input', () => { P.clientDraft = inp.value; });
    card.append(h('form', { class: 'lb-sp-row', onsubmit: async (e) => {
      e.preventDefault();
      P.msg = null;
      try { setClientId(inp.value); await connect(); }
      catch (err) { P.msg = { kind: 'err', text: err.message }; render(); }
    } }, inp, h('button', { class: 'dj-btn dj-btn-primary', type: 'submit', text: 'Connect Spotify' })));
    if (P.msg) card.append(msgBox(P.msg.kind, P.msg.text));
    card.append(h('p', { class: 'dj-note', text: 'New Spotify apps start in development mode: only accounts added under User Management can sign in (your own account works). The Client ID and sign-in stay in this browser.' }));
    return card;
  }
  function connectedCard() {
    const card = h('section', { class: 'lb-sp-card wide' });
    card.append(h('h3', null, 'Your Spotify'));
    card.append(h('div', { class: 'lb-sp-acct' }, h('span', { class: 'lb-sp-dot' }),
      h('span', null, 'Connected', me && me.name ? h('span', null, ' as ', h('b', { text: me.name })) : ''),
      btn('Refresh', () => loadPlaylists(true), 'dj-btn-small'), btn('Disconnect', () => { disconnect(); toast('Spotify disconnected.'); }, 'dj-btn-small')));
    // liked songs
    const lk = P.liked;
    card.append(h('div', { class: 'lb-sp-item', style: { border: '1px solid var(--line)', borderRadius: '10px' } },
      h('span', { class: 'lb-sp-img' }, svgIc(IC_HEART)),
      h('span', { class: 'lb-sp-meta' }, h('b', { text: 'Liked Songs' }), h('span', { text: lk && lk.busy ? 'Importing… ' + (lk.n || 0) + (lk.total ? ' of ' + lk.total : '') : lk && lk.err ? lk.err : lk && lk.done != null ? 'Imported ' + plural(lk.done, 'track') : 'Every song you liked on Spotify' })),
      lk && lk.busy ? h('span', { class: 'lb-sp-spin' }) : null,
      crateFor('Liked Songs') ? btn('Open', () => openCrate(crateFor('Liked Songs')), 'dj-btn-small') : null,
      btn(crateFor('Liked Songs') ? 'Re-import' : 'Import', importLiked, 'dj-btn-small', { disabled: lk && lk.busy ? true : null })));
    // playlists
    const sub = h('div', { class: 'lb-sp-sub' }, h('span', { text: 'Your playlists' }));
    card.append(sub);
    if (P.plBusy) card.append(h('p', { class: 'lb-sp-status' }, h('span', { class: 'lb-sp-spin' }), 'Loading your playlists…'));
    if (P.plErr) card.append(msgBox('err', P.plErr, btn('Try again', () => loadPlaylists(true), 'dj-btn-small')));
    if (P.pl) {
      const mine = P.pl.filter((p) => p.readable), followed = P.pl.filter((p) => !p.readable);
      sub.firstChild.textContent = 'Playlists you own or collaborate on · ' + mine.length;
      if (!mine.length) card.append(msgBox('', 'You have no playlists of your own yet. Spotify only shares the songs of playlists you own or collaborate on.'));
      else { const list = h('div', { class: 'lb-sp-list' }); for (const p of mine) list.append(playlistRow(p)); card.append(list); }
      if (followed.length) {
        card.append(h('div', { class: 'lb-sp-sub' }, h('span', { text: 'Playlists you follow · ' + followed.length }),
          btn(P.showFollowed ? 'Hide' : 'Show', () => { P.showFollowed = !P.showFollowed; render(); }, 'dj-btn-small')));
        card.append(h('p', { class: 'dj-note', text: 'Spotify does not share the songs of playlists made by others. Add their songs to a playlist of your own in Spotify, or export them with Exportify, to import them.' }));
        if (P.showFollowed) { const list = h('div', { class: 'lb-sp-list' }); for (const p of followed) list.append(playlistRow(p)); card.append(list); }
      }
    }
    // search (Web API)
    card.append(h('div', { class: 'lb-sp-sub' }, h('span', { text: 'Search Spotify' })));
    const si = h('input', { class: 'dj-input', type: 'search', placeholder: 'Song or artist', value: P.sq, 'data-k': 'sq', 'aria-label': 'Search Spotify', enterkeyhint: 'search' });
    si.addEventListener('input', () => { P.sq = si.value; });
    card.append(h('form', { class: 'lb-sp-row', onsubmit: async (e) => {
      e.preventDefault();
      P.sq = si.value; if (!P.sq.trim()) return;
      P.sBusy = true; P.sErr = null; render();
      try { P.sRes = await search(P.sq); } catch (err) { P.sErr = err.message; } finally { P.sBusy = false; render(); }
    } }, si, h('button', { class: 'dj-btn', type: 'submit', text: P.sBusy ? 'Searching…' : 'Search' })));
    if (P.sErr) card.append(msgBox('err', P.sErr));
    if (P.sRes) card.append(P.sRes.length ? trackList(P.sRes) : msgBox('', 'No songs found.'));
    return card;
  }
  function playlistRow(p) {
    const st = P.importing[p.id];
    const img = h('span', { class: 'lb-sp-img' });
    if (p.image) img.style.backgroundImage = 'url("' + p.image.replace(/["\\]/g, '') + '")'; else img.append(svgIc(IC_LIST));
    const existing = crateFor(p.name);
    let status = [p.count != null ? plural(p.count, 'song') : '', p.owned ? 'yours' : p.collaborative ? 'collaborative' : p.owner ? 'by ' + p.owner : ''].filter(Boolean).join(' · ');
    if (st && st.busy) status = 'Importing… ' + (st.n || 0) + (st.total ? ' of ' + st.total : '');
    else if (st && st.done != null) status = 'Imported ' + plural(st.done, 'track') + (st.have ? ' · ' + st.have + ' with audio' : '');
    const row = h('div', { class: 'lb-sp-item' }, img,
      h('span', { class: 'lb-sp-meta' }, h('b', { text: p.name }), h('span', { text: status })),
      st && st.busy ? h('span', { class: 'lb-sp-spin' }) : null,
      existing ? btn('Open', () => openCrate(existing), 'dj-btn-small') : null,
      btn(existing ? 'Re-import' : 'Import', () => importPlaylist(p), 'dj-btn-small' + (existing ? '' : ' dj-btn-primary'), { disabled: st && st.busy ? true : null }));
    if (st && st.err) return h('div', null, row, msgBox('err', st.err));
    return row;
  }
  async function loadPlaylists(force) {
    if (P.plBusy) return;
    if (force) { P.pl = null; me = null; }
    P.plBusy = true; P.plErr = null; renderSoon();
    try { P.pl = await playlists(); } catch (e) { P.plErr = e.message || 'Could not load your playlists.'; if (e.code === 'expired') P.plErr = e.message; }
    finally { P.plBusy = false; render(); }
  }
  async function importPlaylist(p) {
    P.importing[p.id] = { busy: true, n: 0, total: p.count };
    render();
    try {
      const refs = await playlistTracks(p.id, { onProgress: (n, total) => { P.importing[p.id] = { busy: true, n, total: total || p.count }; renderSoon(); } });
      if (!refs.length) { P.importing[p.id] = { done: 0 }; toast('“' + p.name + '” has no Spotify songs to import.', 'warn'); }
      else {
        const L = lib();
        const tracks = L ? await L.addReferences(refs, p.name) : [];
        const have = new Set(tracks.filter((t) => t && t.hasAudio).map((t) => t.id)).size;
        P.importing[p.id] = { done: refs.length, have };
        toast('Imported “' + p.name + '”: ' + plural(refs.length, 'track') + (have ? ', ' + have + ' already with audio' : '') + '. It is in the sidebar under Spotify.', 'ok', 5000);
      }
    } catch (e) { P.importing[p.id] = { err: e.message || 'Import failed.' }; }
    render();
  }
  async function importLiked() {
    P.liked = { busy: true, n: 0 }; render();
    try {
      const refs = await likedTracks({ onProgress: (n, total) => { P.liked = { busy: true, n, total }; renderSoon(); } });
      const L = lib();
      if (L && refs.length) await L.addReferences(refs, 'Liked Songs');
      P.liked = { done: refs.length };
      toast('Imported ' + plural(refs.length, 'liked song') + '.', 'ok');
    } catch (e) { P.liked = { err: e.message }; }
    render();
  }

  /* ---------- 2: CSV, 3: paste ---------- */
  let csvInput = null;
  function csvCard(num) {
    const card = h('section', { class: 'lb-sp-card' });
    card.append(h('h3', null, num ? h('span', { class: 'lb-sp-num', text: String(num) }) : null, 'Import a CSV'));
    card.append(h('p', null, 'Export a playlist with ', h('a', { href: 'https://exportify.app/', target: '_blank', rel: 'noopener noreferrer', text: 'Exportify' }),
      ' (or any tool that writes Track Name and Artist Name(s) columns) and import the .csv here. Tempo and Key columns become BPM and Camelot keys.'));
    card.append(h('div', { class: 'lb-sp-row' }, btn('Choose CSV file…', () => {
      if (!csvInput) { csvInput = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain', hidden: true, 'aria-hidden': 'true' }); document.body.append(csvInput); }
      csvInput.value = '';
      csvInput.onchange = async () => {
        const f = csvInput.files && csvInput.files[0];
        if (!f) return;
        try { const refs = await importText(f); if (refs.length) { const c = crateFor(clean(f.name.replace(/\.(csv|tsv|txt)$/i, '').replace(/_+/g, ' '))); P.msg = null; render(); if (c) openCrate(c); } }
        catch (e) { toast('Could not import ' + f.name + ': ' + e.message, 'error'); }
      };
      csvInput.click();
    }, num === 1 ? 'dj-btn-primary' : ''), h('span', { class: 'dj-note', text: 'You can also drop the file anywhere on this page.' })));
    return card;
  }
  function pasteCard(num) {
    const card = h('section', { class: 'lb-sp-card' });
    card.append(h('h3', null, num ? h('span', { class: 'lb-sp-num', text: String(num) }) : null, 'Paste a track list'));
    card.append(h('p', { text: 'One track per line, as Artist - Title. Numbering and times such as "01." or "[12:30]" are ignored.' }));
    const ta = h('textarea', { class: 'dj-textarea', 'data-k': 'paste', 'aria-label': 'Track list', placeholder: 'Martin Garrix - Animals\nAvicii - Levels\nSwedish House Mafia - Greyhound', spellcheck: 'false' });
    ta.value = P.pasteText;
    ta.addEventListener('input', () => { P.pasteText = ta.value; });
    const ni = h('input', { class: 'dj-input', type: 'text', 'data-k': 'pname', placeholder: 'Crate name (optional)', value: P.pasteName, 'aria-label': 'Crate name', maxlength: '80' });
    ni.addEventListener('input', () => { P.pasteName = ni.value; });
    card.append(ta, h('div', { class: 'lb-sp-row' }, ni, btn('Import list', async () => {
      if (!P.pasteText.trim()) { toast('Paste some tracks first: one "Artist - Title" per line.', 'warn'); return; }
      try {
        const refs = await importText(P.pasteText, P.pasteName);
        if (refs.length) { P.pasteText = ''; P.pasteName = ''; render(); }
      } catch (e) { toast('Could not import the list: ' + e.message, 'error'); }
    }, 'dj-btn-primary')));
    return card;
  }

  /* ====================================================================== *
   * Public API
   * ====================================================================== */
  DJ.spotify = {
    init, connected, redirectUri, connect, disconnect,
    get clientId() { return getClientId(); },
    set clientId(v) { setClientId(v); },
    playlists, playlistTracks, likedTracks, search, importText,
    // extras
    SCOPES, SpotifyError, canConnect, mountPanel,
    get me() { return me; },
    get returnedFromAuth() { return returned; },
    get notice() { return notice; },
    parseCsv, refsFromText,
    _api: api,
  };
})();
