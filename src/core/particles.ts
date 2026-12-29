import * as THREE from 'three';
import { createSeededRandom } from './shaders';
import { ZERO_AUDIO, type AudioReactiveState, type CoreComponent } from './nucleus';

/**
 * Generates two strata of tiny floating light particles orbiting seamlessly in
 * pitch-black space with subtle macro depth-of-field bokeh softening.
 */
export function createFloatingParticles(): CoreComponent {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const rand = createSeededRandom(31415);

  // 1. Inner orbital light motes drifting around the holographic sphere
  const innerCount = 480;
  const innerPos = new Float32Array(innerCount * 3);
  const innerOrbit = new Float32Array(innerCount * 4); // radius, baseAngle, inclX, inclZ
  const innerSeed = new Float32Array(innerCount * 4); // speedHarmonic, verticalPhase, size, tint

  for (let i = 0; i < innerCount; i++) {
    const radius = 1.9 + Math.pow(rand(), 1.3) * 2.1;
    const angle = rand() * Math.PI * 2;
    const inclX = (rand() - 0.5) * Math.PI * 0.9;
    const inclZ = (rand() - 0.5) * Math.PI * 0.9;
    const speed = (rand() < 0.5 ? 1 : -1) * (1 + (rand() < 0.35 ? 1 : 0));

    innerPos[i * 3] = Math.cos(angle) * radius;
    innerPos[i * 3 + 1] = 0;
    innerPos[i * 3 + 2] = Math.sin(angle) * radius;

    innerOrbit[i * 4] = radius;
    innerOrbit[i * 4 + 1] = angle;
    innerOrbit[i * 4 + 2] = inclX;
    innerOrbit[i * 4 + 3] = inclZ;

    innerSeed[i * 4] = speed;
    innerSeed[i * 4 + 1] = rand() * Math.PI * 2;
    innerSeed[i * 4 + 2] = 0.55 + Math.pow(rand(), 1.8) * 1.45;
    innerSeed[i * 4 + 3] = rand();
  }

  const innerGeo = new THREE.BufferGeometry();
  innerGeo.setAttribute('position', new THREE.BufferAttribute(innerPos, 3));
  innerGeo.setAttribute('aOrbit', new THREE.BufferAttribute(innerOrbit, 4));
  innerGeo.setAttribute('aSeed', new THREE.BufferAttribute(innerSeed, 4));
  geometries.push(innerGeo);

  const innerMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uPixelRatio: { value: 1 },
      uSpeak: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uPhase;
      uniform float uPixelRatio;
      uniform float uSpeak;
      uniform float uStandby;
      attribute vec4 aOrbit;
      attribute vec4 aSeed;
      varying float vAlpha;
      varying float vTint;
      varying float vBlur;

      void main() {
        float isLive = 1.0 - uStandby;
        float r = aOrbit.x + sin(uPhase * 2.0 + aSeed.y) * 0.12 * isLive;
        float a = aOrbit.y + uPhase * aSeed.x * isLive;
        float bob = sin(uPhase * 2.0 + aSeed.y * 1.5) * 0.18 * isLive;

        vec3 p = vec3(cos(a) * r, bob, sin(a) * r);

        // Rotate by particle orbital plane inclination (x then z)
        float cx = cos(aOrbit.z);
        float sx = sin(aOrbit.z);
        p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);

        float cz = cos(aOrbit.w);
        float sz = sin(aOrbit.w);
        p = vec3(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float dist = -mvPos.z;
        float dof = clamp(abs(dist - 5.0) / 3.0, 0.0, 1.0);
        vBlur = dof;

        float twinkle = mix(0.45 + 0.55 * sin(uPhase * 2.0 + aSeed.y * 2.0), 0.78, uStandby);
        vAlpha = twinkle * (0.28 + 0.62 * (1.0 - dof * 0.48)) * (1.0 + uSpeak * 0.45) * mix(1.0, 0.45, uStandby);
        vTint = aSeed.w;

        float ptSize = (18.0 * aSeed.z * (1.0 + dof * 0.9) * (1.0 + uSpeak * 0.16)) * uPixelRatio / max(1.1, dist);
        gl_PointSize = clamp(ptSize, 1.0, 18.0 * uPixelRatio);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStandby;
      varying float vAlpha;
      varying float vTint;
      varying float vBlur;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;

        float sharpness = mix(5.5, 1.8, vBlur);
        float glow = exp(-d * d * sharpness);
        float disc = smoothstep(1.0, mix(0.25, 0.0, vBlur), d);
        float mask = mix(disc, glow, 0.65);

        vec3 cyan = vec3(0.62, 0.93, 1.0);
        vec3 white = vec3(1.0, 1.0, 1.0);
        vec3 col = mix(cyan, white, vTint * 0.6 + glow * 0.4);
        vec3 standbyCol = mix(vec3(0.290, 0.333, 0.408), vec3(0.392, 0.455, 0.545), vTint * 0.5 + glow * 0.5);

        vec3 outCol = mix(col, standbyCol, uStandby);
        float a = mask * vAlpha;
        gl_FragColor = vec4(outCol * a, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(innerMat);

  const innerPoints = new THREE.Points(innerGeo, innerMat);
  innerPoints.renderOrder = 12;
  group.add(innerPoints);

  // 2. Outer ambient macro bokeh & drifting star particles in pure OLED #000000 space
  const outerCount = 340;
  const outerPos = new Float32Array(outerCount * 3);
  const outerSeed = new Float32Array(outerCount * 4); // driftX, driftY, size, phaseSeed

  for (let i = 0; i < outerCount; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const isFarStar = i >= 160;
    const r = isFarStar ? 6.5 + rand() * 8.5 : 3.2 + rand() * 3.8;
    outerPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
    outerPos[i * 3 + 1] = Math.cos(phi) * r * (isFarStar ? 0.9 : 0.72);
    outerPos[i * 3 + 2] = isFarStar ? -Math.abs(Math.sin(phi) * Math.sin(theta) * r) - 1.5 : Math.sin(phi) * Math.sin(theta) * r;

    outerSeed[i * 4] = isFarStar ? (rand() - 0.5) * 0.12 : (rand() - 0.5) * 0.25;
    outerSeed[i * 4 + 1] = isFarStar ? (rand() - 0.5) * 0.1 : (rand() - 0.5) * 0.22;
    outerSeed[i * 4 + 2] = isFarStar ? 0.65 + rand() * 1.15 : 0.7 + Math.pow(rand(), 2.2) * 2.4;
    outerSeed[i * 4 + 3] = rand() * Math.PI * 2;
  }

  const outerGeo = new THREE.BufferGeometry();
  outerGeo.setAttribute('position', new THREE.BufferAttribute(outerPos, 3));
  outerGeo.setAttribute('aSeed', new THREE.BufferAttribute(outerSeed, 4));
  geometries.push(outerGeo);

  const outerMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uPixelRatio: { value: 1 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uPhase;
      uniform float uPixelRatio;
      uniform float uStandby;
      attribute vec4 aSeed;
      varying float vAlpha;
      varying float vTint;

      void main() {
        float isLive = 1.0 - uStandby;
        vec3 p = position;
        p.x += sin(uPhase + aSeed.w) * aSeed.x * isLive;
        p.y += cos(uPhase + aSeed.w * 1.3) * aSeed.y * isLive;
        p.z += sin(uPhase + aSeed.w * 0.7) * 0.14 * isLive;

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float dist = -mvPos.z;
        float twinkle = mix(0.4 + 0.6 * sin(uPhase * 2.0 + aSeed.w * 3.0), 0.7, uStandby);
        float nearFade = smoothstep(0.8, 2.2, dist);
        vAlpha = twinkle * nearFade * mix(0.34, 0.16, uStandby);
        vTint = fract(aSeed.w * 2.13);

        gl_PointSize = clamp((24.0 * aSeed.z) * uPixelRatio / max(1.2, dist), 1.5, 22.0 * uPixelRatio);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStandby;
      varying float vAlpha;
      varying float vTint;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;

        float bokeh = smoothstep(1.0, 0.12, d);
        float core = exp(-d * d * 2.4);
        float mask = mix(bokeh, core, 0.55);

        vec3 col = mix(vec3(0.55, 0.88, 1.0), vec3(0.95, 0.99, 1.0), vTint * 0.7);
        vec3 standbyCol = mix(vec3(0.290, 0.333, 0.408), vec3(0.392, 0.455, 0.545), vTint * 0.6);
        vec3 outCol = mix(col, standbyCol, uStandby);
        float a = mask * vAlpha;
        gl_FragColor = vec4(outCol * a, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(outerMat);

  const outerPoints = new THREE.Points(outerGeo, outerMat);
  outerPoints.renderOrder = 13;
  group.add(outerPoints);

  return {
    group,
    update(phase: number, pixelRatio: number, audio: AudioReactiveState = ZERO_AUDIO, standby: boolean | number = false) {
      const sb = typeof standby === 'number' ? Math.min(1, Math.max(0, standby)) : standby ? 1.0 : 0.0;
      const live = 1.0 - sb;
      innerMat.uniforms.uPhase.value = phase;
      innerMat.uniforms.uPixelRatio.value = pixelRatio;
      innerMat.uniforms.uSpeak.value = audio.speakLevel * live;
      innerMat.uniforms.uStandby.value = sb;
      outerMat.uniforms.uPhase.value = phase;
      outerMat.uniforms.uPixelRatio.value = pixelRatio;
      outerMat.uniforms.uStandby.value = sb;
      group.rotation.y = 0;
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
