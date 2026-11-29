// Input guards for every engine setter: nothing non-finite or out of range reaches an
// AudioParam or the worklet. (AudioParam.value = NaN throws, and NaN inside the worklet
// would silence the deck.)

/** Finite number clamped to [lo, hi]; anything else (NaN, ±Infinity, strings, null) -> def. */
export function num(x, lo, hi, def) {
  x = typeof x === 'number' ? x : (typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN);
  if (!Number.isFinite(x)) return def;
  return x < lo ? lo : x > hi ? hi : x;
}

/** Same, but returns null for bad input so callers can ignore the call entirely. */
export function numOrNull(x, lo = -Infinity, hi = Infinity) {
  const v = num(x, lo, hi, NaN);
  return Number.isNaN(v) ? null : v;
}

/** Safe AudioParam move. Bad values are dropped (keeps the current value). */
export function setParam(param, v, ctx, tau = 0.006) {
  if (!Number.isFinite(v) || !param) return false;
  v = Math.min(param.maxValue ?? Infinity, Math.max(param.minValue ?? -Infinity, v));
  try { param.setTargetAtTime(v, ctx.currentTime, tau); return true; } catch (e) { try { param.value = v; return true; } catch (e2) { return false; } }
}

/** Limits on a single decoded track. ~20 minutes, ~600 MB of float PCM (one copy). */
export const MAX_TRACK_SEC = 20 * 60 + 30;
export const MAX_TRACK_BYTES = 600 * 1024 * 1024;
