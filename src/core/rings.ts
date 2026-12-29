import * as THREE from 'three';
import { ZERO_AUDIO, type AudioReactiveState, type CoreComponent } from './nucleus';

interface OrbitRingItem {
  pivot: THREE.Group;
  speed: number;
  spinAngle: number;
  tiltSpeedX: number;
  tiltSpeedZ: number;
}

/**
 * Builds 3 refined thin tilted orbital rings rotating smoothly around the
 * 3D harmonic particle sphere.
 */
export function createOrbitRings(): CoreComponent {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const items: OrbitRingItem[] = [];

  const ringShaderMat = (opacity: number, tint: THREE.Color, arcHighlight = 1.0) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uPhase: { value: 0 },
        uOpacity: { value: opacity },
        uColor: { value: tint },
        uHighlight: { value: arcHighlight },
        uSpeak: { value: 0 },
        uListen: { value: 0 },
        uStandby: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying float vAngle;
        varying float vDepth;

        void main() {
          vAngle = atan(position.z, position.x);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vDepth = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uPhase;
        uniform float uOpacity;
        uniform vec3 uColor;
        uniform float uHighlight;
        uniform float uSpeak;
        uniform float uListen;
        uniform float uStandby;
        varying float vAngle;
        varying float vDepth;

        void main() {
          float glint = 0.52 + 0.48 * sin(vAngle * 2.0 - uPhase * 2.0);
          float depthFade = smoothstep(9.0, 3.0, vDepth) * 0.72 + 0.28;
          float a = uOpacity * mix(0.6, 1.0, glint * uHighlight) * depthFade * (1.0 + uSpeak * 0.6 + uListen * 0.24);
          vec3 col = mix(uColor, vec3(1.0), pow(glint, 3.0) * 0.45 + uSpeak * 0.2);

          vec3 standbyCol = mix(vec3(0.32, 0.37, 0.45), vec3(0.392, 0.455, 0.545), depthFade);
          float standbyAlpha = 0.45 * depthFade;

          vec3 outCol = mix(col, standbyCol, uStandby);
          float outAlpha = mix(a, standbyAlpha, uStandby);
          gl_FragColor = vec4(outCol * outAlpha, outAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    materials.push(mat);
    return mat;
  };

  const buildCirclePoints = (radius: number, segs: number) => {
    const pts: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    }
    return pts;
  };

  const configs: Array<{
    radius: number;
    tiltX: number;
    tiltZ: number;
    speed: number;
    wobbleAmp: number;
    wobbleFreq: number;
    wobbleAxis: 'x' | 'z';
    opacity: number;
    color: number;
    withNodes?: boolean;
  }> = [
    {
      radius: 2.12,
      tiltX: 0.52,
      tiltZ: -0.28,
      speed: 1,
      wobbleAmp: 0.045,
      wobbleFreq: 1,
      wobbleAxis: 'x',
      opacity: 0.42,
      color: 0xcde7f6,
      withNodes: true,
    },
    {
      radius: 2.42,
      tiltX: -0.78,
      tiltZ: 0.42,
      speed: -1,
      wobbleAmp: 0.055,
      wobbleFreq: 1,
      wobbleAxis: 'z',
      opacity: 0.34,
      color: 0x8be2ff,
    },
    {
      radius: 2.76,
      tiltX: 1.08,
      tiltZ: -0.58,
      speed: 1,
      wobbleAmp: 0.04,
      wobbleFreq: 2,
      wobbleAxis: 'x',
      opacity: 0.24,
      color: 0xdff5ff,
    },
  ];

  for (const cfg of configs) {
    const pivot = new THREE.Group();
    pivot.rotation.x = cfg.tiltX;
    pivot.rotation.z = cfg.tiltZ;
    group.add(pivot);

    items.push({
      pivot,
      speed: cfg.speed,
      spinAngle: 0,
      tiltSpeedX: cfg.wobbleAxis === 'x' ? 0.0022 * cfg.speed : 0.0008 * cfg.speed,
      tiltSpeedZ: cfg.wobbleAxis === 'z' ? -0.0019 * cfg.speed : 0.0007 * cfg.speed,
    });

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(buildCirclePoints(cfg.radius, 220), 3));
    geometries.push(lineGeo);

    const loop = new THREE.Line(lineGeo, ringShaderMat(cfg.opacity, new THREE.Color(cfg.color)));
    loop.renderOrder = 11;
    pivot.add(loop);

    if (cfg.withNodes) {
      const nodePos: number[] = [];
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        nodePos.push(Math.cos(a) * cfg.radius, 0, Math.sin(a) * cfg.radius);
      }
      const nodeGeo = new THREE.BufferGeometry();
      nodeGeo.setAttribute('position', new THREE.Float32BufferAttribute(nodePos, 3));
      geometries.push(nodeGeo);

      const nodeMat = new THREE.ShaderMaterial({
        uniforms: { uPixelRatio: { value: 1 }, uSpeak: { value: 0 }, uStandby: { value: 0 } },
        vertexShader: /* glsl */ `
          uniform float uPixelRatio;
          uniform float uSpeak;
          void main() {
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPos;
            gl_PointSize = (22.0 + uSpeak * 8.0) * uPixelRatio / max(1.2, -mvPos.z);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uStandby;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c) * 2.0;
            if (d > 1.0) discard;
            float g = exp(-d * d * 4.8);
            vec3 outCol = mix(vec3(0.95, 0.99, 1.0), vec3(0.392, 0.455, 0.545), uStandby);
            float outAlpha = g * mix(0.92, 0.45, uStandby);
            gl_FragColor = vec4(outCol * outAlpha, outAlpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      materials.push(nodeMat);

      const nodes = new THREE.Points(nodeGeo, nodeMat);
      nodes.renderOrder = 12;
      pivot.add(nodes);
    }
  }

  return {
    group,
    update(
      phase: number,
      pixelRatio: number,
      audio: AudioReactiveState = ZERO_AUDIO,
      standby: boolean | number = false,
      ringSpeedScale?: number
    ) {
      const sb = typeof standby === 'number' ? Math.min(1, Math.max(0, standby)) : standby ? 1.0 : 0.0;
      const live = 1.0 - sb;
      const speedMult = ringSpeedScale !== undefined ? ringSpeedScale : live;
      if (Math.abs(speedMult) > 1e-4) {
        for (const item of items) {
          item.spinAngle += 0.014 * item.speed * speedMult;
          item.pivot.rotation.y = item.spinAngle;
          item.pivot.rotation.x += item.tiltSpeedX * speedMult;
          item.pivot.rotation.z += item.tiltSpeedZ * speedMult;
        }
      }
      for (const m of materials) {
        if (m instanceof THREE.ShaderMaterial) {
          if (m.uniforms.uPhase) m.uniforms.uPhase.value = phase;
          if (m.uniforms.uPixelRatio) m.uniforms.uPixelRatio.value = pixelRatio;
          if (m.uniforms.uSpeak) m.uniforms.uSpeak.value = audio.speakLevel * live;
          if (m.uniforms.uListen) m.uniforms.uListen.value = audio.listenLevel * live;
          if (m.uniforms.uStandby) m.uniforms.uStandby.value = sb;
        }
      }
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
