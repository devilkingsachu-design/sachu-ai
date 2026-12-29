import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { LOOP_DURATION, TWO_PI } from './shaders';
import { createNucleus } from './nucleus';
import { createContourMesh } from './contourMesh';
import { createFilaments } from './filaments';
import { createOrbitRings } from './rings';
import { createFloatingParticles } from './particles';
import type { AudioReactiveState } from './nucleus';
import type { VoiceAudioTelemetry } from '../services/voiceEngine';
import type { AssistantStatus } from '../types/assistant';

/**
 * Subtle optical finish pass:
 * - Micro radial chromatic aberration strictly toward outer macro frame edges
 * - Ultra-fine gradient dithering so pitch-black #000000 transitions have zero 8-bit banding
 */
const OpticalFinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uAmount: { value: 0.0018 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAmount;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float dist = length(centered);
      vec2 offset = centered * dist * uAmount;

      float r = texture2D(tDiffuse, vUv - offset).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv + offset).b;
      vec3 col = vec3(r, g, b);

      // Gentle dither to keep #000000 radial glow ultra-smooth
      float dither = (hash(gl_FragCoord.xy) - 0.5) * (1.2 / 255.0);
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col += dither * smoothstep(0.001, 0.06, lum);

      // Clamp near-zero noise cleanly back to true pitch-black #000000
      col = max(vec3(0.0), col);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export interface CoreSceneController {
  setExpanded: (expanded: boolean) => void;
  setStatus: (status: AssistantStatus) => void;
  applyGyroDelta: (rx: number, ry: number) => void;
  setPaused: (paused: boolean) => void;
  setMasterPower: (enabled: boolean) => void;
  dispose: () => void;
}

export interface CoreSceneOptions {
  wallpaperMode?: boolean;
}

