// Post-processing passes for BLACK MERIDIAN. Owned by G1.
//
// CinematicPass is the single "camera" pass of the pipeline. Input: scene-referred linear HDR
// (main scene + viewmodel + AO + bloom). Output: display-referred sRGB, ready for SMAA/FXAA
// (which want perceptual input) or the screen. It does, in order:
//   lens fringing / damage chromatic aberration -> flashbang afterimage -> exposure ->
//   log contrast + saturation -> ACES filmic -> shadow toe lift -> lift/gamma/gain + split toning ->
//   low-health / death / pause desaturation -> red damage edge (directional) -> vignette ->
//   flash whiteout -> scope mask + reticle -> letterbox -> brightness -> colour-vision
//   correction -> film grain + dither.
//
// DofPass is the cutscene depth of field (half-resolution gather + full-resolution composite);
// it costs nothing while disabled. hideNonOccluders() is shared by the depth-only passes.
//
// No DOM access at module level. All GPU resources are released by dispose().
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export const CinematicShader = {
  name: 'BMCinematicShader',
  uniforms: {
    tDiffuse: { value: null },
    tAfter: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0 },
    uExposure: { value: 1 },
    uContrast: { value: 1 },
    uSaturation: { value: 1 },
    uLift: { value: new THREE.Vector3(0, 0, 0) },
    uInvGamma: { value: new THREE.Vector3(1, 1, 1) },
    uGain: { value: new THREE.Vector3(1, 1, 1) },
    uShadowTint: { value: new THREE.Vector3(0, 0, 0) },
    uHighlightTint: { value: new THREE.Vector3(0, 0, 0) },
    uToe: { value: 0 },
    uVignette: { value: 0.15 },
    uGrain: { value: 0.012 },
    uBrightness: { value: 1 },
    uAberration: { value: 0 },
    uDamage: { value: 0 },
    uRedEdge: { value: 0 },
    uHitDir: { value: new THREE.Vector3(0, 1, 0) },
    uDesat: { value: 0 },
    uDarken: { value: 1 },
    uFlash: { value: 0 },
    uAfter: { value: 0 },
    uColorMatrix: { value: new THREE.Matrix3() },
    uColorFix: { value: 0 },
    uScope: { value: 0 },
    uScopeType: { value: 0 },
    uScopeOffset: { value: new THREE.Vector2(0, 0) },
    uLetterbox: { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform sampler2D tAfter;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uExposure, uContrast, uSaturation;
    uniform vec3 uLift, uInvGamma, uGain, uShadowTint, uHighlightTint;
    uniform float uToe, uVignette, uGrain, uBrightness, uAberration;
    uniform float uDamage, uRedEdge, uDesat, uDarken, uFlash, uAfter;
    uniform vec3 uHitDir;
    uniform mat3 uColorMatrix;
    uniform float uColorFix;
    uniform float uScope, uScopeType;
    uniform vec2 uScopeOffset;
    uniform float uLetterbox;
    varying vec2 vUv;

    float bmLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    float bmHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // ACES filmic (Stephen Hill fit) - identical response to three.js ACESFilmicToneMapping.
    vec3 bmRRTODT(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    vec3 bmACES(vec3 color) {
      const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color = inM * (color / 0.6);
      color = bmRRTODT(color);
      return clamp(outM * color, 0.0, 1.0);
    }

    vec3 bmEncode(vec3 c) {
      return mix(pow(max(c, vec3(0.0)), vec3(0.41666)) * 1.055 - vec3(0.055), c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
    }
    vec3 bmDecode(vec3 c) {
      return mix(pow(c * 0.9478672986 + vec3(0.0521327014), vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045))));
    }

    float bmLine(float d, float w) { return 1.0 - smoothstep(w * 0.5 - 0.5, w * 0.5 + 0.5, d); }
    float bmDot(vec2 p, float r) { return 1.0 - smoothstep(r - 0.6, r + 0.6, length(p)); }

    // Reticles drawn analytically in pixels so they stay razor-thin at any resolution.
    // type 0: German #4 (4x)   type 1: mil-dot with illuminated centre (8x)
    float bmReticle(vec2 px, float R, float unit, float type, out float glow) {
      vec2 a = abs(px);
      float thin = unit;
      float thick = unit * 4.0;
      float r = 0.0;
      glow = 0.0;
      if (type < 0.5) {
        float postH = R * 0.3;
        r = max(r, bmLine(a.y, thin) * step(a.x, postH));
        r = max(r, bmLine(a.y, thick) * smoothstep(postH - 0.5, postH + 0.5, a.x));
        r = max(r, bmLine(a.x, thin) * step(0.0, px.y));
        float tip = R * 0.045;
        float t = clamp((-px.y - tip) / (R * 0.14), 0.0, 1.0);
        r = max(r, bmLine(a.x, mix(thin * 1.2, thick * 1.25, t)) * smoothstep(tip - 0.5, tip + 0.5, -px.y));
      } else {
        float post = R * 0.5;
        r = max(r, bmLine(a.y, thin) * step(a.x, post));
        r = max(r, bmLine(a.x, thin) * step(a.y, post));
        r = max(r, bmLine(a.y, thick) * smoothstep(post - 0.5, post + 0.5, a.x));
        r = max(r, bmLine(a.x, thick) * smoothstep(post - 0.5, post + 0.5, a.y));
        float sp = R * 0.09;
        float dr = unit * 1.7;
        for (int i = 1; i <= 4; i++) {
          float d = sp * float(i);
          r = max(r, bmDot(vec2(a.x - d, a.y), dr));
          r = max(r, bmDot(vec2(a.x, a.y - d), dr));
        }
        glow = bmDot(px, unit * 1.9);
      }
      return r;
    }

    void main() {
      vec2 uv = vUv;
      float aspect = uResolution.x / uResolution.y;
      vec2 cen = (vUv - 0.5) * vec2(aspect, 1.0);   // height-normalised, origin at centre
      float r2 = dot(cen, cen);

      // ---- scope geometry (lens space) -------------------------------------------------
      float inLens = 1.0;
      float rim = 0.0;
      float sr = 0.0;
      float R = 0.46;
      if (uScope > 0.001) {
        R = mix(0.95, 0.46, smoothstep(0.0, 1.0, uScope));
        vec2 sp = cen - uScopeOffset;
        sr = length(sp) / R;
        // slight barrel distortion towards the rim of the eyepiece
        uv = 0.5 + (uv - 0.5) * (1.0 - 0.045 * uScope * sr * sr);
        rim = smoothstep(0.55, 1.0, sr);
        float feather = 0.022 / R;
        inLens = 1.0 - smoothstep(1.0 - feather, 1.0, sr);
      }

      // ---- sample (lens fringing / damage aberration) ------------------------------------
      float ca = uAberration + uDamage * 0.0045 + rim * uScope * 0.006;
      vec3 hdr;
      if (ca > 0.00002) {
        vec2 dir = (uv - 0.5) * ca * (0.6 + 2.2 * r2);
        hdr.r = texture2D(tDiffuse, uv + dir).r;
        hdr.g = texture2D(tDiffuse, uv).g;
        hdr.b = texture2D(tDiffuse, uv - dir).b;
      } else {
        hdr = texture2D(tDiffuse, uv).rgb;
      }

      // ---- flashbang afterimage: a burned-in, over-exposed ghost of the moment of the bang --
      if (uAfter > 0.001) {
        vec3 ghost = texture2D(tAfter, vUv).rgb;
        hdr = mix(hdr, ghost * 1.8 + vec3(0.06), uAfter);
      }

      // ---- scene-referred grade -----------------------------------------------------------
      vec3 c = max(hdr * uExposure, vec3(0.0));
      float l = bmLuma(c);
      c = max(mix(vec3(l), c, uSaturation), vec3(0.0));
      c = 0.18 * pow(c / 0.18 + 1e-6, vec3(uContrast));
      c = bmACES(c);

      // ---- display-referred grade -----------------------------------------------------------
      vec3 g = bmEncode(c);
      // shadow toe lift: opens up the filmic toe (night scenes stay readable) without raising
      // the black point or touching mids/highlights. Luma-weighted, so hue and saturation hold.
      float toe = 1.0 - bmLuma(g);
      toe *= toe;
      g *= 1.0 + uToe * toe * toe;
      g = g * uGain + uLift * (1.0 - g);
      g = pow(max(g, vec3(0.0)), uInvGamma);
      float L = bmLuma(g);
      float ws = 1.0 - L; ws *= ws;
      float wh = L * L;
      g += uShadowTint * ws + uHighlightTint * wh;

      // ---- player state: low health, death, pause -------------------------------------------
      L = bmLuma(g);
      g = mix(g, vec3(L), uDesat) * uDarken;

      // red edge: pulse for hits + heartbeat at low health, biased toward the hit direction
      if (uRedEdge > 0.001 || uHitDir.z > 0.001) {
        float d = length(cen * vec2(0.82, 1.0));
        float edge = smoothstep(0.22, 0.9, d);
        float bias = 0.0;
        if (uHitDir.z > 0.001) {
          vec2 nd = cen / max(length(cen), 1e-4);
          bias = uHitDir.z * smoothstep(0.25, 1.0, dot(nd, uHitDir.xy)) * smoothstep(0.18, 0.75, d);
        }
        float red = clamp(edge * edge * uRedEdge + bias * 0.85, 0.0, 0.92);
        vec3 blood = g * vec3(0.95, 0.18, 0.15) * 0.55 + vec3(0.30, 0.008, 0.006);
        g = mix(g, blood, red);
      }

      // ---- optical vignette ----------------------------------------------------------------
      float vd = length(cen * vec2(0.92, 1.0));
      g *= 1.0 - uVignette * pow(smoothstep(0.3, 1.15, vd), 1.5);

      // ---- flash whiteout ------------------------------------------------------------------
      g = mix(g, vec3(1.0, 0.988, 0.955), uFlash);

      // ---- scope ---------------------------------------------------------------------------
      if (uScope > 0.001) {
        vec3 lens = g * vec3(0.975, 1.0, 0.985);
        lens *= 1.0 - 0.6 * rim * rim;
        float unit = max(1.0, uResolution.y / 760.0);
        float glow;
        float ret = bmReticle((vUv - 0.5) * uResolution, R * uResolution.y, unit, uScopeType, glow);
        lens = mix(lens, vec3(0.012), ret * 0.92 * inLens);
        lens = mix(lens, vec3(1.0, 0.16, 0.07), glow * inLens);
        // inner bevel of the scope tube catches a little light just past the glass
        vec3 tube = g * 0.05 * (1.0 - smoothstep(1.0, 1.12, sr));
        vec3 scoped = mix(tube, lens, inLens);
        g = mix(g, scoped, smoothstep(0.0, 0.3, uScope));
      }

      // ---- letterbox (cinematics) ----------------------------------------------------------
      if (uLetterbox > 0.0005) {
        float py = abs(vUv.y - 0.5) * uResolution.y;
        float edgeY = (0.5 - uLetterbox) * uResolution.y;
        g *= 1.0 - smoothstep(edgeY - 0.5, edgeY + 0.5, py);
      }

      // ---- accessibility: brightness + colour-vision correction ---------------------------
      g = pow(clamp(g, 0.0, 1.0), vec3(uBrightness));
      if (uColorFix > 0.5) {
        g = bmEncode(clamp(uColorMatrix * bmDecode(g), 0.0, 1.0));
      }

      // ---- film grain + dither -------------------------------------------------------------
      L = bmLuma(g);
      vec2 fc = gl_FragCoord.xy;
      float t = fract(uTime * 0.6180339) * 431.0;
      float n = bmHash(fc + t) + bmHash(fc * 1.37 + t * 1.91) - 1.0;   // triangular, -1..1
      float response = (0.3 + 0.7 * smoothstep(0.0, 0.22, L)) * (1.0 - 0.6 * smoothstep(0.5, 1.0, L));
      g += n * uGrain * response;
      g += (bmHash(fc + 71.3 + t) - 0.5) / 255.0;

      gl_FragColor = vec4(clamp(g, 0.0, 1.0), 1.0);
    }`,
};

const CopyShader = {
  vertexShader: CinematicShader.vertexShader,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0); }`,
};

/**
 * The cinematic grade pass. A ShaderPass that can also freeze a low-res copy of its input
 * (flashbang afterimage) the frame it is asked to.
 */
export class CinematicPass extends ShaderPass {
  constructor() {
    super(CinematicShader);
    this.material.toneMapped = false;
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.captureRequested = false;
    this._afterRT = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
    this._copyMaterial = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this._copyQuad = new FullScreenQuad(this._copyMaterial);
    this.uniforms.tAfter.value = this._afterRT.texture;
  }

  setSize(width, height) {
    this.uniforms.uResolution.value.set(width, height);
    this._afterRT.setSize(Math.max(2, Math.round(width / 2)), Math.max(2, Math.round(height / 2)));
  }

  render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
    if (this.captureRequested) {
      this.captureRequested = false;
      this._copyMaterial.uniforms.tDiffuse.value = readBuffer.texture;
      renderer.setRenderTarget(this._afterRT);
      this._copyQuad.render(renderer);
    }
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }

  dispose() {
    super.dispose();
    this._afterRT.dispose();
    this._copyMaterial.dispose();
    this._copyQuad.dispose();
  }
}

