// Quick stems: a crossover + mid/side split of one deck's signal into four bands that
// sum back to the full mix. This is NOT AI stem separation; labels in the UI say
// "Quick stems". What each "stem" really is:
//
//   bass    everything below 150 Hz (bass line and the kick's body)
//   vocal   the centre (mid) channel between 150 Hz and 5 kHz (lead vocal, centred leads)
//   melody  the side (stereo) channel between 150 Hz and 5 kHz (pads, wide synths, guitars)
//   drums   everything above 5 kHz (hats, cymbals, snare crack, transients' top end)
//
// The bands come from Linkwitz-Riley (LR4) crossovers, so with every level at 1 they sum
// to an all-pass (flat magnitude). The low band carries the matching 5 kHz all-pass to
// stay phase aligned with the upper split (same trick as the mixer's isolator).
//
// createStemSplit(ctx) -> {input, output, setLevel(stem, 0..1), dispose()}

const LR_Q_DB = 20 * Math.log10(Math.SQRT1_2);   // Butterworth section, lowpass/highpass Q in dB
export const STEMS = ['vocal', 'melody', 'bass', 'drums'];
export const STEM_LABELS = { vocal: 'Vocal (centre)', melody: 'Melody (sides)', bass: 'Bass (lows)', drums: 'Drums (highs)' };
export const XOVER = { low: 150, high: 5000 };

function bq(ctx, type, f, q) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
function lr4(ctx, type, f) { const a = bq(ctx, type, f, LR_Q_DB), b = bq(ctx, type, f, LR_Q_DB); a.connect(b); return [a, b]; }
function mono(ctx, g = 1) {
  const n = ctx.createGain(); n.gain.value = g;
  n.channelCount = 1; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers';
  return n;
}

export function createStemSplit(ctx) {
  const input = ctx.createGain(), output = ctx.createGain();
  const nodes = [];
  const keep = (...n) => { nodes.push(...n); return n[0]; };
  const levels = {};
  for (const s of STEMS) levels[s] = keep(ctx.createGain());

  // bass: LR4 lowpass + 5 kHz all-pass (phase match)
  const lowLp = lr4(ctx, 'lowpass', XOVER.low), lowAp = bq(ctx, 'allpass', XOVER.high, Math.SQRT1_2);
  keep(...lowLp, lowAp);
  input.connect(lowLp[0]); lowLp[1].connect(lowAp).connect(levels.bass).connect(output);

  // everything above 150 Hz
  const up = lr4(ctx, 'highpass', XOVER.low); keep(...up);
  input.connect(up[0]);
  // drums: above 5 kHz
  const hiHp = lr4(ctx, 'highpass', XOVER.high); keep(...hiHp);
  up[1].connect(hiHp[0]); hiHp[1].connect(levels.drums).connect(output);
  // middle band 150 Hz – 5 kHz, then mid/side
  const midLp = lr4(ctx, 'lowpass', XOVER.high); keep(...midLp);
  up[1].connect(midLp[0]);
  const split = keep(ctx.createChannelSplitter(2)), merge = keep(ctx.createChannelMerger(2));
  midLp[1].connect(split);
  const M = keep(mono(ctx)), S = keep(mono(ctx));
  const lHalf = keep(mono(ctx, 0.5)), rHalf = keep(mono(ctx, 0.5)), rNeg = keep(mono(ctx, -0.5));
  split.connect(lHalf, 0); split.connect(rHalf, 1); split.connect(rNeg, 1);
  lHalf.connect(M); rHalf.connect(M);            // M = (L + R) / 2
  lHalf.connect(S); rNeg.connect(S);             // S = (L − R) / 2
  const vM = levels.vocal, mS = levels.melody;
  vM.channelCount = 1; vM.channelCountMode = 'explicit';
  mS.channelCount = 1; mS.channelCountMode = 'explicit';
  M.connect(vM); S.connect(mS);
  const Lsum = keep(mono(ctx)), Rsum = keep(mono(ctx)), sNeg = keep(mono(ctx, -1));
  vM.connect(Lsum); mS.connect(Lsum);            // L = M + S
  vM.connect(Rsum); mS.connect(sNeg).connect(Rsum); // R = M − S
  Lsum.connect(merge, 0, 0); Rsum.connect(merge, 0, 1);
  merge.connect(output);

  return {
    input, output, levels,
    setLevel(stem, v, tau = 0.012) {
      const g = levels[stem]; if (!g || !Number.isFinite(v)) return;
      const t = ctx.currentTime, x = Math.max(0, Math.min(1, v));
      // squared taper: 0.5 ≈ −12 dB, 0 = silent
      g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(x * x, t, tau); g.gain.setValueAtTime(x * x, t + tau * 9);
    },
    dispose() {
      try { input.disconnect(); } catch (e) { /* */ }
      for (const n of nodes) { try { n.disconnect(); } catch (e) { /* */ } }
      try { output.disconnect(); } catch (e) { /* */ }
    },
  };
}
