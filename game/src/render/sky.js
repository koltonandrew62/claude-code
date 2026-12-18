// Sky dome, celestial bodies, cloud deck and image-based lighting for Black Meridian.
// Owned by G2 (environment). View-only: no DOM access, nothing at module top level
// touches a renderer. Everything here is driven by a "look" (see environment.js).
//
// The sky is a single full-screen-ish dome drawn first at the far plane. Its GLSL
// (BM_SKY_GLSL) is shared with the sea shader so water reflects the same sky,
// sun/moon and clouds. buildEnvironmentMap() renders the sky (plus a few emissive
// "accent" cards such as neon or sodium glows) into a PMREM so PBR metal, glass and
// wet surfaces pick up motivated reflections.
import * as THREE from 'three';

/** Shared noise helpers (hash without sine for stable results on all GPUs). */
export const BM_NOISE_GLSL = /* glsl */ `
float bmHash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float bmHash13(vec3 p3){ p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 bmHash33(vec3 p3){ p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }
float bmNoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(bmHash12(i), bmHash12(i + vec2(1.0, 0.0)), u.x), mix(bmHash12(i + vec2(0.0, 1.0)), bmHash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float bmFbm(vec2 p, int oct){
  float a = 0.5; float s = 0.0;
  for (int i = 0; i < 6; i++) { if (i >= oct) break; s += a * bmNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
`;

/** Sky radiance function. Requires BM_NOISE_GLSL. detail: 1 = full, 0 = cheap (reflections). */
export const BM_SKY_GLSL = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGroundCol;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSunDisc;
uniform float uSunGlow;
uniform float uSunVis;
uniform vec3 uMoonDir;
uniform vec3 uMoonCol;
uniform float uMoonDisc;
uniform float uStars;
uniform float uMilky;
uniform vec3 uCloudLit;
uniform vec3 uCloudDark;
uniform float uCloudCover;
uniform float uCloudSharp;
uniform float uCloudScale;
uniform vec2 uCloudWind;
uniform vec3 uSkyFog;
uniform float uHaze;
uniform float uSkyTime;
uniform float uFlash;
uniform vec3 uFlashCol;
uniform vec3 uGlowCol;
uniform float uGlowAmt;
uniform vec3 uGlowDir;
uniform float uGlowSpread;

