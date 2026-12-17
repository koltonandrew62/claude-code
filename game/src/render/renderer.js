// Renderer + post-processing pipeline for BLACK MERIDIAN. Owned by G1.
//
// Pipeline (EffectComposer, HalfFloat linear HDR until the cinematic pass):
//   SceneRenderPass (world, one shadow update per frame)
//   -> GTAOPass                                   ('ultra' only)
//   -> ViewmodelPass (depth clear, gun drawn on top, so it is lit, bloomed and graded too)
//   -> UnrealBloomPass (high threshold: lamps, muzzle flash, fire)
//   -> CinematicPass (exposure, ACES filmic, grade, damage, flash, scope, colour-vision, grain)
//   -> SMAA | FXAA                                (settings.antialias, on display-referred data)
// The cinematic pass performs the ACES tone map + sRGB encode itself (the job OutputPass would
// do), so AA runs on perceptual values as SMAA/FXAA expect and nothing is encoded twice.
// renderer.toneMapping stays ACES / outputColorSpace sRGB for anything drawn straight to screen;
// renderer.toneMappingExposure is honoured as an extra exposure multiplier.
//
// Contract: createRenderer(canvas, settings, ctx) -> { renderer, render(scene, camera, vmScene,
// vmCamera), resize(w, h), setQuality(q), setDamage(v), setFlash(v), setGrade(grade),
// setScope(info) } plus extras documented on the returned object.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { CinematicPass, ViewmodelPass, SceneRenderPass } from './postfx.js';
import { defaultGrade, normalizeGrade } from './postfxGrades.js';
import { resolveRenderConfig, colorblindMatrix, QUALITY_LEVELS } from './quality.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const approach = (v, target, rate, dt) => (v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt));
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const SCOPED = { scope4x: 0, scope8x: 1 };
const BLOOM_BASE_STRENGTH = 0.55;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} settings  state.settings (read live from ctx.state.settings when available)
 * @param {object} ctx       shared game context
 */
