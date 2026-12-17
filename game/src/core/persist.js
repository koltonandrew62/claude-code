// Campaign progress + settings persistence. localStorage may be missing or throw
// (sandboxed frames), so every access is guarded. Also hooks claude.hot so a page
// reload during a republish keeps progress.
const KEY = 'black-meridian:v1';

export function loadPersisted() {
  try {
    const hot = globalThis.claude?.hot?.data;
    if (hot && hot.progress) return hot;
  } catch {}
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return null;
}

export function savePersisted(state) {
  const data = { progress: state.progress, settings: state.settings };
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(data)); } catch {}
  return data;
}

export function registerHot(getState) {
  try { globalThis.claude?.hot?.snapshot?.(() => { const s = getState(); return { progress: s.progress, settings: s.settings }; }); } catch {}
}