/**
 * Draws the first-person viewmodel scene on top of the frame after clearing depth, so the gun
 * never clips into walls but still goes through bloom and the cinematic grade.
 */
export class ViewmodelPass extends Pass {
  constructor(scene = null, camera = null) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
  }

  render(renderer, writeBuffer, readBuffer) {
    if (!this.scene || !this.camera) return;
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clearDepth();
    renderer.shadowMap.needsUpdate = true;   // viewmodel-local shadow casters, if any
    renderer.render(this.scene, this.camera);
    renderer.autoClear = oldAutoClear;
  }
}

/**
 * Main scene pass. Like RenderPass but forces exactly one shadow-map update per frame (the AO
 * pass re-renders the scene and must not redraw every shadow map a second time).
 */
export class SceneRenderPass extends Pass {
  constructor(scene = null, camera = null) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
  }

  render(renderer, writeBuffer, readBuffer) {
    if (!this.scene || !this.camera) return;
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clear(true, true, true);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = oldAutoClear;
  }
}

/**
 * Hide everything that must not write depth in a depth-only pass (AO G-buffer, depth of field):
 * points, lines, sprites and transparent / non-depth-writing leaf meshes (glass, light shafts,
 * smoke cards, sky domes). Hidden objects are pushed to `cache`; call restoreHidden(cache) after.
 */
