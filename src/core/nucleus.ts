import * as THREE from 'three';
import {
  SHARED_WAVE_GLSL,
  createSeededRandom,
  createSoftGlowTexture,
  createStreakTexture,
} from './shaders';

export interface AudioReactiveState {
  speakLevel: number;
  speakBass: number;
  speakTreble: number;
  listenLevel: number;
}

export const ZERO_AUDIO: AudioReactiveState = {
  speakLevel: 0,
  speakBass: 0,
  speakTreble: 0,
  listenLevel: 0,
};

export interface CoreComponent {
  group: THREE.Group;
  update: (
    phase: number,
    pixelRatio: number,
    audio?: AudioReactiveState,
    standby?: boolean | number,
    ringSpeedScale?: number
  ) => void;
  dispose: () => void;
}

export function createNucleus(): CoreComponent {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  // 1. Inner incandescent pinpoint pure-white nucleus sphere (70% smaller radius)
  const innerGeo = new THREE.IcosahedronGeometry(0.126, 4);
  geometries.push(innerGeo);

  const innerMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uSpeak: { value: 0 },
      uBass: { value: 0 },
      uListen: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uBass;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vNoise;

      void main() {
        vec3 unitDir = normalize(position);
        vUnitDir = unitDir;
        float isLive = 1.0 - uStandby;
        float n = loopNoise(unitDir, uPhase * 2.0, 0.55, 2.2);
        float pulse = sin(uPhase * 2.0) * 0.008 + sin(uPhase * 4.0) * 0.003;
        float audioBoost = uSpeak * 0.022 + uBass * 0.028 + uListen * 0.006;
        float r = 0.126 + (n * (0.013 + uSpeak * 0.016) + pulse + audioBoost) * isLive;
        vec3 displaced = unitDir * r;
        vNoise = n * isLive;

        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vNormal = normalize(normalMatrix * unitDir);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vNoise;

      void main() {
        float ndotv = max(0.0, dot(normalize(vNormal), normalize(vViewDir)));
        float coreHeat = pow(ndotv, 0.65);
        float plasma = loopNoise(vUnitDir + vec3(1.2, -0.8, 0.5), -uPhase * 2.0, 0.5, 4.2);
        float caustic = smoothstep(0.1, 0.85, 0.5 + 0.5 * plasma + vNoise * 0.35);

        vec3 cyanEdge = mix(vec3(0.58, 0.92, 1.0), vec3(0.75, 0.96, 1.0), uSpeak * 0.6 + uListen * 0.25);
        vec3 iceWhite = vec3(0.92, 0.985, 1.0);
        vec3 pureWhite = vec3(1.0, 1.0, 1.0);

        vec3 col = mix(cyanEdge, iceWhite, smoothstep(0.0, 0.55, coreHeat));
        col = mix(col, pureWhite, smoothstep(0.32, 0.9, coreHeat + caustic * 0.25 + uSpeak * 0.25));

        float breathe = 0.96 + 0.1 * sin(uPhase * 2.0);
        float intensity = (0.72 * breathe) * (1.0 + uSpeak * 0.45 + uListen * 0.12);

        vec3 standbyEdge = vec3(0.32, 0.37, 0.45);
        vec3 standbyCore = vec3(0.392, 0.455, 0.545); // #64748b
        vec3 standbyCol = mix(standbyEdge, standbyCore, smoothstep(0.0, 0.85, coreHeat)) * 0.9;

        vec3 finalCol = mix(col * intensity, standbyCol, uStandby);
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
    transparent: false,
    depthWrite: true,
  });
  materials.push(innerMat);

  const innerMesh = new THREE.Mesh(innerGeo, innerMat);
  innerMesh.renderOrder = 2;
  group.add(innerMesh);

  // 2. Compact pinpoint plasma corona shell (70% smaller)
  const coronaGeo = new THREE.IcosahedronGeometry(0.21, 4);
  geometries.push(coronaGeo);

  const coronaMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uSpeak: { value: 0 },
      uListen: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vDisp;

      void main() {
        vec3 unitDir = normalize(position);
        vUnitDir = unitDir;
        float isLive = 1.0 - uStandby;
        vec2 w = coreWaveField(unitDir, uPhase);
        vDisp = w.x * isLive;
        float r = 0.21 + (w.x * (0.032 + uSpeak * 0.028 + uListen * 0.008) + uSpeak * 0.025 + uListen * 0.006) * isLive;
        vec3 displaced = unitDir * r;

        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vNormal = normalize(normalMatrix * unitDir);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vDisp;

      void main() {
        float ndotv = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float fresnel = pow(1.0 - ndotv, 1.85);
        float centerSoft = smoothstep(0.0, 0.72, ndotv);

        float f1 = loopNoise(vUnitDir, uPhase * 2.0, 0.65, 3.6);
        float f2 = loopNoise(vUnitDir + vec3(-2.1, 3.4, 1.2), -uPhase * 3.0, 0.48, 6.2);
        // Sharp filamentary ridges where noise crosses zero
        float veinA = 1.0 - smoothstep(0.0, 0.24, abs(f1));
        float veinB = 1.0 - smoothstep(0.0, 0.2, abs(f2));
        float veins = clamp(veinA * 0.75 + veinB * 0.65, 0.0, 1.0);

        vec3 deepCyan = mix(vec3(0.24, 0.78, 0.98), vec3(0.36, 0.88, 1.0), uListen * 0.6);
        vec3 brightWhite = vec3(0.92, 0.98, 1.0);
        vec3 col = mix(deepCyan, brightWhite, veins * 0.75 + centerSoft * 0.35 + uSpeak * 0.22);

        float alpha = (fresnel * 0.25 + veins * 0.3 * (0.35 + 0.65 * centerSoft)) * (0.85 + 0.2 * sin(uPhase * 2.0 + vDisp * 3.0)) * (1.0 + uSpeak * 0.45 + uListen * 0.16);
        vec3 standbyCol = mix(vec3(0.32, 0.37, 0.45), vec3(0.392, 0.455, 0.545), veins * 0.6 + centerSoft * 0.4);
        float standbyAlpha = (fresnel * 0.26 + veins * 0.2) * 0.45;

        vec3 outCol = mix(col, standbyCol, uStandby);
        float outAlpha = mix(alpha, standbyAlpha, uStandby);
        gl_FragColor = vec4(outCol * outAlpha, outAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
  materials.push(coronaMat);

  const coronaMesh = new THREE.Mesh(coronaGeo, coronaMat);
  coronaMesh.renderOrder = 3;
  group.add(coronaMesh);

  // 3. Tight subtle energy veil around the pinpoint core (70% smaller)
  const veilGeo = new THREE.IcosahedronGeometry(0.35, 3);
  geometries.push(veilGeo);

  const veilMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;

      void main() {
        vec3 unitDir = normalize(position);
        vUnitDir = unitDir;
        vec2 w = coreWaveField(unitDir, uPhase);
        vec3 displaced = unitDir * (0.34 + w.x * 0.036 * (1.0 - uStandby));
        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vNormal = normalize(normalMatrix * unitDir);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;

      void main() {
        float ndotv = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float radialFalloff = pow(ndotv, 2.6);
        float w = loopNoise(vUnitDir, uPhase, 0.4, 2.4) * 0.5 + 0.5;
        vec3 col = mix(vec3(0.14, 0.58, 0.85), vec3(0.68, 0.93, 1.0), w);
        float intensity = radialFalloff * (0.05 + 0.03 * w);
        vec3 standbyCol = vec3(0.392, 0.455, 0.545);
        float standbyInt = radialFalloff * 0.04;
        gl_FragColor = vec4(mix(col * intensity, standbyCol * standbyInt, uStandby), mix(intensity, standbyInt, uStandby));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
  materials.push(veilMat);

  const veilMesh = new THREE.Mesh(veilGeo, veilMat);
  veilMesh.renderOrder = 1;
  group.add(veilMesh);

  // 4. Layered volumetric radial halo sprites (looks luminous even without multi-pass bloom)
  const coreGlowTex = createSoftGlowTexture(512, [
    [0.0, 'rgba(255, 255, 255, 1.0)'],
    [0.08, 'rgba(240, 252, 255, 0.92)'],
    [0.2, 'rgba(182, 240, 255, 0.54)'],
    [0.38, 'rgba(92, 202, 242, 0.22)'],
    [0.62, 'rgba(30, 128, 185, 0.06)'],
    [0.84, 'rgba(10, 52, 92, 0.012)'],
    [1.0, 'rgba(0, 0, 0, 0.0)'],
  ]);
  textures.push(coreGlowTex);

  const outerAuraTex = createSoftGlowTexture(512, [
    [0.0, 'rgba(180, 238, 255, 0.42)'],
    [0.22, 'rgba(90, 195, 235, 0.18)'],
    [0.5, 'rgba(34, 118, 170, 0.06)'],
    [0.78, 'rgba(12, 48, 80, 0.012)'],
    [1.0, 'rgba(0, 0, 0, 0.0)'],
  ]);
  textures.push(outerAuraTex);

  const streakTex = createStreakTexture(512, 128);
  textures.push(streakTex);

  const coreHaloMat = new THREE.SpriteMaterial({
    map: coreGlowTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(coreHaloMat);
  const coreHalo = new THREE.Sprite(coreHaloMat);
  coreHalo.scale.set(0.72, 0.72, 1);
  coreHalo.renderOrder = 4;
  group.add(coreHalo);

  const wideAuraMat = new THREE.SpriteMaterial({
    map: outerAuraTex,
    color: 0xaeeaff,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(wideAuraMat);
  const wideAura = new THREE.Sprite(wideAuraMat);
  wideAura.scale.set(1.65, 1.65, 1);
  wideAura.renderOrder = 0;
  group.add(wideAura);

  // Subtle pinpoint optical streak across the nucleus
  const streakMat = new THREE.SpriteMaterial({
    map: streakTex,
    color: 0xdff8ff,
    transparent: true,
    opacity: 0.08,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(streakMat);
  const streak = new THREE.Sprite(streakMat);
  streak.scale.set(1.9, 0.14, 1);
  streak.renderOrder = 5;
  group.add(streak);

  // 5. Internal fast-orbiting energy spark motes inside the nucleus cavity
  const rand = createSeededRandom(1087);
  const sparkCount = 160;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkSeed = new Float32Array(sparkCount * 3);
  const sparkOrbit = new Float32Array(sparkCount * 3);

  for (let i = 0; i < sparkCount; i++) {
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const r = 0.48 + rand() * 0.48;

    sparkPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
    sparkPos[i * 3 + 1] = Math.cos(phi) * r;
    sparkPos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;

    sparkOrbit[i * 3] = theta;
    sparkOrbit[i * 3 + 1] = phi;
    sparkOrbit[i * 3 + 2] = r;

    sparkSeed[i * 3] = 1 + Math.floor(rand() * 3); // integer harmonic angular speed
    sparkSeed[i * 3 + 1] = rand() * Math.PI * 2;
    sparkSeed[i * 3 + 2] = 0.55 + rand() * 1.1; // relative dot size
  }

  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.setAttribute('aOrbit', new THREE.BufferAttribute(sparkOrbit, 3));
  sparkGeo.setAttribute('aSeed', new THREE.BufferAttribute(sparkSeed, 3));
  geometries.push(sparkGeo);

  const sparkMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uPixelRatio: { value: 1 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uPhase;
      uniform float uPixelRatio;
      uniform float uStandby;
      attribute vec3 aOrbit;
      attribute vec3 aSeed;
      varying float vAlpha;
      varying float vTint;

      void main() {
        float isLive = 1.0 - uStandby;
        float dir = mod(aSeed.x, 2.0) < 0.5 ? 1.0 : -1.0;
        float theta = aOrbit.x + uPhase * aSeed.x * dir * isLive;
        float phi = aOrbit.y + sin(uPhase * 2.0 + aSeed.y) * 0.28 * isLive;
        float r = aOrbit.z * (1.0 + (-0.06 + 0.08 * sin(uPhase * 2.0 + aSeed.y)) * isLive);

        vec3 p = vec3(
          sin(phi) * cos(theta),
          cos(phi),
          sin(phi) * sin(theta)
        ) * r;

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float twinkle = mix(0.55 + 0.45 * sin(uPhase * 4.0 + aSeed.y * 3.0), 0.76, uStandby);
        vAlpha = twinkle * mix(0.85, 0.45, uStandby);
        vTint = fract(aSeed.y * 1.7);
        gl_PointSize = (18.0 * aSeed.z * twinkle) * uPixelRatio / max(1.0, -mvPos.z);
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
        float glow = exp(-d * d * 4.2);
        vec3 col = mix(vec3(0.75, 0.96, 1.0), vec3(1.0, 1.0, 1.0), vTint * 0.6 + glow * 0.4);
        vec3 standbyCol = mix(vec3(0.290, 0.333, 0.408), vec3(0.392, 0.455, 0.545), vTint * 0.6 + glow * 0.4);
        vec3 outCol = mix(col, standbyCol, uStandby);
        gl_FragColor = vec4(outCol * glow * vAlpha, glow * vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(sparkMat);

  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.renderOrder = 6;
  group.add(sparks);

  const activeHaloColor = new THREE.Color(0xffffff);
  const activeAuraColor = new THREE.Color(0xaeeaff);
  const activeStreakColor = new THREE.Color(0xdff8ff);
  const standbySilverColor = new THREE.Color(0x64748b);
  const standbySlateColor = new THREE.Color(0x4a5568);

  return {
    group,
    update(phase: number, pixelRatio: number, audio: AudioReactiveState = ZERO_AUDIO, standby: boolean | number = false) {
      const sb = typeof standby === 'number' ? Math.min(1, Math.max(0, standby)) : standby ? 1.0 : 0.0;
      const live = 1.0 - sb;
      const speak = audio.speakLevel * live;
      const bass = audio.speakBass * live;
      const listen = audio.listenLevel * live;

      innerMat.uniforms.uPhase.value = phase;
      innerMat.uniforms.uSpeak.value = speak;
      innerMat.uniforms.uBass.value = bass;
      innerMat.uniforms.uListen.value = listen;
      innerMat.uniforms.uStandby.value = sb;

      coronaMat.uniforms.uPhase.value = phase;
      coronaMat.uniforms.uSpeak.value = speak;
      coronaMat.uniforms.uListen.value = listen;
      coronaMat.uniforms.uStandby.value = sb;

      veilMat.uniforms.uPhase.value = phase;
      veilMat.uniforms.uStandby.value = sb;
      sparkMat.uniforms.uPhase.value = phase;
      sparkMat.uniforms.uPixelRatio.value = pixelRatio;
      sparkMat.uniforms.uStandby.value = sb;

      const breathe = 1.0 + (Math.sin(phase * 2.0) * 0.045 + Math.sin(phase * 4.0) * 0.012) * live;
      const audioHalo = 1.0 + speak * 0.22 + bass * 0.26 + listen * 0.06;
      const haloBase = THREE.MathUtils.lerp(0.72, 0.68, sb);
      coreHalo.scale.set(haloBase * breathe * audioHalo, haloBase * breathe * audioHalo, 1);
      coreHaloMat.color.lerpColors(activeHaloColor, standbySilverColor, sb);
      coreHaloMat.opacity = Math.min(0.78, THREE.MathUtils.lerp(0.34 + speak * 0.14 + listen * 0.04, 0.26, sb));

      const auraBase = THREE.MathUtils.lerp(1.65, 1.5, sb);
      const auraScale = auraBase * (1.0 + (-0.03 + 0.04 * Math.sin(phase)) * live) * (1.0 + speak * 0.14 + bass * 0.16 + listen * 0.04);
      wideAura.scale.set(auraScale, auraScale, 1);
      wideAuraMat.color.lerpColors(activeAuraColor, standbySlateColor, sb);
      wideAuraMat.opacity = Math.min(0.55, THREE.MathUtils.lerp(0.2 + speak * 0.12 + listen * 0.04, 0.16, sb));

      const streakW = THREE.MathUtils.lerp(1.9 * (0.92 + 0.08 * Math.cos(phase * 2.0)) * (1.0 + speak * 0.16 + bass * 0.14), 1.6, sb);
      const streakH = THREE.MathUtils.lerp(0.14 * breathe * (1.0 + speak * 0.3), 0.1, sb);
      streak.scale.set(streakW, streakH, 1);
      streakMat.color.lerpColors(activeStreakColor, standbySilverColor, sb);
      streakMat.opacity = THREE.MathUtils.lerp(0.08 + 0.025 * Math.sin(phase * 2.0) + speak * 0.1, 0.028, sb);
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    },
  };
}
