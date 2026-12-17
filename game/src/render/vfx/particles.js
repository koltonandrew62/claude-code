// GPU particle pool (owned by G4).
// A ring buffer of instanced quads whose whole life is evaluated in the vertex shader:
// spawn writes ~28 floats once, and from then on the CPU never touches the particle.
// Motion is analytic (velocity, linear drag, gravity/buoyancy, wind) so nothing is
// simulated per frame and there are zero per-frame allocations.
//
// Blending is premultiplied alpha (ONE, ONE_MINUS_SRC_ALPHA). The "glow" pool writes
// alpha = 0, which turns the same equation into pure additive light for fire/sparks.
//
// Render modes per particle: 0 = camera billboard, 1 = ground-aligned (ripples, rings),
// 2 = velocity-stretched streak (sparks, tracers, droplets, splinters).
import * as THREE from 'three';

const VERT = /* glsl */`
uniform float uTime;
uniform float uClear;
uniform vec3 uWind;
uniform float uPxScale;
uniform vec3 uAmbient;
uniform vec4 uHotPos[2];
uniform vec3 uHotCol[2];

attribute vec4 aP;   // xyz spawn position, w spawn time
attribute vec4 aV;   // xyz initial velocity, w life
attribute vec4 aS;   // size start, size end, rotation, spin
attribute vec4 aC0;  // colour/alpha at birth (linear, HDR allowed)
attribute vec4 aC1;  // colour/alpha at death
attribute vec4 aF;   // drag, gravity scale (negative = buoyant), tile, mode
attribute vec4 aG;   // stretch seconds, wind response, fade-in fraction, floor height

varying vec2 vUv;
varying vec2 vTile;
varying vec4 vColor;
varying float vShade;
#include <fog_pars_vertex>

void main() {
  float age = uTime - aP.w;
  float life = max(aV.w, 1e-4);
  float t = age / life;
  if (age < 0.0 || t >= 1.0 || aP.w < uClear) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // analytic motion: dv/dt = g + k * (wind - v)
  float k = aF.x;
  vec3 g = vec3(0.0, -9.81 * aF.y, 0.0);
  vec3 pos; vec3 vel;
  if (k < 0.02) {
    vec3 acc = g + uWind * aG.y * 0.3;
    pos = aP.xyz + aV.xyz * age + 0.5 * acc * age * age;
    vel = aV.xyz + acc * age;
  } else {
    vec3 term = g / k + uWind * aG.y;
    float e = exp(-k * age);
    vel = term + (aV.xyz - term) * e;
    pos = aP.xyz + term * age + (aV.xyz - term) * (1.0 - e) / k;
  }
  if (pos.y < aG.w) { pos.y = aG.w; vel = vec3(vel.x * 0.15, 0.0, vel.z * 0.15); }

  float te = 1.0 - (1.0 - t) * (1.0 - t);
  float size = mix(aS.x, aS.y, te);
  float ang = aS.z + aS.w * age;
  float mode = aF.w;
  vec2 corner = position.xy;
  vUv = corner + 0.5;
  vShade = 0.5;
  float alphaMul = 1.0;
  vec4 mv;

  if (mode < 0.5) {
    float c = cos(ang), s = sin(ang);
    vec2 rc = vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y);
    mv = modelViewMatrix * vec4(pos, 1.0);
    // pull big sprites toward the camera so they do not slice hard into walls/ground
    mv.z = min(mv.z + size * 0.32, -0.04);
    mv.xy += rc * size;
    vShade = rc.y + 0.5;
  } else if (mode < 1.5) {
    float c = cos(ang), s = sin(ang);
    vec2 rc = vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y) * size;
    mv = modelViewMatrix * vec4(pos + vec3(rc.x, 0.015, rc.y), 1.0);
  } else {
    vec3 A = (modelViewMatrix * vec4(pos, 1.0)).xyz;
    float spd = length(vel);
    vec3 dirW = spd > 1e-4 ? vel / spd : vec3(0.0, 1.0, 0.0);
    vec3 D = normalize((modelViewMatrix * vec4(dirW, 0.0)).xyz);
    float travelled = length(pos - aP.xyz);
    float len = min(spd * aG.x, travelled) + size;
    vec3 B = A - D * len;
    vec3 side = cross(D, A);
    float sl = length(side);
    side = sl > 1e-6 ? side / sl : vec3(1.0, 0.0, 0.0);
    // keep thin streaks at least ~1.5 px wide; conserve energy by fading instead
    float w = max(size, -A.z * uPxScale * 1.5);
    alphaMul = pow(size / w, 0.6);
    mv = vec4(mix(B, A, corner.y + 0.5) + side * (corner.x * w), 1.0);
  }

  float depth = -mv.z;
  float nearFade = mode > 1.5 ? clamp((depth - 0.25) / 0.6, 0.0, 1.0)
                              : clamp((depth - 0.08) / max(size * 0.9, 0.05), 0.0, 1.0);

  vec4 col = mix(aC0, aC1, t);
  // aG.z: fade-in fraction; negative = same fade-in but no automatic fade-out (tracers)
  float fi = smoothstep(0.0, max(abs(aG.z), 1e-3), t);
  float fo = aG.z < 0.0 ? 1.0 - smoothstep(0.92, 1.0, t) : 1.0 - smoothstep(0.55, 1.0, t);
  col.a *= fi * fo * nearFade * alphaMul;

#ifndef ADDITIVE
  vec3 L = uAmbient;
  for (int i = 0; i < 2; i++) {
    vec3 dl = uHotPos[i].xyz - pos;
    L += uHotCol[i] * (uHotPos[i].w / (1.0 + dot(dl, dl)));
  }
  col.rgb *= L;
#endif

  vColor = col;
  float tile = aF.z;
  vTile = vec2(mod(tile, 4.0), 3.0 - floor(tile / 4.0 + 0.001));
  vec4 mvPosition = mv;
  gl_Position = projectionMatrix * mv;
  #include <fog_vertex>
}
`;

