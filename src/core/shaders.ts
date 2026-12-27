import * as THREE from 'three';

/** Exact seamless loop duration in seconds. All motion uses integer harmonics of phase [0, 2*PI). */
export const LOOP_DURATION = 16.0;
export const TWO_PI = Math.PI * 2;

/**
 * Shared GLSL simplex noise and seamless-looping liquid-light displacement field.
 * Sampling 3D simplex noise along closed circular orbits in noise space guarantees
 * 100% mathematically seamless looping with continuous derivatives at phase = 0 / 2*PI.
 */
export const SHARED_WAVE_GLSL = /* glsl */ `
const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;

vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;

  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));

  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;

  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;

  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

// Seamless periodic 3D noise orbit
float loopNoise(vec3 p, float phase, float radius, float freq) {
  vec3 orbit = vec3(cos(phase), sin(phase), sin(phase * 2.0) * 0.45) * radius;
  return snoise(p * freq + orbit);
}

/**
 * Returns vec2(displacement, energyCrest) for a unit direction on the sphere.
 * displacement is normalized roughly to [-1, 1] range.
 * energyCrest is in [0, 1] highlighting wave peaks and luminous liquid ripples.
 */
vec2 coreWaveField(vec3 dir, float phase) {
  // Broad organic morphing lobes
  float n1 = loopNoise(dir, phase, 0.58, 1.45);
  float n2 = loopNoise(dir + vec3(3.1, -1.7, 2.4), phase * 2.0, 0.42, 2.65);
  float n3 = loopNoise(dir + vec3(-2.3, 4.2, -1.1), -phase * 3.0, 0.28, 4.35);

  // Smooth spherical harmonic ripples sweeping across the living surface
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  float lon = atan(dir.z, dir.x);

  float rippleA = sin(lat * 6.0 - phase * 2.0 + n1 * 2.4);
  float rippleB = sin(lon * 4.0 + lat * 3.0 + phase * 3.0 + n2 * 1.4);
  float breathe = sin(phase * 2.0) * 0.055 + sin(phase * 4.0) * 0.015;

  float disp = n1 * 0.52 + n2 * 0.26 + n3 * 0.11 + rippleA * 0.10 + rippleB * 0.07 + breathe;

  // Crest highlights where ripples and lobes converge
  float ridge = smoothstep(0.08, 0.72, n1 * 0.5 + n2 * 0.35 + rippleA * 0.3 + 0.15);
  float shimmer = 0.5 + 0.5 * sin(lat * 10.0 + n2 * 3.2 - phase * 4.0);
  float crest = clamp(ridge * 0.72 + shimmer * 0.28, 0.0, 1.0);

  return vec2(disp, crest);
}

// Builds an orthonormal tangent basis around a unit normal direction
void buildTangentBasis(vec3 n, out vec3 t, out vec3 b) {
  vec3 up = abs(n.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  t = normalize(cross(up, n));
  b = cross(n, t);
}

// Displaced surface position and finite-difference normal for lighting / Fresnel
void evalCoreSurface(
  vec3 unitDir,
  float phase,
  float baseRadius,
  float amp,
  out vec3 pos,
  out vec3 norm,
  out float crest
) {
  vec2 c = coreWaveField(unitDir, phase);
  float r = baseRadius + c.x * amp;
  pos = unitDir * r;
  crest = c.y;

  float eps = 0.025;
  vec3 t, b;
  buildTangentBasis(unitDir, t, b);
  vec3 d1 = normalize(unitDir + t * eps);
  vec3 d2 = normalize(unitDir + b * eps);
  vec3 p1 = d1 * (baseRadius + coreWaveField(d1, phase).x * amp);
  vec3 p2 = d2 * (baseRadius + coreWaveField(d2, phase).x * amp);
  norm = normalize(cross(p1 - pos, p2 - pos));
  if (dot(norm, unitDir) < 0.0) {
    norm = -norm;
  }
}
`;

/**
 * Generates a velvety, zero-banding procedural radial glow texture for volumetric core halos.
 */
export function createSoftGlowTexture(
  size = 512,
  stops: Array<[number, string]> = [
    [0.0, 'rgba(255, 255, 255, 1.0)'],
    [0.12, 'rgba(232, 250, 255, 0.85)'],
    [0.28, 'rgba(155, 232, 255, 0.42)'],
    [0.52, 'rgba(65, 185, 230, 0.14)'],
    [0.78, 'rgba(20, 105, 160, 0.03)'],
    [1.0, 'rgba(0, 0, 0, 0.0)'],
  ]
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  for (const [offset, color] of stops) {
    grad.addColorStop(offset, color);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a delicate horizontal anamorphic optical streak texture for macro lens glow.
 */
export function createStreakTexture(width = 512, height = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width * 0.5, height * 0.5);
  ctx.scale(1.0, height / width);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, width * 0.5);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
  grad.addColorStop(0.14, 'rgba(205, 246, 255, 0.42)');
  grad.addColorStop(0.38, 'rgba(105, 215, 245, 0.10)');
  grad.addColorStop(0.75, 'rgba(30, 120, 175, 0.015)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, width * 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Deterministic PRNG for repeatable organic geometry layouts. */
export function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
