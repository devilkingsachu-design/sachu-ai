import * as THREE from 'three';
import { SHARED_WAVE_GLSL, createSeededRandom } from './shaders';
import { ZERO_AUDIO, type AudioReactiveState, type CoreComponent } from './nucleus';

/**
 * Generates glowing cyan-white energy filaments gliding seamlessly around the
 * morphing holographic sphere, locked to the shared wave displacement field.
 */
export function createFilaments(): CoreComponent {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const rand = createSeededRandom(4242);

  // Primary sweeping volumetric ribbon-tubes hugging and weaving through the morphing shell
  const primaryCount = 14;
  for (let i = 0; i < primaryCount; i++) {
    const samples = 140;
    const points: THREE.Vector3[] = [];
    const p = 1 + (i % 3); // closed spherical Lissajous frequency p
    const q = 2 + Math.floor(i / 4); // closed spherical Lissajous frequency q
    const baseR = 1.18 + rand() * 0.56;
    const phaseOffset = rand() * Math.PI * 2;
    const waveAmp = 0.16 + rand() * 0.22;
    const tiltX = (rand() - 0.5) * Math.PI;
    const tiltY = (rand() - 0.5) * Math.PI;
    const tiltZ = (rand() - 0.5) * Math.PI;
    const euler = new THREE.Euler(tiltX, tiltY, tiltZ);

    for (let s = 0; s < samples; s++) {
      const t = (s / samples) * Math.PI * 2;
      const lat = Math.sin(t * p + phaseOffset) * (0.68 + rand() * 0.0) * (i % 2 === 0 ? 1.12 : 0.85);
      const lon = t * q;
      const rVar = baseR + Math.sin(t * (p + 2) + phaseOffset) * waveAmp;
      const vec = new THREE.Vector3(
        Math.cos(lat) * Math.cos(lon) * rVar,
        Math.sin(lat) * rVar,
        Math.cos(lat) * Math.sin(lon) * rVar
      );
      vec.applyEuler(euler);
      points.push(vec);
    }

    const curve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5);
    const tubeRadius = 0.0085 + rand() * 0.0095;
    const geo = new THREE.TubeGeometry(curve, 220, tubeRadius, 6, true);
    geometries.push(geo);

    const speed = (i % 2 === 0 ? 1 : -1) * (1 + (i % 3));
    const pulseFreq = 2 + (i % 3);
    const pulseShift = rand() * Math.PI * 2;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uPhase: { value: 0 },
        uSpeed: { value: speed },
        uPulseFreq: { value: pulseFreq },
        uPulseShift: { value: pulseShift },
        uWaveInfluence: { value: 0.24 + rand() * 0.14 },
        uIntensity: { value: 0.72 + rand() * 0.32 },
        uCyanShift: { value: rand() },
        uSpeak: { value: 0 },
        uBass: { value: 0 },
        uListen: { value: 0 },
        uStandby: { value: 0 },
      },
      vertexShader: /* glsl */ `
        ${SHARED_WAVE_GLSL}
        uniform float uPhase;
        uniform float uWaveInfluence;
        uniform float uSpeak;
        uniform float uBass;
        uniform float uListen;
        uniform float uStandby;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vCrest;
        varying float vDepth;

        void main() {
          vUv = uv;
          float isLive = 1.0 - uStandby;
          float baseLen = length(position);
          vec3 dir = position / max(baseLen, 0.0001);
          vec2 w = coreWaveField(dir, uPhase) * isLive;
          vCrest = w.y;

          float amp = uWaveInfluence * (1.0 + uSpeak * 0.48 + uBass * 0.35 + uListen * 0.14) * isLive;
          vec3 displaced = position + dir * (w.x * amp + uBass * 0.07 * isLive);
          vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          vDepth = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uPhase;
        uniform float uSpeed;
        uniform float uPulseFreq;
        uniform float uPulseShift;
        uniform float uIntensity;
        uniform float uCyanShift;
        uniform float uSpeak;
        uniform float uListen;
        uniform float uStandby;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vCrest;
        varying float vDepth;

        void main() {
          float ndotv = abs(dot(normalize(vNormal), normalize(vViewDir)));
          float beamCore = pow(ndotv, 1.35);

          // Traveling liquid-energy pulse gliding seamlessly around closed loop
          float waveA = 0.5 + 0.5 * sin(vUv.x * 6.2831853 * uPulseFreq - uPhase * uSpeed + uPulseShift);
          float pulse = pow(waveA, 4.2);

          float waveB = 0.5 + 0.5 * sin(vUv.x * 6.2831853 * (uPulseFreq + 2.0) + uPhase * uSpeed * 2.0 - uPulseShift);
          float shimmer = pow(waveB, 8.0) * 0.6;

          float energy = (0.14 + pulse * 0.92 + shimmer + vCrest * 0.16 + uSpeak * 0.28 + uListen * 0.08) * beamCore;

          // Subtle macro depth attenuation so front filaments gleam crisply
          float depthFade = smoothstep(8.2, 3.6, vDepth) * 0.8 + 0.2;

          vec3 cyanDeep = vec3(0.18, 0.78, 0.98);
          vec3 cyanPale = vec3(0.68, 0.94, 1.0);
          vec3 whiteHot = vec3(1.0, 1.0, 1.0);

          vec3 baseCol = mix(cyanDeep, cyanPale, uCyanShift * 0.6 + vCrest * 0.4 + uListen * 0.15);
          vec3 col = mix(baseCol, whiteHot, clamp(pulse * 0.72 + beamCore * 0.28 + uSpeak * 0.22, 0.0, 1.0));

          float alpha = energy * uIntensity * (1.0 + uSpeak * 0.36) * depthFade;

          vec3 standbyCol = mix(vec3(0.290, 0.333, 0.408), vec3(0.392, 0.455, 0.545), uCyanShift * 0.5 + beamCore * 0.5);
          float standbyAlpha = 0.24 * beamCore * depthFade;

          vec3 outCol = mix(col, standbyCol, uStandby);
          float outAlpha = mix(alpha, standbyAlpha, uStandby);
          gl_FragColor = vec4(outCol * outAlpha, outAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    materials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 8;
    group.add(mesh);
  }

  // Secondary ultra-fine hairline filament web wrapping across the wave ridges
  const webArcCount = 26;
  const webPositions: number[] = [];
  const webUvs: number[] = [];
  const webSeeds: number[] = [];

  for (let i = 0; i < webArcCount; i++) {
    const segs = 96;
    const isLat = i % 2 === 0;
    const r = 1.48 + (rand() - 0.5) * 0.28;
    const tilt = new THREE.Euler(
      (rand() - 0.5) * Math.PI,
      (rand() - 0.5) * Math.PI,
      (rand() - 0.5) * Math.PI
    );
    const phiAngle = (rand() - 0.5) * Math.PI * 0.75;
    const seed = rand() * Math.PI * 2;
    const dirSign = i % 2 === 0 ? 1 : -1;

    let prev = new THREE.Vector3();
    for (let s = 0; s <= segs; s++) {
      const frac = s / segs;
      const t = frac * Math.PI * 2;
      const pt = new THREE.Vector3();
      if (isLat) {
        pt.set(
          Math.cos(phiAngle) * Math.cos(t) * r,
          Math.sin(phiAngle) * r,
          Math.cos(phiAngle) * Math.sin(t) * r
        );
      } else {
        const spiralLat = Math.sin(t * 2.0 + seed) * 0.65;
        pt.set(
          Math.cos(spiralLat) * Math.cos(t) * r,
          Math.sin(spiralLat) * r,
          Math.cos(spiralLat) * Math.sin(t) * r
        );
      }
      pt.applyEuler(tilt);
      if (s > 0) {
        webPositions.push(prev.x, prev.y, prev.z, pt.x, pt.y, pt.z);
        webUvs.push((s - 1) / segs, frac);
        webSeeds.push(seed, dirSign, seed, dirSign);
      }
      prev = pt;
    }
  }

  const webGeo = new THREE.BufferGeometry();
  webGeo.setAttribute('position', new THREE.Float32BufferAttribute(webPositions, 3));
  webGeo.setAttribute('aProgress', new THREE.Float32BufferAttribute(webUvs, 1));
  webGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(webSeeds, 2));
  geometries.push(webGeo);

  const webMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uStandby;
      attribute float aProgress;
      attribute vec2 aSeed;
      varying float vAlpha;
      varying float vCrest;

      void main() {
        float isLive = 1.0 - uStandby;
        float baseR = length(position);
        vec3 dir = position / max(baseR, 0.0001);
        vec2 w = coreWaveField(dir, uPhase) * isLive;
        vec3 displaced = dir * (baseR + w.x * 0.34);

        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float sweep = 0.5 + 0.5 * sin(aProgress * 6.2831853 * 2.0 - uPhase * 2.0 * aSeed.y + aSeed.x);
        float glow = pow(sweep, 3.0) * isLive;
        float depthFade = smoothstep(8.2, 3.5, -mvPos.z);

        vCrest = w.y;
        vAlpha = mix(0.045 + glow * 0.28 + w.y * 0.08, 0.09, uStandby) * (0.3 + 0.7 * depthFade);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStandby;
      varying float vAlpha;
      varying float vCrest;

      void main() {
        vec3 col = mix(vec3(0.55, 0.9, 1.0), vec3(0.95, 0.99, 1.0), vCrest * 0.7 + 0.2);
        vec3 standbyCol = vec3(0.392, 0.455, 0.545);
        vec3 outCol = mix(col, standbyCol, uStandby);
        gl_FragColor = vec4(outCol * vAlpha, vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(webMat);

  const webLines = new THREE.LineSegments(webGeo, webMat);
  webLines.renderOrder = 7;
  group.add(webLines);

  return {
    group,
    update(phase: number, _pixelRatio: number, audio: AudioReactiveState = ZERO_AUDIO, standby: boolean | number = false) {
      const sb = typeof standby === 'number' ? Math.min(1, Math.max(0, standby)) : standby ? 1.0 : 0.0;
      const live = 1.0 - sb;
      for (const m of materials) {
        if (m instanceof THREE.ShaderMaterial) {
          if (m.uniforms.uPhase) m.uniforms.uPhase.value = phase;
          if (m.uniforms.uSpeak) m.uniforms.uSpeak.value = audio.speakLevel * live;
          if (m.uniforms.uBass) m.uniforms.uBass.value = audio.speakBass * live;
          if (m.uniforms.uListen) m.uniforms.uListen.value = audio.listenLevel * live;
          if (m.uniforms.uStandby) m.uniforms.uStandby.value = sb;
        }
      }
      group.rotation.y = 0;
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