vec3 bmSky(vec3 dir, float detail){
  float y = dir.y;
  float yc = max(y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(yc, 0.42));
  vec3 flatDir = normalize(vec3(dir.x, 0.0, dir.z) + vec3(1e-5, 0.0, 0.0));
  // forward scattering: horizon brightens toward the sun's azimuth
  vec3 sunFlat = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(1e-5, 0.0, 0.0));
  float sunAz = max(dot(flatDir, sunFlat), 0.0);
  float band = exp(-yc * 5.5);
  col += uSunCol * uSunGlow * 0.16 * pow(sunAz, 3.0) * band;
  float sd = max(dot(dir, uSunDir), 0.0);
  col += uSunCol * uSunGlow * (0.04 * pow(sd, 4.0) + 0.22 * pow(sd, 36.0) + 0.55 * pow(sd, 420.0));
  // motivated horizon glow: city light pollution, burning town, refinery flares
  float gAz = max(dot(flatDir, uGlowDir), 0.0);
  col += uGlowCol * uGlowAmt * exp(-yc * 7.0) * mix(1.0, pow(gAz, 3.0), uGlowSpread);

  // stars + faint galactic band
  if (uStars > 0.001 && y > -0.02) {
    vec3 q = dir * 115.0;
    vec3 id = floor(q);
    vec3 f = fract(q);
    float h = bmHash13(id);
    if (h > 0.955) {
      vec3 sp = 0.3 + 0.4 * bmHash33(id + 17.0);
      float d = length(f - sp);
      float mag = pow(fract(h * 37.13), 4.0) * 3.0 + 0.25;
      float tw = 0.7 + 0.3 * sin(uSkyTime * (2.0 + 3.0 * fract(h * 7.7)) + h * 600.0);
      vec3 tint = mix(vec3(1.0, 0.82, 0.66), vec3(0.72, 0.84, 1.0), fract(h * 91.7));
      float s = 1.0 - smoothstep(0.0, 0.2, d);
      col += tint * s * s * mag * tw * uStars * smoothstep(-0.02, 0.18, y) * 0.35;
    }
    float mwAxis = dot(dir, normalize(vec3(0.42, 0.62, 0.66)));
    float mw = exp(-mwAxis * mwAxis * 22.0) * bmFbm(dir.xz * 5.0 / (abs(dir.y) + 0.55) + 3.1, 4);
    col += vec3(0.55, 0.6, 0.75) * mw * mw * uMilky * 0.02 * smoothstep(0.0, 0.3, y);
  }

  // moon
  if (uMoonDisc > 0.0) {
    float md = dot(dir, uMoonDir);
    float ang = sqrt(max(2.0 * (1.0 - md), 0.0));
    float disc = 1.0 - smoothstep(uMoonDisc * 0.93, uMoonDisc, ang);
    if (disc > 0.0) {
      vec3 mu = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
      vec3 mv = cross(mu, uMoonDir);
      vec2 mp = vec2(dot(dir, mu), dot(dir, mv)) / uMoonDisc;
      float maria = bmFbm(mp * 2.6 + 7.0, 4);
      float limb = 1.0 - 0.35 * dot(mp, mp);
      vec3 mc = uMoonCol * (0.62 + 0.45 * smoothstep(0.38, 0.62, maria)) * limb;
      col = mix(col, mc, disc);
    }
    col += uMoonCol * (0.035 * exp(-ang / (uMoonDisc * 2.5)) + 0.012 * exp(-ang * 5.0));
  }

  // sun disc (HDR, bloom picks it up)
  if (uSunDisc > 0.0) {
    float sAng = sqrt(max(2.0 * (1.0 - sd), 0.0));
    float disc = 1.0 - smoothstep(uSunDisc * 0.8, uSunDisc, sAng);
    col += uSunCol * disc * 24.0 * uSunVis * smoothstep(-0.01, 0.02, y);
  }

  // cloud deck: plane-projected fbm, self-shadowed toward the light
  if (y > 0.0 && uCloudCover > 0.001) {
    vec2 uv = dir.xz / (y + 0.09) * uCloudScale + uCloudWind * uSkyTime;
    float n = bmFbm(uv, detail > 0.5 ? 6 : 3);
    float lo = 1.0 - uCloudCover;
    float cov = smoothstep(lo, lo + uCloudSharp, n + 0.12 * uCloudCover);
    float n2 = bmFbm(uv + uSunDir.xz * 0.18, 3);
    float lit = clamp(0.55 + (n - n2) * 3.2, 0.0, 1.0);
    vec3 cc = mix(uCloudDark, uCloudLit, lit);
    cc += uSunCol * uSunGlow * pow(sd, 7.0) * 0.35 * (1.0 - cov * 0.6);
    cc += uGlowCol * uGlowAmt * 0.6 * (1.0 - lit) * exp(-yc * 3.0);
    cc += uFlashCol * uFlash * (0.35 + 1.1 * n);
    float fade = smoothstep(0.0, 0.16, y);
    col = mix(col, cc, cov * fade);
  }

  // below the horizon: ground bounce
  col = mix(col, uGroundCol, smoothstep(0.0, -0.07, y));
  // horizon haze welds the sky to the distance fog
  col = mix(col, uSkyFog, clamp(uHaze * exp(-abs(y) * 9.0), 0.0, 1.0));
  col += uFlashCol * uFlash * 0.08;
  return col;
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main(){
  vDir = normalize(position);
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + vDir * 10.0, 1.0);
  clip.z = clip.w * 0.99995; // pin to the far plane
  gl_Position = clip;
}
`;

const SKY_FRAG = /* glsl */ `
uniform float uDetail;
varying vec3 vDir;
${BM_NOISE_GLSL}
${BM_SKY_GLSL}
void main(){
  vec3 col = bmSky(normalize(vDir), uDetail);
  // ordered dither against gradient banding on 8-bit displays
  col += (bmHash12(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const c = (v) => new THREE.Color(v);

/** Uniform block for the sky. Shared (by reference) with the sea shader. */
export function createSkyUniforms() {
  return {
    uZenith: { value: c(0x2f63ad) },
    uHorizon: { value: c(0xb9d0e6) },
    uGroundCol: { value: c(0x4a4640) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.7, 0.2).normalize() },
    uSunCol: { value: c(0xffffff) },
    uSunDisc: { value: 0.012 },
    uSunGlow: { value: 1 },
    uSunVis: { value: 1 },
    uMoonDir: { value: new THREE.Vector3(-0.4, 0.6, 0.3).normalize() },
    uMoonCol: { value: c(0xdfe8f5) },
    uMoonDisc: { value: 0 },
    uStars: { value: 0 },
    uMilky: { value: 0 },
    uCloudLit: { value: c(0xffffff) },
    uCloudDark: { value: c(0x8a95a5) },
    uCloudCover: { value: 0.3 },
    uCloudSharp: { value: 0.35 },
    uCloudScale: { value: 0.9 },
    uCloudWind: { value: new THREE.Vector2(0.004, 0.0015) },
    uSkyFog: { value: c(0xbccfe0) },
    uHaze: { value: 0.6 },
    uSkyTime: { value: 0 },
    uFlash: { value: 0 },
    uFlashCol: { value: c(0xc9d4ff) },
    uGlowCol: { value: c(0x000000) },
    uGlowAmt: { value: 0 },
    uGlowDir: { value: new THREE.Vector3(1, 0, 0) },
    uGlowSpread: { value: 1 },
    uDetail: { value: 1 },
  };
}

/** Sky dome mesh. Drawn first, depth-test off, pinned to the far plane. */
export function createSkyDome(uniforms) {
  // Large radius: if a post pass renders the scene with an override material (depth /
  // normals for AO), the sphere sits around the level with its back faces culled.
  const geometry = new THREE.SphereGeometry(1200, 48, 24);
  const material = new THREE.ShaderMaterial({
    name: 'bm_sky',
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

/** Applies a resolved look (environment.js) to sky uniforms. */
export function applyLookToSky(u, look) {
  u.uZenith.value.set(look.zenith);
  u.uHorizon.value.set(look.horizon);
  u.uGroundCol.value.set(look.ground);
  u.uSunCol.value.set(look.sunDiscColor || look.sunColor).multiplyScalar(look.isNight ? 0.35 : 1);
  u.uSunDisc.value = look.isNight ? 0 : look.sunDisc;
  u.uSunGlow.value = look.isNight ? 0.25 : look.sunGlow;
  u.uSunVis.value = look.sunVis;
  u.uMoonCol.value.set(look.moonColor).multiplyScalar(look.moonBright);
  u.uMoonDisc.value = look.isNight ? look.moonDisc : 0;
  u.uStars.value = look.stars;
  u.uMilky.value = look.milky;
  u.uCloudLit.value.set(look.cloudLit);
  u.uCloudDark.value.set(look.cloudDark);
  u.uCloudCover.value = look.cloudCover;
  u.uCloudSharp.value = look.cloudSharp;
  u.uCloudScale.value = look.cloudScale;
  u.uCloudWind.value.set(look.wind[0] * 0.0012, look.wind[1] * 0.0012);
  u.uSkyFog.value.set(look.fogColor);
  u.uHaze.value = look.haze;
  u.uGlowCol.value.set(look.glowColor);
  u.uGlowAmt.value = look.glowAmount;
  u.uGlowSpread.value = look.glowSpread;
  u.uFlash.value = 0;
}

/**
 * Renders the sky (+ emissive accent cards) into a prefiltered environment map.
 * accents: [{ azimuth (deg, 0 = -Z, +90 = -X), elevation (deg), width, height, color, intensity }]
 * Returns the WebGLRenderTarget (caller disposes) or null without a renderer.
 */
export function buildEnvironmentMap(renderer, skyUniforms, accents = []) {
  if (!renderer) return null;
  const envScene = new THREE.Scene();
  const uniforms = { ...skyUniforms, uDetail: { value: 0 }, uFlash: { value: 0 }, uSkyTime: { value: 17.3 } };
  const dome = createSkyDome(uniforms);
  envScene.add(dome);
  const trash = [dome.geometry, dome.material];
  for (const a of accents) {
    const g = new THREE.PlaneGeometry(a.width || 12, a.height || 3);
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(a.color).multiplyScalar(a.intensity ?? 2), side: THREE.DoubleSide, fog: false, toneMapped: false });
    const p = new THREE.Mesh(g, m);
    const az = THREE.MathUtils.degToRad(a.azimuth || 0), el = THREE.MathUtils.degToRad(a.elevation || 2);
    const r = 40;
    p.position.set(-Math.sin(az) * Math.cos(el) * r, Math.sin(el) * r, -Math.cos(az) * Math.cos(el) * r);
    p.lookAt(0, p.position.y, 0);
    envScene.add(p);
    trash.push(g, m);
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  let rt = null;
  try {
    rt = pmrem.fromScene(envScene, 0.015, 0.1, 100);
  } catch (err) {
    console.warn('[environment] PMREM generation failed', err);
  }
  pmrem.dispose();
  for (const t of trash) t.dispose();
  return rt;
}

/** Converts (azimuth, elevation) in degrees to a unit vector. azimuth 0 = -Z (north), 90 = -X. */
export function dirFromAngles(azDeg, elDeg, out = new THREE.Vector3()) {
  const az = THREE.MathUtils.degToRad(azDeg), el = THREE.MathUtils.degToRad(elDeg);
  return out.set(-Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
}

// =====================================================================================
// Atmosphere: height fog + sun/moon in-scatter for every built-in material
// =====================================================================================
// three's FogExp2 is a flat, depth-based fog in one colour. installAtmosphereChunks()
// swaps the fog chunks so built-in materials get (a) radial distance instead of view
// depth (no fog shift when turning), (b) exponential height falloff (valleys and
// streets hold the haze, roofs and masts cut through it: aerial perspective) and
// (c) forward in-scatter that warms the fog toward the sun. Density at eye height is
// unchanged, so existing per-mission fog tuning still holds. The extra uniforms are
// plain {x,y,z,w} objects shared by reference (UniformsUtils.clone only deep-copies
// three's math types), so one update reaches every material without per-material work.
// Custom ShaderMaterials that include the fog chunks without these uniforms read zeros,
// which falls back exactly to the classic fog.
export const ATMOS = {
  height: { x: 0, y: 0, z: 0.25, w: 1.6 },  // falloff per metre, base height, min/max height term
  sun: { x: 0, y: 1, z: 0, w: 0 },          // direction toward sun/moon, in-scatter strength
  sunCol: { x: 0, y: 0, z: 0 },             // in-scatter colour (linear)
};

let atmosInstalled = false;
export function installAtmosphereChunks() {
  if (atmosInstalled) return;
  atmosInstalled = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = '#ifdef USE_FOG\n\tvarying float vFogDepth;\n\tvarying vec3 vBmFogRel;\n#endif';
  C.fog_vertex = '#ifdef USE_FOG\n\tvFogDepth = - mvPosition.z;\n\tvBmFogRel = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;\n#endif';
  C.fog_pars_fragment = /* glsl */ `#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vBmFogRel;
	uniform vec4 bmFogH;
	uniform vec4 bmFogSun;
	uniform vec3 bmFogSunCol;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif`;
  C.fog_fragment = /* glsl */ `#ifdef USE_FOG
	float bmFogDist = length( vBmFogRel );
	if ( bmFogDist < 1e-4 ) bmFogDist = vFogDepth;
	#ifdef FOG_EXP2
		float bmFogHt = 1.0;
		if ( bmFogH.x > 0.0 ) {
			float bmFk = bmFogH.x * vBmFogRel.y;
			float bmFavg = abs( bmFk ) > 1e-3 ? ( 1.0 - exp( - bmFk ) ) / bmFk : 1.0 - 0.5 * bmFk;
			bmFogHt = clamp( exp( - bmFogH.x * max( cameraPosition.y - bmFogH.y, 0.0 ) ) * bmFavg, bmFogH.z, bmFogH.w );
		}
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * bmFogDist * bmFogDist * bmFogHt );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	#endif
	vec3 bmFogCol = fogColor;
	if ( bmFogSun.w > 0.0 ) {
		float bmMu = max( dot( vBmFogRel / max( bmFogDist, 1e-3 ), bmFogSun.xyz ), 0.0 );
		bmFogCol += bmFogSunCol * ( bmFogSun.w * ( 0.65 * bmMu * bmMu * bmMu * bmMu + 0.35 * pow( bmMu, 24.0 ) ) );
	}
	gl_FragColor.rgb = mix( gl_FragColor.rgb, bmFogCol, fogFactor );
#endif`;
  const add = (u) => {
    if (!u || !('fogColor' in u)) return;
    u.bmFogH = { value: ATMOS.height };
    u.bmFogSun = { value: ATMOS.sun };
    u.bmFogSunCol = { value: ATMOS.sunCol };
  };
  add(THREE.UniformsLib.fog);
  for (const k of Object.keys(THREE.ShaderLib)) add(THREE.ShaderLib[k]?.uniforms);
}

/**
 * Updates the shared atmosphere uniforms from a resolved look.
 * falloff: fog density halves every ln(2)/falloff metres above `base`.
 */
export function setAtmosphere({ falloff = 0, base = 0, minTerm = 0.25, sunDir = null, scatter = 0, sunColor = null } = {}) {
  ATMOS.height.x = falloff; ATMOS.height.y = base; ATMOS.height.z = minTerm; ATMOS.height.w = 1.6;
  if (sunDir) { ATMOS.sun.x = sunDir.x; ATMOS.sun.y = sunDir.y; ATMOS.sun.z = sunDir.z; }
  ATMOS.sun.w = scatter;
  if (sunColor) { ATMOS.sunCol.x = sunColor.r; ATMOS.sunCol.y = sunColor.g; ATMOS.sunCol.z = sunColor.b; }
}
