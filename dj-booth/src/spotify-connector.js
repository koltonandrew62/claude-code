/* DJ Booth — spotify-connector.js
 * Spotify through the viewer's claude.ai Spotify connector (artifact `mcp` capability).
 * Works only when the page runs inside claude.ai with the connector granted; elsewhere
 * available() resolves false and the PKCE flow in spotify.js is used instead.
 * Read-only: tools `search` and `get_currently_playing`. Never plays or mixes Spotify audio
 * (Spotify's developer policy forbids mixing its content) — results become reference tracks
 * the user links to audio files they own.
 *
 * Observed result shape of `search` (Dec 2026):
 *   { entities: [ { uri:'spotify:track:…', entity_type:'MUSIC', name, creators:[{name, uri}], url:'https://open.spotify.com/track/…',
 *                   parent:{uri:'spotify:album:…', entity_type:'COLLECTION', name}, playback:{status, duration_ms:'304228'}, bpm:127.999 },
 *                 { uri:'spotify:playlist:…', entity_type:'COLLECTION', name, creators:[{name}], url, playback:{status} } … ],
 *     explanations: [ { code:'RESULTS_TRUNCATED', summary:'…', affected_count } ] }
 * `get_currently_playing` takes no arguments; its payload shape is not documented, so it is parsed defensively.
 */
