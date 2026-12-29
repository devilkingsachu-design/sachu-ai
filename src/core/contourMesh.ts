import * as THREE from 'three';
import { SHARED_WAVE_GLSL, createSeededRandom } from './shaders';
import { ZERO_AUDIO, type AudioReactiveState, type CoreComponent } from './nucleus';

/**
 * Builds the hero organic morphing holographic sphere:
 * 1. Primary luminous silver-white dotted contour lines (latitude + spiral lattices)
 * 2. Outer translucent echo contour layer for volumetric holographic depth
 * 3. Smooth morphing iso-contour wave membrane with cyan-white Fresnel rim
 */
export function createContourMesh(): CoreComponent {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const rand = createSeededRandom(7331);

  // ---------------------------------------------------------------------------
  // 1. Luminous Silver-White Dotted Contour Lattice (primary + spiral + echo)
  // ---------------------------------------------------------------------------
  const positions: number[] = [];
  const dirs: number[] = [];
  const meta: number[] = []; // x: baseRadius, y: waveAmp, z: layerType (0=lat, 1=spiral, 2=echo), w: phaseSeed

  const primaryR = 1.56;
  const primaryAmp = 0.36;

  // A. Concentric latitude dotted contour lines
  const latBands = 56;
  for (let b = 1; b < latBands; b++) {
    const v = b / latBands;
    const lat = (v - 0.5) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    // Even dot arc spacing across the sphere without polar bunching
    const dotsInRing = Math.max(20, Math.round(cosLat * 210));
    const bandSeed = rand() * Math.PI * 2;
    const ringOffset = (b % 2) * (Math.PI / dotsInRing);

    for (let j = 0; j < dotsInRing; j++) {
      const lon = (j / dotsInRing) * Math.PI * 2 + ringOffset;
      const dx = cosLat * Math.cos(lon);
      const dy = sinLat;
      const dz = cosLat * Math.sin(lon);

      positions.push(dx * primaryR, dy * primaryR, dz * primaryR);
      dirs.push(dx, dy, dz);
      meta.push(primaryR, primaryAmp, 0.0, bandSeed + j * 0.015);
    }
  }

  // B. Flowing diagonal meridian / spiral dotted contour ribbons (adds macro sculptural motion)
  const spiralCount = 26;
  const dotsPerSpiral = 175;
  for (let s = 0; s < spiralCount; s++) {
    const baseLon = (s / spiralCount) * Math.PI * 2;
    const twistDir = s % 2 === 0 ? 1 : -1;
    const spiralSeed = s * 0.37;

    for (let k = 0; k < dotsPerSpiral; k++) {
      const u = (k + 0.5) / dotsPerSpiral;
      const lat = (u - 0.5) * Math.PI * 0.94;
      const lon = baseLon + Math.sin(lat * 1.4) * 0.52 * twistDir + u * 0.65 * twistDir;
      const dx = Math.cos(lat) * Math.cos(lon);
      const dy = Math.sin(lat);
      const dz = Math.cos(lat) * Math.sin(lon);

      positions.push(dx * (primaryR + 0.015), dy * (primaryR + 0.015), dz * (primaryR + 0.015));
      dirs.push(dx, dy, dz);
      meta.push(primaryR + 0.015, primaryAmp * 1.03, 1.0, spiralSeed + u * 1.2);
    }
  }

  // C. Delicate outer echo contour shell (slightly larger radius, subtle cyan-silver halo)
  const echoR = 1.82;
  const echoAmp = 0.42;
  const echoBands = 28;
  for (let b = 1; b < echoBands; b++) {
    const v = b / echoBands;
    const lat = (v - 0.5) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const dotsInRing = Math.max(16, Math.round(cosLat * 124));
    const seed = rand() * Math.PI * 2;

    for (let j = 0; j < dotsInRing; j++) {
      const lon = (j / dotsInRing) * Math.PI * 2;
      const dx = cosLat * Math.cos(lon);
      const dy = sinLat;
      const dz = cosLat * Math.sin(lon);

      positions.push(dx * echoR, dy * echoR, dz * echoR);
      dirs.push(dx, dy, dz);
      meta.push(echoR, echoAmp, 2.0, seed);
    }
  }

  const dotGeo = new THREE.BufferGeometry();
  dotGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  dotGeo.setAttribute('aDir', new THREE.Float32BufferAttribute(dirs, 3));
  dotGeo.setAttribute('aMeta', new THREE.Float32BufferAttribute(meta, 4));
  geometries.push(dotGeo);

  const dotMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uPixelRatio: { value: 1 },
      uSpeak: { value: 0 },
      uBass: { value: 0 },
      uTreble: { value: 0 },
      uListen: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${SHARED_WAVE_GLSL}
      uniform float uPhase;
      uniform float uPixelRatio;
      uniform float uSpeak;
      uniform float uBass;
      uniform float uTreble;
      uniform float uListen;
      uniform float uStandby;
      attribute vec3 aDir;
      attribute vec4 aMeta;
      varying float vAlpha;
      varying float vCrest;
      varying float vLayer;
      varying float vSoftness;

      void main() {
        float baseR = aMeta.x;
        float amp = aMeta.y;
        float layer = aMeta.z;
        float seed = aMeta.w;
        float isLive = 1.0 - uStandby;

        // Outer echo shell ripples with a gentle lagging phase for liquid holographic depth
        float localPhase = layer > 1.5 ? uPhase - 0.22 : uPhase;
        vec2 w = coreWaveField(aDir, localPhase) * isLive;

        float voiceAmp = amp * (1.0 + uSpeak * 0.42 + uBass * 0.35 + uListen * 0.14) * isLive;
        float voiceRadius = baseR * (1.0 + (uBass * 0.065 + uSpeak * 0.03 - uListen * 0.015) * isLive);
        float dispR = voiceRadius + w.x * voiceAmp;
        vec3 pos = aDir * dispR;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vec3 viewDir = normalize(-mvPos.xyz);
        vec3 worldNormal = normalize(normalMatrix * aDir);
        float facing = dot(worldNormal, viewDir);

        // Traveling liquid-light wave pulse sweeping smoothly across latitude bands
        float lat = asin(clamp(aDir.y, -1.0, 1.0));
        float scan = (0.5 + 0.5 * sin(lat * 5.0 - uPhase * 2.0 + w.x * 2.8)) * isLive;
        float shimmer = mix(0.72 + 0.28 * sin(uPhase * 3.0 + seed * 2.0), 0.85, uStandby);

        // Front hemisphere reads razor-sharp; silhouette rim gleams brightly; back recedes softly
        float rimGlow = pow(1.0 - clamp(abs(facing), 0.0, 1.0), 2.2);
        float hemiFade = smoothstep(-0.85, 0.38, facing);

        // Subtle macro depth-of-field softening for nearest & farthest dots
        float dist = -mvPos.z;
        float focusDist = 5.05;
        float dofBlur = clamp(abs(dist - focusDist) / 2.6, 0.0, 1.0);
        vSoftness = dofBlur;

        float layerAlpha = layer < 0.5 ? 0.92 : (layer < 1.5 ? 0.76 : 0.42);
        float baseSize = layer < 0.5 ? 19.5 : (layer < 1.5 ? 16.5 : 14.0);

        // Enlarge slightly at wave crests, rim silhouette, and audio treble peaks
        float sizeScale = (0.76 + w.y * 0.58 + rimGlow * 0.42 + scan * 0.18 + uTreble * 0.28 + uSpeak * 0.16) * (1.0 + dofBlur * 0.55);
        gl_PointSize = clamp(baseSize * sizeScale * uPixelRatio / max(1.2, dist), 1.0, 18.0 * uPixelRatio);

        vCrest = clamp(w.y * 0.78 + scan * 0.32 + rimGlow * 0.35 + uSpeak * 0.32 + uTreble * 0.18, 0.0, 1.0);
        vLayer = layer;
        vAlpha = layerAlpha * (0.24 + 0.76 * hemiFade) * (0.58 + w.y * 0.55 + rimGlow * 0.48) * shimmer * (1.0 + uSpeak * 0.38 + uListen * 0.14);

        // Reduce energy slightly on blurred out-of-focus dots so total light stays balanced
        vAlpha *= (1.0 - dofBlur * 0.38);
        vAlpha *= mix(1.0, 0.48, uStandby);

        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStandby;
      varying float vAlpha;
      varying float vCrest;
      varying float vLayer;
      varying float vSoftness;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;

        // Crisp luminous dot core with delicate optical softness on out-of-focus dots
        float sharpness = mix(5.8, 2.3, vSoftness);
        float core = exp(-d * d * sharpness);
        float crispDisc = smoothstep(1.0, mix(0.28, 0.0, vSoftness), d);
        float mask = mix(crispDisc, core, 0.62);

        vec3 silver = vec3(0.76, 0.88, 0.96);
        vec3 cyanTint = vec3(0.56, 0.92, 1.0);
        vec3 pureWhite = vec3(1.0, 1.0, 1.0);

        vec3 baseTone = vLayer > 1.5 ? cyanTint : mix(silver, cyanTint, 0.25);
        vec3 col = mix(baseTone, pureWhite, clamp(vCrest * 0.68 + core * 0.52, 0.0, 1.0));

        vec3 standbyDark = vec3(0.290, 0.333, 0.408); // #4a5568
        vec3 standbyLight = vec3(0.392, 0.455, 0.545); // #64748b
        vec3 standbyCol = mix(standbyDark, standbyLight, clamp(vCrest * 0.5 + core * 0.5, 0.0, 1.0)) * 1.15;

        vec3 outCol = mix(col, standbyCol, uStandby);
        float a = mask * vAlpha;
        gl_FragColor = vec4(outCol * a, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  materials.push(dotMat);

  const dots = new THREE.Points(dotGeo, dotMat);
  dots.renderOrder = 10;
  group.add(dots);

  // ---------------------------------------------------------------------------
  // 2. Analytic Topographic Iso-Line Membrane (living liquid-light contour skin)
  // ---------------------------------------------------------------------------
  const shellGeo = new THREE.IcosahedronGeometry(1.54, 5);
  geometries.push(shellGeo);

  const shellMat = new THREE.ShaderMaterial({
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
      varying float vDisp;
      varying float vCrest;

      void main() {
        vec3 unitDir = normalize(position);
        vUnitDir = unitDir;
        float isLive = 1.0 - uStandby;
        vec3 pos, norm;
        float crest;
        float baseR = 1.54 * (1.0 + (uBass * 0.065 + uSpeak * 0.03 - uListen * 0.015) * isLive);
        float amp = 0.35 * (1.0 + uSpeak * 0.42 + uBass * 0.32 + uListen * 0.14) * isLive;
        evalCoreSurface(unitDir, uPhase, baseR, amp, pos, norm, crest);
        vDisp = length(pos) - 1.54;
        vCrest = crest * isLive;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vNormal = normalize(normalMatrix * norm);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vDisp;
      varying float vCrest;

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewDir);
        float ndotv = max(0.0, dot(n, v));

        // Delicate cyan-white Fresnel halo tracing the morphing outer silhouette
        float fresnel = pow(1.0 - ndotv, 3.2);

        // Smooth analytic topographic contour ribbons driven by live wave elevation
        float elev = vDisp * 11.5 + vUnitDir.y * 2.2 - uPhase * 0.32;
        float isoWave = abs(sin(elev * 3.14159265));
        float isoLine = pow(1.0 - isoWave, 14.0);

        // Soft secondary meridian pulse line
        float lat = asin(clamp(vUnitDir.y, -1.0, 1.0));
        float sweepBand = pow(0.5 + 0.5 * sin(lat * 4.0 - uPhase * 2.0 + vDisp * 4.0), 6.0) * (1.0 - uStandby);

        vec3 iceCyan = vec3(0.45, 0.88, 1.0);
        vec3 silverWhite = vec3(0.92, 0.97, 1.0);

        vec3 col = mix(iceCyan, silverWhite, clamp(isoLine * 0.72 + vCrest * 0.38 + uSpeak * 0.25, 0.0, 1.0));
        float alpha = (fresnel * 0.38 + isoLine * (0.14 + 0.14 * fresnel + 0.1 * sweepBand) + vCrest * fresnel * 0.16) * (1.0 + uSpeak * 0.48 + uListen * 0.2);

        vec3 standbyCol = mix(vec3(0.32, 0.37, 0.45), vec3(0.392, 0.455, 0.545), isoLine * 0.65 + fresnel * 0.35);
        float standbyAlpha = (fresnel * 0.32 + isoLine * 0.12) * 0.45;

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
  materials.push(shellMat);

  const shellMesh = new THREE.Mesh(shellGeo, shellMat);
  shellMesh.renderOrder = 9;
  group.add(shellMesh);

  // ---------------------------------------------------------------------------
  // 3. Subtle Inner Morphing Back-Rim (gives deep 3D spherical enclosure)
  // ---------------------------------------------------------------------------
  const backMat = new THREE.ShaderMaterial({
    uniforms: {
      uPhase: { value: 0 },
      uSpeak: { value: 0 },
      uBass: { value: 0 },
      uListen: { value: 0 },
      uStandby: { value: 0 },
    },
    vertexShader: shellMat.vertexShader,
    fragmentShader: /* glsl */ `
      uniform float uPhase;
      uniform float uSpeak;
      uniform float uListen;
      uniform float uStandby;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vUnitDir;
      varying float vDisp;
      varying float vCrest;

      void main() {
        float ndotv = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float fresnel = pow(1.0 - ndotv, 2.8);
        vec3 col = mix(vec3(0.18, 0.62, 0.86), vec3(0.68, 0.9, 1.0), vCrest);
        float alpha = fresnel * (0.13 + 0.05 * sin(uPhase * 2.0 + vDisp * 3.0)) * (1.0 + uSpeak * 0.45 + uListen * 0.15);
        vec3 standbyCol = vec3(0.290, 0.333, 0.408);
        float standbyAlpha = fresnel * 0.11;
        vec3 outCol = mix(col, standbyCol, uStandby);
        float outAlpha = mix(alpha, standbyAlpha, uStandby);
        gl_FragColor = vec4(outCol * outAlpha, outAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
  });
  materials.push(backMat);

  const backMesh = new THREE.Mesh(shellGeo, backMat);
  backMesh.renderOrder = 6;
  group.add(backMesh);

  return {
    group,
    update(phase: number, pixelRatio: number, audio: AudioReactiveState = ZERO_AUDIO, standby: boolean | number = false) {
      const sb = typeof standby === 'number' ? Math.min(1, Math.max(0, standby)) : standby ? 1.0 : 0.0;
      const live = 1.0 - sb;
      const speak = audio.speakLevel * live;
      const bass = audio.speakBass * live;
      const treble = audio.speakTreble * live;
      const listen = audio.listenLevel * live;

      dotMat.uniforms.uPhase.value = phase;
      dotMat.uniforms.uPixelRatio.value = pixelRatio;
      dotMat.uniforms.uSpeak.value = speak;
      dotMat.uniforms.uBass.value = bass;
      dotMat.uniforms.uTreble.value = treble;
      dotMat.uniforms.uListen.value = listen;
      dotMat.uniforms.uStandby.value = sb;

      shellMat.uniforms.uPhase.value = phase;
      shellMat.uniforms.uSpeak.value = speak;
      shellMat.uniforms.uBass.value = bass;
      shellMat.uniforms.uListen.value = listen;
      shellMat.uniforms.uStandby.value = sb;

      backMat.uniforms.uPhase.value = phase;
      backMat.uniforms.uSpeak.value = speak;
      backMat.uniforms.uBass.value = bass;
      backMat.uniforms.uListen.value = listen;
      backMat.uniforms.uStandby.value = sb;
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