export function hideNonOccluders(scene, cache) {
  scene.traverseVisible((o) => {
    if (o.isPoints || o.isLine || o.isLine2 || o.isSprite) { o.visible = false; cache.push(o); return; }
    if (!o.isMesh || o.children.length) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (m && (m.transparent || m.depthWrite === false)) { o.visible = false; cache.push(o); }
  });
}

export function restoreHidden(cache) {
  for (let i = 0; i < cache.length; i++) cache[i].visible = true;
  cache.length = 0;
}

const DOF_COMMON = /* glsl */`
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uTexel;       // 1 / full-resolution frame size
    uniform float uNear, uFar;
    uniform float uFocus;      // metres from the camera
    uniform float uAperture;   // px: blur radius of a background infinitely far away
    uniform float uMaxBlur;    // px: blur radius clamp
    varying vec2 vUv;

    // tDepth holds 1 - gl_FragCoord.z (0 = far plane / sky), which filters linearly.
    float bmDist(vec2 uv) {
      float v = texture2D(tDepth, uv).x;
      return (uNear * uFar) / (uNear + v * (uFar - uNear));
    }
    // circle-of-confusion radius in pixels; thin lens: grows with |1/focus - 1/z|
    float bmCoc(float z) {
      return min(uAperture * abs(z - uFocus) / max(z, 0.05), uMaxBlur);
    }`;

