// Voice-over through the Web Speech API (speechSynthesis). Never throws when the
// API is missing (sandboxed frames, Node). Per-character voice selection is
// stable (hash of the character id), with pitch/rate from CAMPAIGN.characters.

const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i;
const FEMALE = /female|woman|samantha|victoria|karen|moira|tessa|fiona|zira|susan|hazel|serena|allison|ava|kate|libby|sonia|jenny|aria|emma|natasha|catherine|veena|google us english|nicky|joanna|salli|kimberly|ivy|amy|michelle|clara|emily/i;
const MALE = /\bmale\b|daniel|alex|david|mark|george|ryan|guy|arthur|oliver|tom|aaron|rishi|james|thomas|fred|google uk english male|christopher|eric|roger|steffan|brian|matthew|justin|joey|liam|william/i;
const FEMALE_CHARS = new Set(['okoro', 'nakamura', 'farouk', 'weiss']);

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

export function speechAvailable() {
  try { return typeof globalThis.speechSynthesis !== 'undefined' && typeof globalThis.SpeechSynthesisUtterance === 'function'; } catch { return false; }
}

export function createVoice({ getCharacter, onStart, onEnd, getVolume }) {
  const ok = speechAvailable();
  const synth = ok ? globalThis.speechSynthesis : null;
  let voices = [];
  const cache = new Map();
  const live = new Set(); // keep utterances referenced (Chrome GC drops onend otherwise)
  let speaking = 0, gen = 0;

  function loadVoices() {
    try { voices = (synth?.getVoices() || []).filter((v) => /^en([-_]|$)/i.test(v.lang || '') && !NOVELTY.test(v.name)); } catch { voices = []; }
    cache.clear();
  }
  if (synth) {
    loadVoices();
    try { synth.addEventListener?.('voiceschanged', loadVoices); } catch {}
  }

  function voiceFor(id) {
    if (cache.has(id)) return cache.get(id);
    if (!voices.length) loadVoices();
    if (!voices.length) return null;
    const female = FEMALE_CHARS.has(id);
    const re = female ? FEMALE : MALE;
    let pool = voices.filter((v) => re.test(v.name) && !(female ? MALE : FEMALE).test(v.name.replace(/female/i, '')));
    if (!pool.length) pool = voices;
    // prefer local, higher quality voices when available
    const good = pool.filter((v) => /natural|neural|premium|enhanced|online/i.test(v.name));
    if (good.length) pool = good;
    const v = pool[hash(id) % pool.length];
    cache.set(id, v);
    return v;
  }

  function finish() {
    speaking = Math.max(0, speaking - 1);
    if (speaking === 0) onEnd?.();
  }

  return {
    available: ok,
    get speaking() { return speaking > 0; },
    /**
     * Speak a line. opts: { duration (s) the line is on screen, delay (ms), volume, variance, onEnd }
     */
    speak(id, text, opts = {}) {
      if (!synth || !text) return false;
      const ch = getCharacter(id) || {};
      const vc = ch.voice || {};
      let rate = vc.rate ?? 1, pitch = vc.pitch ?? 1;
      if (opts.variance) { pitch *= 1 + (Math.random() - 0.5) * opts.variance; rate *= 1 + (Math.random() - 0.5) * opts.variance * 0.5; }
      // keep up with the subtitle: ~2.7 words/s at rate 1
      const words = String(text).split(/\s+/).length;
      if (opts.duration) rate = Math.max(rate, Math.min(1.45, words / (opts.duration * 2.7)));
      let u;
      try { u = new globalThis.SpeechSynthesisUtterance(String(text)); } catch { return false; }
      const voice = voiceFor(id);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-US';
      u.pitch = Math.max(0.1, Math.min(2, pitch));
      u.rate = Math.max(0.6, Math.min(1.6, rate));
      u.volume = Math.max(0, Math.min(1, opts.volume ?? getVolume?.() ?? 1));
      const myGen = gen;
      let done = false;
      const end = () => { if (done) return; done = true; live.delete(u); finish(); if (myGen === gen) opts.onEnd?.(); };
      u.onend = end; u.onerror = end;
      live.add(u);
      speaking++;
      onStart?.();
      const go = () => {
        if (myGen !== gen) { end(); return; }
        try { synth.speak(u); } catch { end(); }
      };
      if (opts.delay > 0) setTimeout(go, opts.delay); else go();
      // safety: some engines never fire onend
      setTimeout(end, (opts.duration || 4) * 1000 + 6000 + (opts.delay || 0));
      return true;
    },
    cancel() {
      gen++;
      try { synth?.cancel(); } catch {}
      for (const u of [...live]) { try { u.onend?.(); } catch {} }
      live.clear();
      if (speaking) { speaking = 0; onEnd?.(); }
    },
    queueLength() { return live.size; },
  };
}