(function () {
  'use strict';
  const DJ = window.DJ;
  const SERVER = 'Spotify';
  const TOOLS = ['search', 'get_currently_playing'];

  let mcpP = null;
  let state = 'unknown'; // unknown | available | unavailable | needs_reauth | not_connected | not_allowed
  let lastError = null;

  function getMcp() {
    if (!mcpP) mcpP = DJ.cap('mcp', 12000);
    return mcpP;
  }

  function lang() {
    const l = (navigator.languages && navigator.languages[0]) || navigator.language || 'en-US';
    return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l) ? l : 'en-US';
  }

  /** Collect JSON payload(s) from a CallToolResult. */
  function payloads(res) {
    const out = [];
    if (!res) return out;
    if (res.structuredContent && typeof res.structuredContent === 'object') out.push(res.structuredContent);
    else if (res.payload && typeof res.payload === 'object') out.push(res.payload);
    for (const b of res.content || []) {
      if (b && b.type === 'text' && typeof b.text === 'string') {
        try { const j = JSON.parse(b.text); if (j && typeof j === 'object' && !out.includes(j)) out.push(j); } catch (e) { /* plain text */ }
      }
    }
    if (!out.length && typeof res.payload === 'string') { try { out.push(JSON.parse(res.payload)); } catch (e) { out.push({ text: res.payload }); } }
    return out;
  }

  const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
  const idOf = (uri) => { const m = /^spotify:[a-z]+:([A-Za-z0-9]+)$/.exec(uri || ''); return m ? m[1] : null; };
  const kindOf = (uri) => { const m = /^spotify:([a-z]+):/.exec(uri || ''); return m ? m[1] : ''; };

  /** Convert one entity (search or now-playing) to a library reference, or null when it is not a track. */
  function toRef(e) {
    if (!e || typeof e !== 'object') return null;
    const item = e.item && typeof e.item === 'object' ? e.item : e.track && typeof e.track === 'object' ? e.track : e;
    const uri = item.uri || '';
    const isTrack = kindOf(uri) === 'track' || item.entity_type === 'MUSIC' || item.type === 'track';
    if (!isTrack || !item.name) return null;
    const artists = (item.creators || item.artists || []).map((a) => (a && a.name) || '').filter(Boolean);
    const durMs = +((item.playback && item.playback.duration_ms) || item.duration_ms || 0);
    const bpm = +item.bpm || +item.tempo || null;
    const album = (item.parent && item.parent.name) || (item.album && item.album.name) || '';
    const image = httpsOnly((item.images && item.images[0] && item.images[0].url) || (item.album && item.album.images && item.album.images[0] && item.album.images[0].url));
    return {
      title: String(item.name),
      artist: artists.join(', '),
      album: String(album || ''),
      duration: durMs ? durMs / 1000 : null,
      bpm: bpm && isFinite(bpm) ? Math.round(bpm * 100) / 100 : null,
      key: null,
      spotify: { id: idOf(uri), uri: uri || null, url: httpsOnly(item.url) || (idOf(uri) ? 'https://open.spotify.com/track/' + idOf(uri) : null), isrc: null, image },
    };
  }

  function toCollection(e) {
    if (!e || typeof e !== 'object') return null;
    const k = kindOf(e.uri);
    if (!(k === 'playlist' || k === 'album') || !e.name) return null;
    return {
      kind: k, uri: e.uri, id: idOf(e.uri), name: String(e.name),
      owner: (e.creators || []).map((c) => (c && c.name) || '').filter(Boolean).join(', '),
      url: httpsOnly(e.url),
    };
  }

  /** Walk any payload and collect entity-like objects (robust to wrapping). */
  function entitiesOf(p) {
    const found = [];
    const seen = new Set();
    (function walk(x, depth) {
      if (!x || typeof x !== 'object' || depth > 6 || seen.has(x)) return;
      seen.add(x);
      if (Array.isArray(x)) { for (const v of x) walk(v, depth + 1); return; }
      if (typeof x.uri === 'string' && /^spotify:/.test(x.uri) && x.name) found.push(x);
      for (const k of Object.keys(x)) if (k !== 'creators' && k !== 'parent') walk(x[k], depth + 1);
    })(p, 0);
    return found;
  }

  /** User-facing message for an McpError (branch on code, never on message text). */
  function errorMessage(err) {
    const code = (err && err.code) || 'upstream_error';
    switch (code) {
      case 'needs_reauth': return 'Your Spotify connection needs to be renewed. Reconnect Spotify in claude.ai Settings → Connectors, then try again.';
      case 'server_not_connected': return 'Spotify isn\'t connected to your Claude account. Add it in claude.ai Settings → Connectors.';
      case 'selection_required': return 'You have more than one Spotify connection. Choose one when Claude asks, then try again.';
      case 'not_in_manifest': return 'Spotify isn\'t allowed for this page. Search again and choose Allow when asked.';
      case 'approval_required': return 'Searching Spotify needs your approval. Press Search again and allow it.';
      case 'blocked_by_policy': return 'Spotify search isn\'t available for this page.';
      case 'server_unavailable': return 'Spotify didn\'t answer. Try again in a moment.';
      case 'tool_error': return 'Spotify couldn\'t do that search: ' + String((err && err.message) || 'unknown error').slice(0, 160);
      case 'response_too_large': return 'Too many results. Try a narrower search.';
      case 'held_export': return (err && err.message) || 'Connectors can\'t run on this copy of the page.';
      case 'not_granted': case 'capability_disabled': case 'capability_removed': return 'Connectors aren\'t available in this view.';
      default: return 'Spotify search failed. Try again.';
    }
  }

  function noteError(err) {
    lastError = err;
    const code = err && err.code;
    if (code === 'needs_reauth') state = 'needs_reauth';
    else if (code === 'server_not_connected' || code === 'selection_required') state = 'not_connected';
    else if (code === 'not_in_manifest' || code === 'blocked_by_policy') state = 'not_allowed';
    else if (code === 'not_granted' || code === 'capability_disabled' || code === 'capability_removed' || code === 'held_export') state = 'unavailable';
    DJ.bus.emit('spotify:connector', { state, error: err });
  }

  async function call(tool, input) {
    const mcp = await getMcp();
    if (!mcp) { state = 'unavailable'; const e = { code: 'not_granted', message: 'no mcp' }; throw e; }
    try {
      const res = await mcp.callTool(SERVER, tool, input);
      if (state !== 'available') { state = 'available'; DJ.bus.emit('spotify:connector', { state }); }
      return res;
    } catch (err) {
      if (err && err.retryable && tool === 'search') {
        await DJ.util.sleep(Math.min(5000, err.retryAfterMs || 700 + Math.random() * 600));
        try { return await mcp.callTool(SERVER, tool, input); } catch (e2) { noteError(e2); throw e2; }
      }
      noteError(err);
      throw err;
    }
  }

  DJ.spotifyConnector = {
    SERVER, TOOLS,
    get state() { return state; },
    get lastError() { return lastError; },
    errorMessage,
    /** true when this view can call the viewer's Spotify connector (inside claude.ai, capability granted). */
    async available() {
      const mcp = await getMcp();
      if (!mcp) { state = 'unavailable'; return false; }
      try {
        const r = await mcp.listTools(SERVER);
        const s = (r && r.servers || []).find((x) => x.server === SERVER);
        if (!s) { state = 'not_connected'; return true; } // the first call lets claude.ai offer to connect it
        if (s.authStatus === 'needs_reauth') state = 'needs_reauth';
        else if (state === 'unknown' || state === 'unavailable') state = 'available';
        return true;
      } catch (e) {
        noteError(e);
        return state !== 'unavailable';
      }
    },
    /** Natural-language Spotify search ("128 bpm big room", "my liked songs", "tracks like Animals").
     *  Resolves { tracks: Ref[], collections: [{kind, uri, id, name, owner, url}], notes: string[] }. */
    async search(prompt, opts = {}) {
      const q = String(prompt || '').trim().slice(0, 1000);
      if (!q) return { tracks: [], collections: [], notes: [] };
      const limit = Math.max(1, Math.min(20, opts.limit || 20));
      const res = await call('search', { prompt: q, language: lang(), limit });
      const tracks = [], collections = [], notes = [];
      const seen = new Set();
      for (const p of payloads(res)) {
        for (const e of entitiesOf(p)) {
          if (seen.has(e.uri)) continue;
          seen.add(e.uri);
          const t = toRef(e); if (t) { tracks.push(t); continue; }
          const c = toCollection(e); if (c) collections.push(c);
        }
        for (const x of (p && p.explanations) || []) if (x && x.summary && !notes.includes(String(x.summary))) notes.push(String(x.summary));
      }
      return { tracks, collections, notes };
    },
    /** Tracks of a playlist/album found by search (asks the connector in natural language; may be partial). */
    async collectionTracks(c) {
      const name = String((c && c.name) || '').replace(/"/g, '\'');
      const prompt = c && c.kind === 'album'
        ? 'all tracks on the album "' + name + '"' + (c.owner ? ' by ' + c.owner : '')
        : 'all tracks in the playlist "' + name + '"' + (c && c.owner ? ' by ' + c.owner : '');
      const r = await DJ.spotifyConnector.search(prompt, { limit: 20 });
      return r.tracks;
    },
    /** What the viewer is playing on Spotify right now, as a Ref (or null). Call only from a click. */
    async nowPlaying() {
      const res = await call('get_currently_playing', {});
      for (const p of payloads(res)) {
        for (const e of [p].concat(entitiesOf(p))) { const t = toRef(e); if (t) return t; }
      }
      return null;
    },
  };
})();