// Scatter-as-gather on a Vogel disk (after D. Gustafsson). A tap counts when its own blur disk
// reaches the centre pixel; taps behind the centre are limited by the centre's blur, so a sharp
// subject never picks up its blurred background, while a blurred foreground still spreads.
const DofGatherShader = {
  vertexShader: CinematicShader.vertexShader,
  fragmentShader: /* glsl */`
    ${DOF_COMMON}
    void main() {
      float zc = bmDist(vUv);
      float cc = bmCoc(zc);
      vec3 acc = min(texture2D(tDiffuse, vUv).rgb, vec3(48.0));
      float blur = cc;
      float wsum = 1.0;
      for (int i = 0; i < DOF_TAPS; i++) {
        float fi = float(i) + 0.5;
        float r = sqrt(fi / float(DOF_TAPS)) * uMaxBlur;
        float a = fi * 2.39996323;
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
        float zs = bmDist(uv);
        float cs = bmCoc(zs);
        if (zs > zc) cs = min(cs, cc * 2.0);
        float m = smoothstep(r - 0.5, r + 0.5, cs);
        acc += mix(acc / wsum, min(texture2D(tDiffuse, uv).rgb, vec3(48.0)), m);
        blur += mix(blur / wsum, cs, m);
        wsum += 1.0;
      }
      gl_FragColor = vec4(acc / wsum, blur / (wsum * max(uMaxBlur, 0.001)));
    }`,
};