export function mountEnergyCoreScene(
  container: HTMLElement,
  sampleTelemetry?: (out: VoiceAudioTelemetry) => void,
  options?: CoreSceneOptions
): CoreSceneController {
  const wallpaperMode = Boolean(options?.wallpaperMode);
  const bgHex = wallpaperMode ? 0x050508 : 0x000000;
  const isSoftwareGl = detectSoftwareGl();
  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  const width = Math.max(1, container.clientWidth || window.innerWidth);
  const height = Math.max(1, container.clientHeight || window.innerHeight);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(bgHex);

  // Macro telephoto framing for dramatic sculptural close-up compression
  const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 40);
  camera.position.set(0, 0.12, 6.2);

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
    alpha: false,
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.setClearColor(bgHex, 1);

  const pixelRatio = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  renderer.domElement.className = 'block h-full w-full touch-none';
  container.appendChild(renderer.domElement);

  // Composite core assembly — driven by unrestricted quaternion orientation (zero pole clamps)
  const coreRoot = new THREE.Group();
  const coreQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.18, 0, -0.09));
  coreRoot.quaternion.copy(coreQuat);
  scene.add(coreRoot);

  const nucleus = createNucleus();
  const contourMesh = createContourMesh();
  const filaments = createFilaments();
  const rings = createOrbitRings();
  const particles = createFloatingParticles();

  coreRoot.add(nucleus.group);
  coreRoot.add(contourMesh.group);
  coreRoot.add(filaments.group);
  coreRoot.add(rings.group);
  scene.add(particles.group);

  // Post-processing pipeline (volumetric 4K glow on GPUs; skipped on software WebGL for speed)
  let composer: EffectComposer | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  let opticalPass: ShaderPass | null = null;

  if (!isSoftwareGl) {
    const rt = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * pixelRatio)),
      Math.max(1, Math.floor(height * pixelRatio)),
      {
        type: THREE.HalfFloatType,
      }
    );
    composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);

    composer.addPass(new RenderPass(scene, camera));

    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.20, // crisp pinpoint bloom (70% reduced) so waves & rings stay unobstructed
      0.42,
      0.32
    );
    composer.addPass(bloomPass);

    opticalPass = new ShaderPass(OpticalFinishShader);
    composer.addPass(opticalPass);

    composer.addPass(new OutputPass());
    renderer.compile(scene, camera);
  }

  let expandedMode = wallpaperMode;
  let paused = false;
  let masterPowerOn = true;
  let powerAnimProgress = 1.0; // 0 = dormant standby, 1 = full active
  let powerAnimMode: 'idle' | 'igniting' | 'winding_down' = 'idle';
  let powerAnimElapsed = 0;
  let powerAnimFrom = 1.0;
  let currentStatus: AssistantStatus = 'READY';
  let dampedSpinSpeed = 0.008;
  let dampedBaseScale = wallpaperMode ? 0.84 : 0.62;
  let dampedViewShift = wallpaperMode ? 0.0 : 0.24;
  let lastViewShiftApplied = -1;
  let currentW = width;
  let currentH = height;

  const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
  const POWER_ON_DURATION = 1.2;
  const POWER_OFF_DURATION = 1.0;

  // Unrestricted 360-degree trackball drag + smooth momentum inertia state
  let isDragging = false;
  let activePointerId: number | null = null;
  let lastDragX = 0;
  let lastDragY = 0;
  let lastDragTime = 0;
  let velRotX = 0; // rad/sec around screen X (vertical drag)
  let velRotY = 0; // rad/sec around screen Y (horizontal drag)

  const tempAxis = new THREE.Vector3();
  const tempQuat = new THREE.Quaternion();

  const applyScreenRotation = (angleX: number, angleY: number) => {
    const mag = Math.hypot(angleX, angleY);
    if (mag < 1e-6) return;
    // Screen-space axis: dragging right (angleY > 0) rotates around +Y; dragging down (angleX > 0) around +X
    tempAxis.set(angleX / mag, angleY / mag, 0);
    tempQuat.setFromAxisAngle(tempAxis, mag);
    coreQuat.premultiply(tempQuat).normalize();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary || !masterPowerOn) return;
    isDragging = true;
    activePointerId = e.pointerId;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    lastDragTime = performance.now();
    velRotX = 0;
    velRotY = 0;
    try {
      renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!masterPowerOn || !isDragging || activePointerId !== e.pointerId) return;
    const now = performance.now();
    const dx = e.clientX - lastDragX;
    const dy = e.clientY - lastDragY;
    const dtSec = Math.max(0.008, (now - lastDragTime) * 0.001);
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    lastDragTime = now;

    const sens = 0.0075;
    const dAngleX = dy * sens;
    const dAngleY = dx * sens;
    applyScreenRotation(dAngleX, dAngleY);

    // Track smoothed flick velocity for buttery momentum release
    const instVelX = dAngleX / dtSec;
    const instVelY = dAngleY / dtSec;
    velRotX = velRotX * 0.35 + instVelX * 0.65;
    velRotY = velRotY * 0.35 + instVelY * 0.65;
  };

  const onPointerUp = (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;
    isDragging = false;
    activePointerId = null;
    try {
      renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  // WebGL context safety
  let contextLost = false;
  const onContextLost = (e: Event) => {
    e.preventDefault();
    contextLost = true;
  };
  const onContextRestored = () => {
    contextLost = false;
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

  // Responsive resizing for full-screen 100vw x 100vh continuous starfield canvas
  const updateCameraFraming = (w: number, h: number) => {
    currentW = w;
    currentH = h;
    const aspect = w / Math.max(1, h);
    camera.aspect = aspect;
    const targetFov = aspect < 1.0 ? 50 : aspect > 2.0 ? 36 : 42;
    camera.fov = targetFov;
    camera.position.setLength(expandedMode ? 6.2 : 6.4);
    const shiftPx = Math.round(h * dampedViewShift);
    if (Math.abs(shiftPx) >= 1) {
      camera.setViewOffset(w, h, 0, shiftPx, w, h);
    } else {
      camera.clearViewOffset();
    }
    lastViewShiftApplied = shiftPx;
    camera.updateProjectionMatrix();
  };

  updateCameraFraming(width, height);

  const onResize = () => {
    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    const pr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    updateCameraFraming(w, h);
    if (composer) {
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
    }
    if (bloomPass) {
      bloomPass.resolution.set(w, h);
    }
    if (!masterPowerOn && !contextLost) {
      renderStandbyFrame();
    }
  };
  window.addEventListener('resize', onResize);
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  resizeObserver?.observe(container);

  // Software-WebGL safe pacing helper
  let frameId = 0;
  let disposed = false;

  const afterDraw = (cb: () => void) => {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    } else {
      frameId = window.setTimeout(cb, 80);
    }
  };

  let lastTime = performance.now();
  let elapsed = 0;
  const speedScale = prefersReducedMotion ? 0.18 : 1.0;

  // Pre-allocated telemetry containers (zero GC in render loop)
  const rawAudio: VoiceAudioTelemetry = {
    speakLevel: 0,
    speakBass: 0,
    speakTreble: 0,
    listenLevel: 0,
    active: false,
    isSpeaking: false,
  };
  const dampedAudio: AudioReactiveState = {
    speakLevel: 0,
    speakBass: 0,
    speakTreble: 0,
    listenLevel: 0,
  };

  const effAudio: AudioReactiveState = {
    speakLevel: 0,
    speakBass: 0,
    speakTreble: 0,
    listenLevel: 0,
  };

  const ZERO_AUDIO: AudioReactiveState = {
    speakLevel: 0,
    speakBass: 0,
    speakTreble: 0,
    listenLevel: 0,
  };

  const renderStandbyFrame = () => {
    if (contextLost || disposed) return;
    coreRoot.visible = true;
    particles.group.visible = true;
    coreRoot.quaternion.copy(coreQuat);
    coreRoot.position.y = 0;

    const targetScale = wallpaperMode
      ? currentW < 640
        ? 0.84
        : 0.96
      : expandedMode
        ? 1.0
        : currentW < 640
          ? 0.56
          : 0.62;
    dampedBaseScale = targetScale;
    coreRoot.scale.setScalar(targetScale);

    const targetShift = expandedMode ? 0.0 : 0.24;
    dampedViewShift = targetShift;
    const shiftPx = Math.round(currentH * targetShift);
    if (Math.abs(shiftPx) >= 1) {
      camera.setViewOffset(currentW, currentH, 0, shiftPx, currentW, currentH);
    } else {
      camera.clearViewOffset();
    }
    lastViewShiftApplied = shiftPx;
    camera.updateProjectionMatrix();

    const pr = renderer.getPixelRatio();
    // Freeze wave motion, particle drift, and ring rotation in dormant silver-slate (#64748b) standby mode
    nucleus.update(0, pr, ZERO_AUDIO, 1.0);
    contourMesh.update(0, pr, ZERO_AUDIO, 1.0);
    filaments.update(0, pr, ZERO_AUDIO, 1.0);
    rings.update(0, pr, ZERO_AUDIO, 1.0, 0);
    particles.update(0, pr, ZERO_AUDIO, 1.0);

    if (bloomPass) {
      bloomPass.enabled = !isSoftwareGl;
      bloomPass.strength = 0.07;
    }
    if (opticalPass) {
      opticalPass.enabled = false;
    }
    if (composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
  };

  const tick = () => {
    if (disposed) return;

    const now = performance.now();
    const dt = Math.min(0.1, (now - lastTime) * 0.001);
    lastTime = now;

    // Advance internal powerAnimProgress (0..1) using easeOutCubic
    let ignitionFlash = 0;
    let shockwavePulse = 0;
    let ringBurst = 1.0;

    if (powerAnimMode === 'igniting') {
      powerAnimElapsed += dt;
      const t = Math.min(1, powerAnimElapsed / POWER_ON_DURATION);
      const eased = easeOutCubic(t);
      powerAnimProgress = powerAnimFrom + (1.0 - powerAnimFrom) * eased;
      // Bright white-cyan core flash peaking early and settling cleanly
      ignitionFlash = Math.sin(Math.min(1, t / 0.42) * Math.PI) * (1 - t * 0.55);
      // Outward energy shockwave across the particle sphere
      shockwavePulse = Math.sin(eased * Math.PI) * (1 - t * 0.35);
      // Brief high-velocity ring spin burst decaying to idle
      ringBurst = 1.0 + Math.pow(1 - t, 2.2) * 3.4;
      if (t >= 1) {
        powerAnimProgress = 1.0;
        powerAnimMode = 'idle';
      }
    } else if (powerAnimMode === 'winding_down') {
      powerAnimElapsed += dt;
      const t = Math.min(1, powerAnimElapsed / POWER_OFF_DURATION);
      const eased = easeOutCubic(t);
      powerAnimProgress = powerAnimFrom * (1.0 - eased);
      ringBurst = powerAnimProgress;
      if (t >= 1 || powerAnimProgress <= 0.001) {
        powerAnimProgress = 0.0;
        powerAnimMode = 'idle';
        renderStandbyFrame();
        return;
      }
    } else if (!masterPowerOn) {
      powerAnimProgress = 0.0;
      renderStandbyFrame();
      return;
    }

    const standbyFactor = Math.min(1, Math.max(0, 1.0 - powerAnimProgress));
    const motionScale = powerAnimProgress;
    elapsed += dt * speedScale * motionScale;

    if (masterPowerOn && sampleTelemetry) {
      sampleTelemetry(rawAudio);
    } else {
      rawAudio.speakLevel = 0;
      rawAudio.speakBass = 0;
      rawAudio.speakTreble = 0;
      rawAudio.listenLevel = 0;
    }

    // Silky exponential attack/release damping for fluid liquid-light reactivity
    dampedAudio.speakLevel = THREE.MathUtils.damp(
      dampedAudio.speakLevel,
      rawAudio.speakLevel,
      rawAudio.speakLevel > dampedAudio.speakLevel ? 14 : 6,
      dt
    );
    dampedAudio.speakBass = THREE.MathUtils.damp(
      dampedAudio.speakBass,
      rawAudio.speakBass,
      rawAudio.speakBass > dampedAudio.speakBass ? 12 : 5,
      dt
    );
    dampedAudio.speakTreble = THREE.MathUtils.damp(
      dampedAudio.speakTreble,
      rawAudio.speakTreble,
      rawAudio.speakTreble > dampedAudio.speakTreble ? 16 : 8,
      dt
    );
    dampedAudio.listenLevel = THREE.MathUtils.damp(
      dampedAudio.listenLevel,
      rawAudio.listenLevel,
      rawAudio.listenLevel > dampedAudio.listenLevel ? 10 : 5,
      dt
    );

    // Inject Power-On ignition shockwave into existing audio uniforms (zero shader structure changes)
    effAudio.speakLevel = Math.min(1.4, dampedAudio.speakLevel * motionScale + ignitionFlash * 0.95);
    effAudio.speakBass = Math.min(1.4, dampedAudio.speakBass * motionScale + shockwavePulse * 0.9);
    effAudio.speakTreble = Math.min(1.4, dampedAudio.speakTreble * motionScale + ignitionFlash * 0.85);
    effAudio.listenLevel = dampedAudio.listenLevel * motionScale;

    // Exact seamless periodic phase in [0, 2*PI)
    const phase = ((elapsed % LOOP_DURATION) / LOOP_DURATION) * TWO_PI;
    const pr = renderer.getPixelRatio();

    if (!contextLost && !paused) {
      // Continuous full 360-degree Y-axis rotation accelerating smoothly during THINKING/SPEAKING & Power-On burst
      const targetSpin =
        powerAnimMode === 'igniting'
          ? 0.008 * ringBurst
          : currentStatus === 'THINKING'
            ? 0.022
            : currentStatus === 'SPEAKING'
              ? 0.016
              : currentStatus === 'LISTENING'
                ? 0.011
                : 0.008;
      dampedSpinSpeed = THREE.MathUtils.damp(dampedSpinSpeed, targetSpin * motionScale, 5.5, dt);

      if (!isDragging) {
        const frameScale = dt * 60.0;
        const autoY = dampedSpinSpeed * frameScale;
        applyScreenRotation(velRotX * dt * motionScale, velRotY * dt * motionScale + autoY);

        const damping = Math.exp(-3.2 * dt);
        velRotX *= damping;
        velRotY *= damping;
        if (Math.abs(velRotX) < 0.002) velRotX = 0;
        if (Math.abs(velRotY) < 0.002) velRotY = 0;
      }

      coreRoot.quaternion.copy(coreQuat);
      coreRoot.position.y = 0;

      // Smoothly position orb in upper-center (~top 36vh) in HUD mode, dead-center when expanded
      const targetViewShift = expandedMode ? 0.0 : 0.24;
      dampedViewShift = THREE.MathUtils.damp(dampedViewShift, targetViewShift, 5.0, dt);
      const shiftPx = Math.round(currentH * dampedViewShift);
      if (shiftPx !== lastViewShiftApplied) {
        if (Math.abs(shiftPx) >= 1) {
          camera.setViewOffset(currentW, currentH, 0, shiftPx, currentW, currentH);
        } else {
          camera.clearViewOffset();
        }
        lastViewShiftApplied = shiftPx;
      }

      const targetBaseScale = wallpaperMode
        ? currentW < 640
          ? 0.84
          : 0.96
        : expandedMode
          ? 1.0
          : currentW < 640
            ? 0.56
            : 0.62;
      dampedBaseScale = THREE.MathUtils.damp(dampedBaseScale, targetBaseScale, 5.0, dt);
      const shockScale = 1.0 + shockwavePulse * 0.14;
      const scaleBreath =
        dampedBaseScale *
        shockScale *
        (1.0 + effAudio.speakBass * 0.025 + effAudio.speakLevel * 0.015);
      coreRoot.scale.setScalar(scaleBreath);

      if (bloomPass) {
        bloomPass.enabled = !isSoftwareGl;
        const baseBloom = THREE.MathUtils.lerp(0.07, 0.20, powerAnimProgress);
        bloomPass.strength =
          baseBloom +
          ignitionFlash * 0.65 +
          dampedAudio.speakLevel * 0.14 * motionScale +
          dampedAudio.listenLevel * 0.04 * motionScale;
      }
      if (opticalPass) {
        opticalPass.enabled = !isSoftwareGl && powerAnimProgress > 0.12;
      }

      nucleus.update(phase, pr, effAudio, standbyFactor);
      contourMesh.update(phase, pr, effAudio, standbyFactor);
      filaments.update(phase, pr, effAudio, standbyFactor);
      rings.update(phase, pr, effAudio, standbyFactor, powerAnimMode === 'igniting' ? ringBurst : motionScale);
      particles.update(phase, pr, effAudio, standbyFactor);

      if (composer) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
    }

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = window.requestAnimationFrame(tick);
    }
  };

  // Start render loop
  if (isSoftwareGl) {
    tick();
  } else {
    frameId = window.requestAnimationFrame(tick);
  }

  return {
    setExpanded(expanded: boolean) {
      expandedMode = expanded;
      onResize();
    },
    setStatus(status: AssistantStatus) {
      currentStatus = status;
    },
    applyGyroDelta(rx: number, ry: number) {
      if (!masterPowerOn || !Number.isFinite(rx) || !Number.isFinite(ry)) return;
      applyScreenRotation(rx, ry);
    },
    setPaused(nextPaused: boolean) {
      paused = nextPaused;
      if (!paused && masterPowerOn) {
        lastTime = performance.now();
      }
    },
    setMasterPower(enabled: boolean) {
      if (masterPowerOn === enabled) {
        if (!enabled && powerAnimMode === 'idle') renderStandbyFrame();
        return;
      }
      masterPowerOn = enabled;
      isDragging = false;
      velRotX = 0;
      velRotY = 0;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);

      powerAnimFrom = powerAnimProgress;
      powerAnimElapsed = 0;
      powerAnimMode = enabled ? 'igniting' : 'winding_down';
      coreRoot.visible = true;
      particles.group.visible = true;
      lastTime = performance.now();

      if (isSoftwareGl) {
        tick();
      } else {
        frameId = window.requestAnimationFrame(tick);
      }
    },
    dispose() {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      resizeObserver?.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      nucleus.dispose();
      contourMesh.dispose();
      filaments.dispose();
      rings.dispose();
      particles.dispose();

      if (composer) {
        composer.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