export function createRenderer(canvas, settings, ctx) {
  const liveSettings = () => ctx?.state?.settings || settings || {};
  const dpr = () => (typeof globalThis.devicePixelRatio === 'number' ? globalThis.devicePixelRatio : 1);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,            // AA happens in post (SMAA/FXAA); MSAA on the backbuffer is wasted
    stencil: false,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;   // r187 PCF = hardware PCF + Vogel disk (soft)
  renderer.shadowMap.autoUpdate = false;           // SceneRenderPass requests one update per frame
  renderer.autoClear = false;
  renderer.info.autoReset = false;                 // stats cover the whole frame, all passes
  renderer.setClearColor(0x000000, 1);

  canvas?.addEventListener?.('webglcontextlost', (e) => e.preventDefault(), false);

  let quality = QUALITY_LEVELS.includes(liveSettings().quality) ? liveSettings().quality : 'high';
  let cfg = resolveRenderConfig(liveSettings(), quality, dpr());
  let width = Math.max(1, canvas?.clientWidth || 1280);
  let height = Math.max(1, canvas?.clientHeight || 720);

  renderer.setPixelRatio(cfg.pixelRatio);
  renderer.setSize(width, height, false);

  // ---- passes ----------------------------------------------------------------------------
  let composer = null;
  let scenePass = null, vmPass = null, gtaoPass = null, bloomPass = null, cinePass = null, smaaPass = null, fxaaPass = null;
  try {
    composer = new EffectComposer(renderer);
    composer.setPixelRatio(cfg.pixelRatio);
    composer.setSize(width, height);
    scenePass = new SceneRenderPass(ctx?.scene || null, ctx?.camera || null);
    vmPass = new ViewmodelPass(ctx?.vm?.scene || null, ctx?.vm?.camera || null);
    cinePass = new CinematicPass();
    composer.addPass(scenePass);
    composer.addPass(vmPass);
    composer.addPass(cinePass);
  } catch (err) {
    console.error('[renderer] post-processing unavailable, falling back to direct rendering', err);
    composer = null;
  }
  const U = cinePass?.uniforms;

  function ensureBloom() {
    if (bloomPass || !composer) return;
    bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), BLOOM_BASE_STRENGTH, 0.45, 1.1);
    const baseSetSize = UnrealBloomPass.prototype.setSize;
    // the mip chain can run at a fraction of the frame on lower presets
    bloomPass.setSize = (w, h) => baseSetSize.call(bloomPass, Math.max(2, w * cfg.bloomScale), Math.max(2, h * cfg.bloomScale));
    composer.insertPass(bloomPass, composer.passes.indexOf(cinePass));
  }

  function ensureGtao() {
    if (gtaoPass || !composer || !ctx?.scene || !ctx?.camera) return;
    gtaoPass = new GTAOPass(ctx.scene, ctx.camera, width, height, undefined,
      { radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1.05, samples: 12, distanceFallOff: 1 },
      { lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    gtaoPass.blendIntensity = 0.85;
    composer.insertPass(gtaoPass, composer.passes.indexOf(scenePass) + 1);
  }

  function ensureAA() {
    if (!composer) return;
    if (cfg.antialias === 'smaa' && !smaaPass) { smaaPass = new SMAAPass(); composer.addPass(smaaPass); }
    if (cfg.antialias === 'fxaa' && !fxaaPass) {
      fxaaPass = new FXAAPass();
      fxaaPass.material.toneMapped = false;
      composer.addPass(fxaaPass);
    }
  }

  // ---- grade -------------------------------------------------------------------------------
  let explicitGrade = null;          // { missionId, partial }
  const gradeKey = { missionId: undefined, timeOfDay: undefined, weather: undefined, levelId: undefined };
  let baseGrade = defaultGrade({ timeOfDay: ctx?.state?.timeOfDay || 'night' });
  let grade = baseGrade;
  let gradeDirty = true;

  function refreshGrade() {
    const s = ctx?.state || {};
    const weather = ctx?.mission?.weather;
    const keyChanged = gradeKey.missionId !== s.missionId || gradeKey.timeOfDay !== s.timeOfDay
      || gradeKey.weather !== weather || gradeKey.levelId !== s.levelId;
    if (!keyChanged && !gradeDirty) return;
    if (keyChanged) {
      gradeKey.missionId = s.missionId; gradeKey.timeOfDay = s.timeOfDay; gradeKey.weather = weather; gradeKey.levelId = s.levelId;
      baseGrade = defaultGrade({
        timeOfDay: s.timeOfDay || ctx?.level?.timeOfDay || 'day',
        weather: weather || 'clear',
        levelId: s.levelId || ctx?.level?.id || '',
        missionId: s.missionId || '',
      });
    }
    gradeDirty = false;
    const explicit = explicitGrade && explicitGrade.missionId === (s.missionId ?? null) ? explicitGrade : null;
    grade = explicit ? normalizeGrade(explicit.partial, baseGrade) : baseGrade;
    if (!U) return;
    U.uContrast.value = grade.contrast;
    U.uSaturation.value = grade.saturation;
    U.uLift.value.fromArray(grade.lift);
    U.uInvGamma.value.set(1 / grade.gamma[0], 1 / grade.gamma[1], 1 / grade.gamma[2]);
    U.uGain.value.fromArray(grade.gain);
    U.uShadowTint.value.fromArray(grade.shadowTint);
    U.uHighlightTint.value.fromArray(grade.highlightTint);
  }

  // ---- config / quality ----------------------------------------------------------------------
  let lightsDirtyFrames = [1];       // frame countdowns at which to re-apply light quality
  let materialsDirty = false;

  function applyConfig() {
    const prev = cfg;
    cfg = resolveRenderConfig(liveSettings(), quality, dpr());
    renderer.setPixelRatio(cfg.pixelRatio);
    if (renderer.shadowMap.enabled !== cfg.shadowsEnabled) {
      renderer.shadowMap.enabled = cfg.shadowsEnabled;
      materialsDirty = true;
    }
    if (composer) {
      if (cfg.bloom) ensureBloom();
      if (bloomPass) bloomPass.enabled = cfg.bloom;
      if (cfg.gtao) ensureGtao();
      if (gtaoPass) gtaoPass.enabled = cfg.gtao;
      ensureAA();
      if (smaaPass) smaaPass.enabled = cfg.antialias === 'smaa';
      if (fxaaPass) fxaaPass.enabled = cfg.antialias === 'fxaa';
      composer.setPixelRatio(cfg.pixelRatio);   // also re-sizes every pass (bloom scale)
    }
    if (U) {
      U.uAberration.value = cfg.aberration;
      U.uGrain.value = 0.045 * cfg.grain;
      U.uBrightness.value = 1 / Math.pow(cfg.brightness, 0.6);
      U.uColorFix.value = cfg.colorblind === 'off' && !cvdPreview ? 0 : 1;
      const m = colorblindMatrix(cvdPreview || cfg.colorblind, cvdPreview ? 'simulate' : 'correct');
      U.uColorMatrix.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    }
    if (!prev || prev.shadowMapSize !== cfg.shadowMapSize || prev.localShadowSize !== cfg.localShadowSize
      || prev.pointShadows !== cfg.pointShadows || prev.shadowsEnabled !== cfg.shadowsEnabled) lightsDirtyFrames = [1];
    gfx.preset = cfg.preset;
    gfx.config = cfg;
    gfx.maxAnisotropy = Math.min(cfg.maxAnisotropy, renderer.capabilities.getMaxAnisotropy?.() || 1);
  }

  function applyLightQuality(scene) {
    if (!scene) return;
    scene.traverse((o) => {
      if (!o.isLight || !o.shadow) return;
      const ud = o.userData;
      if (ud.__bmCast === undefined) ud.__bmCast = !!o.castShadow;
      if (o.isPointLight) o.castShadow = ud.__bmCast && cfg.pointShadows;
      if (!o.castShadow || ud.shadowMapSizeLocked) return;
      const size = o.isDirectionalLight ? cfg.shadowMapSize : cfg.localShadowSize;
      if (o.shadow.mapSize.x !== size || o.shadow.mapSize.y !== size) {
        o.shadow.mapSize.set(size, size);
        if (o.shadow.map) { o.shadow.map.dispose(); o.shadow.map = null; }
        if (o.shadow.mapPass) { o.shadow.mapPass.dispose(); o.shadow.mapPass = null; }
      }
    });
  }

  function markMaterials(scene) {
    scene?.traverse((o) => {
      const m = o.material;
      if (!m) return;
      if (Array.isArray(m)) for (const x of m) x.needsUpdate = true;
      else m.needsUpdate = true;
    });
  }

  // ---- transient effects -----------------------------------------------------------------
  const fx = {
    time: 0, last: 0,
    flash: 0, flashHold: 0, after: 0,
    damage: 0, hitX: 0, hitY: 1, hitAmt: 0,
    lowHealth: 0, heart: 0, dead: 0, paused: 0,
    expPulse: 0,
    scope: 0, scopeType: 0, offX: 0, offY: 0, lastYaw: null, lastPitch: null,
    letterbox: 0, cinematic: false,
  };
  let scopeOverride = null;
  let cvdPreview = null;

  function triggerFlash(v) {
    v = clamp01(Number(v) || 0);
    if (v <= 0) { fx.flash = 0; fx.flashHold = 0; fx.after = 0; return; }
    if (v <= fx.flash + 0.05) return;          // already brighter / same bang reported twice
    fx.flash = v;
    fx.flashHold = Math.max(fx.flashHold, 0.25 + 1.7 * v);
    fx.after = Math.max(fx.after, 0.75 * v);
    if (cinePass) cinePass.captureRequested = true;
  }

  function resetTransients() {
    fx.flash = fx.flashHold = fx.after = 0;
    fx.damage = fx.hitAmt = fx.expPulse = 0;
    fx.dead = fx.paused = 0;
    fx.offX = fx.offY = 0; fx.lastYaw = fx.lastPitch = null;
    fx.cinematic = false;
  }

  function updateTransients(dt) {
    const s = ctx?.state;
    const st = liveSettings();
    const mode = s?.mode || 'menu';
    const inGame = mode === 'playing' || mode === 'paused' || mode === 'cutscene' || mode === 'dead';
    fx.time += dt;

    // flashbang: hold, then fade; the afterimage outlives the white
    if (fx.flashHold > 0) fx.flashHold -= dt;
    else fx.flash = Math.max(0, fx.flash - dt * 0.42);
    fx.after = Math.max(0, fx.after - dt * 0.2);

    // damage pulse + directional bias
    fx.damage = Math.max(0, fx.damage - dt * 1.7);
    fx.hitAmt = Math.max(0, fx.hitAmt - dt * 1.1);
    fx.expPulse = Math.max(0, fx.expPulse - dt * 3.5);

    // low health heartbeat
    const p = s?.player;
    const hpFrac = p && p.maxHp ? p.hp / p.maxHp : 1;
    const lowTarget = inGame && p?.alive !== false ? smooth(0.5, 0.15, hpFrac) : 0;
    fx.lowHealth = approach(fx.lowHealth, lowTarget, 1.5, dt);
    fx.dead = approach(fx.dead, mode === 'dead' ? 1 : 0, mode === 'dead' ? 0.7 : 3, dt);
    fx.paused = approach(fx.paused, mode === 'paused' ? 1 : 0, 6, dt);
    const rate = 1.05 + fx.lowHealth * 0.55;
    fx.heart = (fx.heart + dt * rate) % 1;
    const h = fx.heart;
    const beat = Math.exp(-((h - 0.05) ** 2) * 900) + 0.6 * Math.exp(-((h - 0.24) ** 2) * 900);
    const heartEdge = cfg.reduceMotion ? 0.6 : 0.45 + 0.45 * beat;

    // scope: automatic from ADS + weapon def unless overridden with setScope()
    let scopeTarget = 0;
    let scopeType = fx.scopeType;
    if (scopeOverride) {
      scopeTarget = clamp01(scopeOverride.amount ?? 1);
      scopeType = SCOPED[scopeOverride.type] ?? (Number(scopeOverride.type) ? 1 : 0);
    } else if (inGame && p && mode !== 'dead') {
      const def = ctx?.services?.weapons?.currentDef?.();
      const t = SCOPED[def?.scope];
      if (t !== undefined) {
        scopeType = t;
        scopeTarget = smooth(0.85, 0.97, p.ads || 0);
      }
    }
    fx.scopeType = scopeType;
    fx.scope = scopeTarget >= fx.scope ? scopeTarget : approach(fx.scope, scopeTarget, 8, dt);

    // scope housing lags a touch behind fast look movement, then settles
    if (p && fx.scope > 0.001) {
      if (fx.lastYaw !== null) {
        let dy = p.yaw - fx.lastYaw;
        if (dy > Math.PI) dy -= Math.PI * 2; else if (dy < -Math.PI) dy += Math.PI * 2;
        const dp = p.pitch - fx.lastPitch;
        const k = cfg.reduceMotion ? 0.4 : 1.4;
        fx.offX = Math.max(-0.05, Math.min(0.05, fx.offX + dy * k));
        fx.offY = Math.max(-0.05, Math.min(0.05, fx.offY - dp * k));
      }
      const decay = Math.exp(-dt * 7);
      fx.offX *= decay; fx.offY *= decay;
    } else { fx.offX = 0; fx.offY = 0; }
    fx.lastYaw = p ? p.yaw : null;
    fx.lastPitch = p ? p.pitch : null;
    if (scopeOverride?.offset) { fx.offX = scopeOverride.offset.x || 0; fx.offY = scopeOverride.offset.y || 0; }

    // letterbox for in-engine cinematics (2.39:1)
    const lbTarget = fx.cinematic || mode === 'cutscene' ? Math.max(0, (1 - (width / height) / 2.39) / 2) : 0;
    fx.letterbox = approach(fx.letterbox, lbTarget, 0.25, dt);

    if (!U) return;
    U.uTime.value = fx.time % 1000;
    const brightnessExposure = Math.pow(cfg.brightness, 0.35);
    U.uExposure.value = grade.exposure * renderer.toneMappingExposure * brightnessExposure * (1 + fx.expPulse);
    U.uVignette.value = grade.vignette * cfg.vignette + fx.lowHealth * 0.12;
    U.uDamage.value = Math.max(fx.damage, fx.lowHealth * 0.25);
    U.uRedEdge.value = Math.max(fx.damage * 0.9, fx.lowHealth * heartEdge) * (1 - fx.dead * 0.5);
    U.uHitDir.value.set(fx.hitX, fx.hitY, fx.hitAmt);
    U.uDesat.value = Math.min(1, fx.lowHealth * 0.5 + fx.dead * 0.85 + fx.paused * 0.3);
    U.uDarken.value = 1 - fx.dead * 0.35 - fx.paused * 0.18;
    U.uFlash.value = Math.min(1, fx.flash * 1.15);
    U.uAfter.value = fx.after * (1 - Math.min(1, fx.flash * 1.15)) * 0.7;
    U.uScope.value = fx.scope;
    U.uScopeType.value = fx.scopeType;
    U.uScopeOffset.value.set(fx.offX, fx.offY);
    U.uLetterbox.value = fx.letterbox;

    if (bloomPass) {
      const exp = Math.max(0.05, U.uExposure.value);
      bloomPass.strength = BLOOM_BASE_STRENGTH * grade.bloomStrength * cfg.bloomAmount;
      bloomPass.radius = grade.bloomRadius;
      bloomPass.threshold = grade.bloomThreshold / exp;   // threshold is in post-exposure units
    }
  }

  // ---- events --------------------------------------------------------------------------------
  const ev = ctx?.events;
  const offs = [];
  if (ev) {
    offs.push(ev.on('settings:changed', ({ key, value } = {}) => {
      if (key === 'quality') { if (QUALITY_LEVELS.includes(value)) quality = value; }
      if (key === undefined || ['quality', 'renderScale', 'shadows', 'antialias', 'bloom', 'filmGrain', 'vignette',
        'brightness', 'colorblind', 'reduceMotion'].includes(key)) applyConfig();
    }));
    offs.push(ev.on('player:damaged', ({ amount = 10, fromDir } = {}) => {
      const p = ctx?.state?.player;
      const maxHp = p?.maxHp || 100;
      fx.damage = Math.max(fx.damage, clamp01(0.3 + (amount / maxHp) * 2.2));
      if (fromDir && p && (fromDir.x || fromDir.z)) {
        const yaw = p.yaw || 0;
        const fwd = -Math.sin(yaw) * fromDir.x - Math.cos(yaw) * fromDir.z;   // yaw 0 looks -Z
        const right = Math.cos(yaw) * fromDir.x - Math.sin(yaw) * fromDir.z;
        const len = Math.hypot(right, fwd) || 1;
        fx.hitX = right / len; fx.hitY = fwd / len;
        fx.hitAmt = Math.min(1, 0.55 + amount / maxHp * 2);
      }
    }));
    offs.push(ev.on('flashbang', ({ intensity = 1 } = {}) => triggerFlash(intensity)));
    offs.push(ev.on('explosion', ({ position, radius = 5 } = {}) => {
      const p = ctx?.state?.player?.pos;
      if (!position || !p) return;
      const d = Math.hypot(position.x - p.x, (position.y || 0) - (p.y || 0) - 1.5, position.z - p.z);
      fx.expPulse = Math.max(fx.expPulse, 0.55 * clamp01(1 - d / (radius * 4)));
    }));
    offs.push(ev.on('cinematic:start', () => { fx.cinematic = true; }));
    offs.push(ev.on('cinematic:end', () => { fx.cinematic = false; }));
    offs.push(ev.on('mission:loaded', () => {
      resetTransients();
      gradeDirty = true;
      lightsDirtyFrames = [1, 45];             // env lights may be built lazily after load
      materialsDirty = false;
      try { renderer.compileAsync?.(ctx.scene, ctx.camera)?.catch?.(() => {}); } catch { /* optional */ }
    }));
    offs.push(ev.on('checkpoint:restored', () => resetTransients()));
  }

  // ---- public API ------------------------------------------------------------------------------
  let lastNow = 0;

  const gfx = {
    renderer,
    composer,
    preset: cfg.preset,
    config: cfg,
    maxAnisotropy: 1,

    render(scene, camera, vmScene, vmCamera) {
      const now = (globalThis.performance?.now?.() ?? Date.now()) / 1000;
      const dt = lastNow ? Math.min(0.1, Math.max(0, now - lastNow)) : 1 / 60;
      lastNow = now;
      renderer.info.reset();
      refreshGrade();
      updateTransients(dt);

      const aspect = width / height;
      if (camera?.isPerspectiveCamera && Math.abs(camera.aspect - aspect) > 1e-4) { camera.aspect = aspect; camera.updateProjectionMatrix(); }
      if (vmCamera?.isPerspectiveCamera && Math.abs(vmCamera.aspect - aspect) > 1e-4) { vmCamera.aspect = aspect; vmCamera.updateProjectionMatrix(); }

      if (lightsDirtyFrames.length) {
        for (let i = lightsDirtyFrames.length - 1; i >= 0; i--) {
          if (--lightsDirtyFrames[i] <= 0) { applyLightQuality(scene); lightsDirtyFrames.splice(i, 1); }
        }
      }
      if (materialsDirty) { materialsDirty = false; markMaterials(scene); markMaterials(vmScene); }

      if (!composer) {
        renderer.setRenderTarget(null);
        renderer.clear();
        renderer.shadowMap.needsUpdate = true;
        if (scene && camera) renderer.render(scene, camera);
        renderer.clearDepth();
        if (vmScene && vmCamera && fx.scope < 0.9) { renderer.shadowMap.needsUpdate = true; renderer.render(vmScene, vmCamera); }
        return;
      }
      scenePass.scene = scene; scenePass.camera = camera;
      vmPass.scene = vmScene || null; vmPass.camera = vmCamera || null;
      // looking through a magnified optic: the gun model would only fill the lens, hide it
      vmPass.enabled = !!(vmScene && vmCamera) && fx.scope < 0.9;
      if (gtaoPass) { gtaoPass.scene = scene; gtaoPass.camera = camera; }
      composer.render(dt);
    },

    resize(w, h) {
      width = Math.max(1, Math.floor(w || 1));
      height = Math.max(1, Math.floor(h || 1));
      const pr = resolveRenderConfig(liveSettings(), quality, dpr()).pixelRatio;
      if (pr !== cfg.pixelRatio) applyConfig();      // window moved to a different-DPI screen
      renderer.setSize(width, height, false);
      composer?.setSize(width, height);
      for (const cam of [ctx?.camera, ctx?.vm?.camera]) {
        if (cam?.isPerspectiveCamera) { cam.aspect = width / height; cam.updateProjectionMatrix(); }
      }
    },

    /** Apply a quality preset now ('low'|'medium'|'high'|'ultra'). settings:changed calls this. */
    setQuality(q) {
      if (!QUALITY_LEVELS.includes(q)) return;
      quality = q;
      applyConfig();
    },

    /** Kick the damage pulse (0..1); decays by itself. player:damaged is handled automatically. */
    setDamage(v) { fx.damage = Math.max(fx.damage, clamp01(Number(v) || 0)); },

    /** Flashbang whiteout (0..1) with afterimage; decays by itself. 0 clears instantly. */
    setFlash(v) { triggerFlash(v); },

    /**
     * Mission colour grade (see postfxGrades.js for fields). Partial grades merge over the
     * mission's default grade; pass null to return to the default. Bound to the current mission.
     */
    setGrade(g) {
      explicitGrade = g ? { missionId: ctx?.state?.missionId ?? null, partial: { ...g } } : null;
      gradeDirty = true;
      refreshGrade();
    },

    /**
     * Scope overlay override: {amount 0..1, type:'scope4x'|'scope8x', offset?:{x,y}} or null to
     * return to automatic mode (state.player.ads > 0.85 with a scoped weapon).
     */
    setScope(info) { scopeOverride = info ? { ...info } : null; },

    // ---- extras -------------------------------------------------------------------------
    /** Effective grade currently on screen (copy). */
    getGrade() { return normalizeGrade(grade, grade); },
    /** Default grade for the current mission context. */
    defaultGrade() {
      const s = ctx?.state || {};
      return defaultGrade({ timeOfDay: s.timeOfDay, weather: ctx?.mission?.weather, levelId: s.levelId, missionId: s.missionId });
    },
    /** Cinematic letterbox on/off (also driven by cinematic:start/end and 'cutscene' mode). */
    setLetterbox(on) { fx.cinematic = !!on; },
    /** QA: preview a colour-vision deficiency ('protanopia'|'deuteranopia'|'tritanopia'|null). */
    setColorVisionPreview(type) { cvdPreview = type || null; applyConfig(); },
    /** Re-apply shadow quality to scene lights (call after adding shadow-casting lights). */
    refreshLights() { lightsDirtyFrames = [1]; },
    /** Whether the scope overlay currently covers the view (viewmodel hides itself). */
    scopeAmount() { return fx.scope; },
    stats() {
      const i = renderer.info;
      return { calls: i.render.calls, triangles: i.render.triangles, lines: i.render.lines, points: i.render.points,
        geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length || 0,
        pixelRatio: cfg.pixelRatio, quality: cfg.quality, width: Math.round(width * cfg.pixelRatio), height: Math.round(height * cfg.pixelRatio) };
    },
    dispose() {
      for (const off of offs) off?.();
      for (const pass of [scenePass, gtaoPass, vmPass, bloomPass, cinePass, smaaPass, fxaaPass]) pass?.dispose?.();
      composer?.dispose?.();
      renderer.dispose();
    },
  };

  applyConfig();
  refreshGrade();
  return gfx;
}