const DofCompositeShader = {
  vertexShader: CinematicShader.vertexShader,
  fragmentShader: /* glsl */`
    ${DOF_COMMON}
    uniform sampler2D tBlur;
    void main() {
      vec4 b = texture2D(tBlur, vUv);
      float amount = max(bmCoc(bmDist(vUv)), b.a * uMaxBlur);
      vec3 sharp = texture2D(tDiffuse, vUv).rgb;
      gl_FragColor = vec4(mix(sharp, b.rgb, smoothstep(0.6, 2.2, amount)), 1.0);
    }`,
};

/**
 * Cinematic depth of field. Renders scene depth at half resolution (opaque geometry only), blurs
 * the HDR frame by its circle of confusion at half resolution, then composites over the sharp
 * frame so whatever is in focus keeps full resolution. Disabled by default: no render targets
 * exist and nothing runs until `enabled` is set.
 *   focus     metres from the camera to the plane in perfect focus
 *   aperture  blur radius of the far background, as a fraction of the frame height
 *   maxBlur   largest blur radius (near or far), as a fraction of the frame height
 */
export class DofPass extends Pass {
  constructor(scene = null, camera = null) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.enabled = false;
    this.needsSwap = true;
    this.focus = 8;
    this.aperture = 0.02;
    this.maxBlur = 0.012;
    this._w = 2; this._h = 2;
    this._depthRT = null;
    this._blurRT = null;
    this._hidden = [];
    this._clearColor = new THREE.Color();
    this._depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking, side: THREE.DoubleSide });
    this._depthMaterial.blending = THREE.NoBlending;
    const uniforms = () => ({
      tDiffuse: { value: null }, tDepth: { value: null }, tBlur: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uNear: { value: 0.1 }, uFar: { value: 1000 },
      uFocus: { value: 8 }, uAperture: { value: 0 }, uMaxBlur: { value: 1 },
    });
    const opts = { depthTest: false, depthWrite: false, toneMapped: false };
    this._gather = new THREE.ShaderMaterial({ ...DofGatherShader, uniforms: uniforms(), defines: { DOF_TAPS: 32 }, ...opts });
    this._composite = new THREE.ShaderMaterial({ ...DofCompositeShader, uniforms: uniforms(), ...opts });
    this._quad = new FullScreenQuad(this._gather);
  }

  /** Gather tap count (quality preset). */
  setTaps(n) {
    n = Math.max(8, Math.min(64, Math.round(n) || 32));
    if (this._gather.defines.DOF_TAPS !== n) { this._gather.defines.DOF_TAPS = n; this._gather.needsUpdate = true; }
  }

  setSize(width, height) {
    this._w = Math.max(2, Math.round(width));
    this._h = Math.max(2, Math.round(height));
    const hw = Math.max(2, Math.round(this._w / 2)), hh = Math.max(2, Math.round(this._h / 2));
    this._depthRT?.setSize(hw, hh);
    this._blurRT?.setSize(hw, hh);
  }

  _ensureTargets() {
    if (this._depthRT) return;
    const hw = Math.max(2, Math.round(this._w / 2)), hh = Math.max(2, Math.round(this._h / 2));
    this._depthRT = new THREE.WebGLRenderTarget(hw, hh, { type: THREE.HalfFloatType, depthBuffer: true });
    this._blurRT = new THREE.WebGLRenderTarget(hw, hh, { type: THREE.HalfFloatType, depthBuffer: false });
  }

  /** Free the render targets (they come back on the next enabled frame). */
  releaseTargets() {
    this._depthRT?.dispose(); this._blurRT?.dispose();
    this._depthRT = this._blurRT = null;
  }

  render(renderer, writeBuffer, readBuffer) {
    const scene = this.scene, camera = this.camera;
    if (!scene || !camera) return;
    this._ensureTargets();
    const oldAutoClear = renderer.autoClear;
    const oldAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this._clearColor);
    renderer.autoClear = false;

    // 1. depth of the opaque world (the shadow maps are not redrawn: autoUpdate is off)
    const oldOverride = scene.overrideMaterial, oldBackground = scene.background;
    hideNonOccluders(scene, this._hidden);
    scene.overrideMaterial = this._depthMaterial;
    scene.background = null;
    renderer.setRenderTarget(this._depthRT);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, true, false);
    try { renderer.render(scene, camera); } finally {
      scene.overrideMaterial = oldOverride;
      scene.background = oldBackground;
      restoreHidden(this._hidden);
      renderer.setClearColor(this._clearColor, oldAlpha);
    }

    // 2. half-resolution gather, 3. composite over the sharp frame
    const maxPx = Math.max(0.001, this.maxBlur * this._h);
    for (const m of [this._gather, this._composite]) {
      const u = m.uniforms;
      u.tDiffuse.value = readBuffer.texture;
      u.tDepth.value = this._depthRT.texture;
      u.uTexel.value.set(1 / this._w, 1 / this._h);
      u.uNear.value = camera.near; u.uFar.value = camera.far;
      u.uFocus.value = Math.max(0.05, this.focus);
      u.uAperture.value = Math.max(0, this.aperture) * this._h;
      u.uMaxBlur.value = maxPx;
    }
    this._quad.material = this._gather;
    renderer.setRenderTarget(this._blurRT);
    this._quad.render(renderer);
    this._composite.uniforms.tBlur.value = this._blurRT.texture;
    this._quad.material = this._composite;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this._quad.render(renderer);
    renderer.autoClear = oldAutoClear;
  }

  dispose() {
    this.releaseTargets();
    this._depthMaterial.dispose();
    this._gather.dispose();
    this._composite.dispose();
    this._quad.dispose();
  }
}
