// Ambient airborne particles around the camera (owned by G4): dust motes, blowing sand,
// drifting embers. One static instanced draw; positions wrap inside a box that follows
// the camera entirely in the vertex shader, so the CPU cost is a few uniform writes.
import * as THREE from 'three';

const VERT = /* glsl */`
uniform float uTime;
uniform vec3 uBox;
uniform vec3 uDrift;
uniform float uTurb;
uniform float uSize;
uniform float uStretch;
uniform vec4 uColor;
uniform vec3 uAmbient;
uniform float uAdd;
uniform float uFlicker;
uniform float uCount;
attribute vec4 aSeed;
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_vertex>
void main() {
  if (float(gl_InstanceID) >= uCount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float sp = 0.6 + 0.8 * aSeed.w;
  vec3 p = aSeed.xyz * uBox + uDrift * uTime * sp;
  p += uTurb * vec3(sin(uTime * 0.7 + aSeed.w * 40.0), 0.6 * sin(uTime * 0.9 + aSeed.x * 31.0), cos(uTime * 0.6 + aSeed.y * 27.0));
  vec3 local = mod(p - cameraPosition + 0.5 * uBox, uBox) - 0.5 * uBox;
  vec3 wp = cameraPosition + local;
  vec3 q = abs(local) / uBox;
  float edge = 1.0 - smoothstep(0.36, 0.5, max(max(q.x, q.y), q.z));
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  float size = uSize * (0.55 + 0.9 * fract(aSeed.w * 7.31));
  vec2 c = position.xy;
  vec2 d = (viewMatrix * vec4(uDrift, 0.0)).xy;
  float dl = length(d);
  vec2 ax = dl > 1e-4 ? d / dl : vec2(1.0, 0.0);
  vec2 ay = vec2(-ax.y, ax.x);
  vec2 off = ax * c.x * size * (1.0 + uStretch) + ay * c.y * size;
  mv.xy += off;
  float depth = -mv.z;
  float near = smoothstep(0.25, 1.2, depth);
  float flick = 1.0 - uFlicker + uFlicker * (0.5 + 0.5 * sin(uTime * (5.0 + 9.0 * aSeed.w) + aSeed.x * 60.0));
  vec4 col = uColor;
  col.a *= edge * near * flick;
  col.rgb *= mix(uAmbient, vec3(1.0), uAdd);
  vColor = col;
  vUv = c + 0.5;
  vec4 mvPosition = mv;
  gl_Position = projectionMatrix * mv;
  #include <fog_vertex>
}
`;

const FRAG = /* glsl */`
uniform float uAdd;
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_fragment>
void main() {
  vec2 d = vUv - 0.5;
  float r2 = dot(d, d) * 4.0;
  float a = exp(-r2 * 3.5) * vColor.a;
  if (a < 0.002) discard;
  vec3 rgb = vColor.rgb;
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float f = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float f = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  rgb = mix(rgb, fogColor, f * (1.0 - uAdd));
  a *= 1.0 - f * uAdd;
#endif
  gl_FragColor = vec4(rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a * (1.0 - uAdd));
}
`;

export const AMBIENT_PRESETS = {
  none: { count: 0 },
  motes: { count: 90, box: [14, 7, 14], drift: [0.12, 0.03, 0.05], turb: 0.35, size: 0.022, stretch: 0, color: [0.95, 0.9, 0.8, 0.32], add: 0, flicker: 0 },
  fogMotes: { count: 160, box: [16, 8, 16], drift: [0.15, 0.02, 0.06], turb: 0.4, size: 0.03, stretch: 0, color: [0.9, 0.88, 0.85, 0.22], add: 0, flicker: 0 },
  sandstorm: { count: 700, box: [28, 10, 28], drift: [7.5, -0.3, 2.6], turb: 0.7, size: 0.05, stretch: 5, color: [0.8, 0.62, 0.4, 0.38], add: 0, flicker: 0 },
  embers: { count: 70, box: [22, 10, 22], drift: [0.35, 0.65, 0.12], turb: 0.7, size: 0.035, stretch: 0.6, color: [3.2, 1.25, 0.32, 0.9], add: 1, flicker: 0.55 },
  snowGlitter: { count: 60, box: [12, 6, 12], drift: [0.2, -0.15, 0.1], turb: 0.3, size: 0.012, stretch: 0, color: [1.6, 1.7, 1.9, 0.5], add: 1, flicker: 0.8 },
};

export class AmbientParticles {
  constructor(max = 900) {
    this.max = max;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const seeds = new Float32Array(max * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.instanceCount = max;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.uniforms = {
      uTime: { value: 0 }, uBox: { value: new THREE.Vector3(14, 7, 14) }, uDrift: { value: new THREE.Vector3() },
      uTurb: { value: 0.3 }, uSize: { value: 0.02 }, uStretch: { value: 0 }, uColor: { value: new THREE.Vector4(1, 1, 1, 0.3) },
      uAmbient: { value: new THREE.Color(0.5, 0.5, 0.5) }, uAdd: { value: 0 }, uFlicker: { value: 0 }, uCount: { value: 0 },
      fogColor: { value: new THREE.Color() }, fogNear: { value: 1 }, fogFar: { value: 2000 }, fogDensity: { value: 0.00025 },
    };
    this.material = new THREE.ShaderMaterial({
      name: 'vfx_ambient', uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, fog: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = 'vfx_ambient';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    this.mesh.matrixAutoUpdate = false;
    this.geometry = geo;
    this.mesh.visible = false;
  }

  setPreset(preset, qualityScale) {
    const u = this.uniforms;
    const count = Math.min(this.max, Math.round((preset?.count || 0) * qualityScale));
    u.uCount.value = count;
    this.mesh.visible = count > 0;
    if (!count) return;
    u.uBox.value.set(...preset.box);
    u.uDrift.value.set(...preset.drift);
    u.uTurb.value = preset.turb; u.uSize.value = preset.size; u.uStretch.value = preset.stretch;
    u.uColor.value.set(...preset.color); u.uAdd.value = preset.add; u.uFlicker.value = preset.flicker;
    this.geometry.instanceCount = count;
  }

  dispose() { this.geometry.dispose(); this.material.dispose(); }
}