const FRAG = /* glsl */`
uniform sampler2D uMap;
varying vec2 vUv;
varying vec2 vTile;
varying vec4 vColor;
varying float vShade;
#include <fog_pars_fragment>

void main() {
  vec2 uv = (vTile + clamp(vUv, 0.0, 1.0)) * 0.25;
  vec4 tex = texture2D(uMap, uv);
  float a = tex.a * vColor.a;
  if (a < 0.0015) discard;
  vec3 rgb = vColor.rgb * tex.rgb;
  float fogF = 0.0;
#ifdef USE_FOG
  #ifdef FOG_EXP2
    fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    fogF = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
#endif
#ifdef ADDITIVE
  rgb *= 1.0 - fogF * 0.9;
#else
  rgb *= mix(0.7, 1.12, vShade);
  #ifdef USE_FOG
    rgb = mix(rgb, fogColor, fogF);
  #endif
#endif
  // tone-map/encode the straight colour, then premultiply (correct when drawing to screen)
  gl_FragColor = vec4(rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
#ifdef ADDITIVE
  gl_FragColor = vec4(gl_FragColor.rgb * a, 0.0);
#else
  gl_FragColor = vec4(gl_FragColor.rgb * a, a);
#endif
}
`;

/** Shared uniforms (one object reused by every pool so frame updates are a single write). */
export function createParticleUniforms(texture) {
  return {
    uMap: { value: texture },
    uTime: { value: 0 },
    uClear: { value: -1 },
    uWind: { value: new THREE.Vector3(0.5, 0, 0.2) },
    uPxScale: { value: 0.0015 },
    uAmbient: { value: new THREE.Color(0.5, 0.5, 0.5) },
    uHotPos: { value: [new THREE.Vector4(0, -1000, 0, 0), new THREE.Vector4(0, -1000, 0, 0)] },
    uHotCol: { value: [new THREE.Color(1, 0.5, 0.2), new THREE.Color(1, 0.5, 0.2)] },
    fogColor: { value: new THREE.Color(0xffffff) },
    fogNear: { value: 1 },
    fogFar: { value: 2000 },
    fogDensity: { value: 0.00025 },
  };
}

const NAMES = ['aP', 'aV', 'aS', 'aC0', 'aC1', 'aF', 'aG'];

export class ParticlePool {
  /**
   * @param {object} o
   * @param {number} o.capacity
   * @param {object} o.uniforms  shared uniforms from createParticleUniforms
   * @param {boolean} o.additive
   * @param {number} o.renderOrder
   */
  constructor({ capacity, uniforms, additive, renderOrder = 10, name = 'particles' }) {
    this.capacity = capacity;
    this.head = 0;
    this.dirtyMin = Infinity;
    this.dirtyMax = -1;
    this.highWater = 0;
    this.now = 0; // clock used for spawn times (set by the system every frame)

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.arrays = {};
    this.attrs = [];
    for (const n of NAMES) {
      const arr = new Float32Array(capacity * 4);
      const a = new THREE.InstancedBufferAttribute(arr, 4);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(n, a);
      this.arrays[n] = arr;
      this.attrs.push(a);
    }
    for (let i = 0; i < capacity; i++) { this.arrays.aP[i * 4 + 3] = -1e9; this.arrays.aV[i * 4 + 3] = 1; }
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      name,
      uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: additive ? { ADDITIVE: '' } : {},
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.matrixAutoUpdate = false;

    // emission template: set fields, then call emit(). Fields persist between emits.
    this.p = {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 1, delay: 0,
      size0: 0.1, size1: 0.1, rot: 0, spin: 0,
      r0: 1, g0: 1, b0: 1, a0: 1, r1: 1, g1: 1, b1: 1, a1: 0,
      drag: 0, grav: 0, tile: 0, mode: 0, stretch: 0, wind: 0, fadeIn: 0.05, fadeOut: true, floor: -1e5,
    };
  }

  /** Reset the template to defaults (keeps the object). */
  begin() {
    const p = this.p;
    p.vx = p.vy = p.vz = 0; p.life = 1; p.delay = 0; p.size0 = p.size1 = 0.1; p.rot = 0; p.spin = 0;
    p.r0 = p.g0 = p.b0 = p.a0 = 1; p.r1 = p.g1 = p.b1 = 1; p.a1 = 0;
    p.drag = 0; p.grav = 0; p.tile = 0; p.mode = 0; p.stretch = 0; p.wind = 0; p.fadeIn = 0.05; p.fadeOut = true; p.floor = -1e5;
    return p;
  }

  emit() {
    const p = this.p;
    const i = this.head;
    this.head = (i + 1) % this.capacity;
    const o = i * 4;
    const A = this.arrays;
    A.aP[o] = p.x; A.aP[o + 1] = p.y; A.aP[o + 2] = p.z; A.aP[o + 3] = this.now + p.delay;
    A.aV[o] = p.vx; A.aV[o + 1] = p.vy; A.aV[o + 2] = p.vz; A.aV[o + 3] = p.life;
    A.aS[o] = p.size0; A.aS[o + 1] = p.size1; A.aS[o + 2] = p.rot; A.aS[o + 3] = p.spin;
    A.aC0[o] = p.r0; A.aC0[o + 1] = p.g0; A.aC0[o + 2] = p.b0; A.aC0[o + 3] = p.a0;
    A.aC1[o] = p.r1; A.aC1[o + 1] = p.g1; A.aC1[o + 2] = p.b1; A.aC1[o + 3] = p.a1;
    A.aF[o] = p.drag; A.aF[o + 1] = p.grav; A.aF[o + 2] = p.tile; A.aF[o + 3] = p.mode;
    A.aG[o] = p.stretch; A.aG[o + 1] = p.wind; A.aG[o + 2] = p.fadeOut ? p.fadeIn : -Math.max(p.fadeIn, 1e-4); A.aG[o + 3] = p.floor;
    if (i < this.dirtyMin) this.dirtyMin = i;
    if (i > this.dirtyMax) this.dirtyMax = i;
    if (i + 1 > this.highWater) this.highWater = i + 1;
  }

  /** Upload only the slots written since the last flush. */
  flush() {
    if (this.dirtyMax < 0) return;
    const start = this.dirtyMin * 4, count = (this.dirtyMax - this.dirtyMin + 1) * 4;
    for (const a of this.attrs) { a.clearUpdateRanges(); a.addUpdateRange(start, count); a.needsUpdate = true; }
    this.geometry.instanceCount = this.highWater;
    this.dirtyMin = Infinity; this.dirtyMax = -1;
  }

  /** Drop everything (mission change). Old slots are hidden by the shared uClear uniform. */
  reset() {
    this.head = 0;
    this.highWater = 0;
    this.geometry.instanceCount = 0;
  }

  dispose() { this.geometry.dispose(); this.material.dispose(); }
}
