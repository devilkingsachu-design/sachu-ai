/**
 * Real-time browser & hybrid voice engine:
 * - Microphone level telemetry via Web Audio API AnalyserNode
 * - Speech recognition via native Android SpeechRecognizer or Web Speech API
 * - Spoken responses via ElevenLabs TTS (decoded into Web Audio AnalyserNode for
 *   real-time 3D hologram audio sync) with clean fallback to native Android TTS
 *   or browser SpeechSynthesis.
 */

import {
  ELEVENLABS_MODELS,
  getActiveVoiceId,
  getStoredHonorific,
  getStoredVoiceLanguage,
} from '../config/branding';
import type { UserHonorific, VoiceLanguage } from '../types/assistant';

export interface VoiceAudioTelemetry {
  /** Normalized AI speech energy [0..1] */
  speakLevel: number;
  /** Normalized AI low-frequency energy [0..1] */
  speakBass: number;
  /** Normalized AI high-frequency shimmer [0..1] */
  speakTreble: number;
  /** Normalized user microphone energy [0..1] */
  listenLevel: number;
  /** True while microphone listening or TTS speaking is active */
  active: boolean;
  /** True while AI speech synthesis is active */
  isSpeaking: boolean;
}

interface SpeechRecognitionResultEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface WindowWithSpeech extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

export class SachuVoiceEngine {
  private recognition: SpeechRecognitionLike | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private bins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(128));

  // ElevenLabs Web Audio playback & real-time hologram sync
  private speakAudioCtx: AudioContext | null = null;
  private speakAnalyser: AnalyserNode | null = null;
  private speakSource: AudioBufferSourceNode | null = null;
  private speakBins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(128));
  private speakAbortController: AbortController | null = null;
  private speakRunId = 0;

  private elevenLabsApiKey = '';
  private honorific: UserHonorific = getStoredHonorific();
  private voiceLanguage: VoiceLanguage = getStoredVoiceLanguage();
  private activeVoiceId = getActiveVoiceId(this.honorific, this.voiceLanguage);

  private isListening = false;
  private usingNativeRecognition = false;
  private isSpeaking = false;
  private usingElevenLabsAudio = false;
  private muted = false;
  private forceNativeTts = false;
  private speakStartMs = 0;
  private speakWordPulse = 0;
  private nativeTtsPollTimer: number | null = null;

  setForceNativeTts(enabled: boolean): void {
    this.forceNativeTts = enabled;
  }

  setVoiceConfig(config: {
    apiKey?: string;
    honorific?: UserHonorific;
    voiceLanguage?: VoiceLanguage;
  }): void {
    if (config.apiKey !== undefined) {
      this.elevenLabsApiKey = config.apiKey.trim();
      try {
        window.AndroidBridge?.syncElevenLabsApiKey?.(this.elevenLabsApiKey);
      } catch {
        // ignore outside APK
      }
    }
    if (config.honorific !== undefined) {
      this.honorific = config.honorific === "ma'am" ? "ma'am" : 'sir';
      try {
        window.AndroidBridge?.setHonorific?.(this.honorific === "ma'am" ? "Ma'am" : 'Sir');
      } catch {
        // ignore outside APK
      }
    }
    if (config.voiceLanguage !== undefined) {
      this.voiceLanguage = config.voiceLanguage === 'ta' ? 'ta' : 'en';
      try {
        window.AndroidBridge?.setVoiceLanguage?.(this.voiceLanguage);
      } catch {
        // ignore outside APK
      }
    }
    this.activeVoiceId = getActiveVoiceId(this.honorific, this.voiceLanguage);
  }

  /**
   * Samples live Web Audio API AnalyserNode (real ElevenLabs audio when speaking,
   * real mic spectrum when listening) and falls back to rhythmic cadence only for
   * native/browser SpeechSynthesis with zero allocations.
   */
  sampleTelemetry(out: VoiceAudioTelemetry): void {
    out.active = this.isListening || this.isSpeaking;
    out.isSpeaking = this.isSpeaking;

    if (this.isSpeaking && !this.muted) {
      if (this.usingElevenLabsAudio && this.speakAnalyser) {
        this.speakAnalyser.getByteFrequencyData(this.speakBins);
        const len = this.speakBins.length;
        const bassEnd = Math.max(1, Math.floor(len * 0.18));
        const trebleStart = Math.floor(len * 0.45);
        let sum = 0;
        let bassSum = 0;
        let trebleSum = 0;
        for (let i = 0; i < len; i++) {
          const v = this.speakBins[i] / 255;
          sum += v;
          if (i < bassEnd) bassSum += v;
          if (i >= trebleStart) trebleSum += v;
        }
        const level = Math.min(1, (sum / len) * 2.8);
        const bass = Math.min(1, (bassSum / bassEnd) * 2.2);
        const treble = Math.min(1, (trebleSum / Math.max(1, len - trebleStart)) * 3.0);
        out.speakLevel = level;
        out.speakBass = bass;
        out.speakTreble = treble;
        out.listenLevel = 0;
        return;
      }

      const t = (performance.now() - this.speakStartMs) * 0.001;
      const env =
        0.52 +
        0.24 * Math.sin(t * 7.8) +
        0.16 * Math.sin(t * 13.4 + 0.9) +
        0.08 * Math.sin(t * 21.1 + 2.1);
      this.speakWordPulse = Math.max(0, this.speakWordPulse * 0.9);
      const energy = Math.min(1, Math.max(0.18, env * 0.85 + this.speakWordPulse * 0.35));
      out.speakLevel = energy;
      out.speakBass = Math.min(1, energy * (0.85 + 0.25 * Math.sin(t * 5.2)));
      out.speakTreble = Math.min(1, energy * (0.65 + 0.35 * Math.abs(Math.cos(t * 16.5))));
      out.listenLevel = 0;
      return;
    }

    out.speakLevel = 0;
    out.speakBass = 0;
    out.speakTreble = 0;

    if (this.isListening && this.analyser) {
      this.analyser.getByteFrequencyData(this.bins);
      let sum = 0;
      const len = this.bins.length;
      for (let i = 0; i < len; i++) {
        sum += this.bins[i] / 255;
      }
      out.listenLevel = Math.min(1, (sum / len) * 3.0);
    } else if (this.isListening) {
      const t = performance.now() * 0.004;
      out.listenLevel = 0.22 + 0.1 * Math.sin(t);
    } else {
      out.listenLevel = 0;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopSpeaking();
      this.stopListening();
    }
  }

  async startListening(callbacks: {
    onInterim: (text: string) => void;
    onFinal: (text: string) => void;
    onEnd: () => void;
    onError: (message: string) => void;
  }): Promise<boolean> {
    if (this.muted) return false;
    this.stopSpeaking();
    this.stopListening();

    // Prefer native Android SpeechRecognizer (with EXTRA_PREFER_OFFLINE) inside the APK
    if (typeof window !== 'undefined' && typeof window.AndroidBridge?.startNativeListening === 'function') {
      this.isListening = true;
      this.usingNativeRecognition = true;
      let deliveredFinal = false;

      window.onNativeSpeechInterim = (text) => {
        if (text && text.trim()) {
          callbacks.onInterim(text.trim());
        }
      };

      window.onNativeSpeechFinal = (text) => {
        deliveredFinal = true;
        this.clearNativeSpeechCallbacks();
        this.isListening = false;
        this.usingNativeRecognition = false;
        this.cleanupAudioInput();
        if (text && text.trim()) {
          callbacks.onFinal(text.trim());
        } else {
          callbacks.onEnd();
        }
      };

      window.onNativeSpeechError = (message) => {
        this.isListening = false;
        this.usingNativeRecognition = false;
        this.clearNativeSpeechCallbacks();
        this.cleanupAudioInput();
        callbacks.onError(message || 'Voice input error.');
      };

      window.onNativeSpeechEnd = () => {
        const hadFinal = deliveredFinal;
        this.isListening = false;
        this.usingNativeRecognition = false;
        this.clearNativeSpeechCallbacks();
        this.cleanupAudioInput();
        if (!hadFinal) {
          callbacks.onEnd();
        }
      };

      try {
        const started = window.AndroidBridge.startNativeListening();
        if (started) return true;
        this.clearNativeSpeechCallbacks();
        this.isListening = false;
        this.usingNativeRecognition = false;
        return false;
      } catch {
        this.clearNativeSpeechCallbacks();
        this.isListening = false;
        this.usingNativeRecognition = false;
        callbacks.onError('Unable to start native voice recognition.');
        return false;
      }
    }

    const w = window as WindowWithSpeech;
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      callbacks.onError('Voice recognition is not supported in this browser. You can type your message instead.');
      return false;
    }

    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.micStream = stream;
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') await ctx.resume();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        const source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);
        this.audioCtx = ctx;
        this.analyser = analyser;
        this.sourceNode = source;
        this.bins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      }
    } catch {
      // Speech recognition may still work even if AnalyserNode capture fails.
    }

    const recognition = new SpeechRec();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = this.voiceLanguage === 'ta' ? 'ta-IN' : 'en-IN';
    this.isListening = true;
    this.recognition = recognition;

    let deliveredFinal = false;

    recognition.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }
      if (interim.trim()) {
        callbacks.onInterim(interim.trim());
      }
      if (finalChunk.trim()) {
        deliveredFinal = true;
        callbacks.onFinal(finalChunk.trim());
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        callbacks.onError('Microphone permission denied. Enable microphone access to use voice.');
      } else {
        callbacks.onError(`Voice input error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      this.cleanupAudioInput();
      this.isListening = false;
      this.recognition = null;
      if (!deliveredFinal) {
        callbacks.onEnd();
      }
    };

    try {
      recognition.start();
      return true;
    } catch {
      this.cleanupAudioInput();
      this.isListening = false;
      this.recognition = null;
      callbacks.onError('Unable to start voice recognition.');
      return false;
    }
  }

  private clearNativeSpeechCallbacks(): void {
    if (typeof window === 'undefined') return;
    delete window.onNativeSpeechInterim;
    delete window.onNativeSpeechFinal;
    delete window.onNativeSpeechError;
    delete window.onNativeSpeechEnd;
  }

  stopListening(): void {
    this.isListening = false;
    if (this.usingNativeRecognition) {
      this.usingNativeRecognition = false;
      this.clearNativeSpeechCallbacks();
      try {
        window.AndroidBridge?.stopNativeListening?.();
      } catch {
        // ignore stop race
      }
    }
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore stop race
      }
    }
    this.cleanupAudioInput();
  }

  private cleanupAudioInput(): void {
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }

  private cleanupSpeakAudio(): void {
    this.usingElevenLabsAudio = false;
    if (this.speakSource) {
      try {
        this.speakSource.onended = null;
        this.speakSource.stop();
      } catch {
        // already stopped
      }
      try {
        this.speakSource.disconnect();
      } catch {
        // ignore
      }
      this.speakSource = null;
    }
    if (this.speakAnalyser) {
      try {
        this.speakAnalyser.disconnect();
      } catch {
        // ignore
      }
      this.speakAnalyser = null;
    }
    if (this.speakAudioCtx) {
      void this.speakAudioCtx.close().catch(() => {});
      this.speakAudioCtx = null;
    }
  }

  private canUseNetwork(): boolean {
    if (typeof navigator !== 'undefined' && navigator.onLine === true) return true;
    try {
      return window.AndroidBridge?.isNetworkAvailable?.() === true;
    } catch {
      return false;
    }
  }

  private async playElevenLabsAudio(
    cleaned: string,
    runId: number,
    callbacks: { onStart?: () => void; onEnd?: () => void }
  ): Promise<boolean> {
    const apiKey = this.elevenLabsApiKey.trim();
    if (!apiKey || !this.canUseNetwork()) return false;

    const voiceId = this.activeVoiceId || getActiveVoiceId(this.honorific, this.voiceLanguage);
    const controller = new AbortController();
    this.speakAbortController = controller;

    let audioBytes: ArrayBuffer | null = null;

    for (const modelId of ELEVENLABS_MODELS) {
      if (runId !== this.speakRunId || this.muted) return true;
      try {
        const res = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
          {
            method: 'POST',
            headers: {
              'xi-api-key': apiKey,
              Accept: 'audio/mpeg',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              text: cleaned,
              model_id: modelId,
              voice_settings: {
                stability: 0.45,
                similarity_boost: 0.8,
              },
            }),
            signal: controller.signal,
          }
        );

        if (res.ok) {
          audioBytes = await res.arrayBuffer();
          break;
        }
        // Auth/quota errors won't succeed on fallback model
        if (res.status === 401 || res.status === 402 || res.status === 429) {
          break;
        }
      } catch {
        if (controller.signal.aborted || runId !== this.speakRunId) {
          return true;
        }
      }
    }

    if (this.speakAbortController === controller) {
      this.speakAbortController = null;
    }

    if (runId !== this.speakRunId || this.muted) return true;
    if (!audioBytes || audioBytes.byteLength === 0) return false;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (runId !== this.speakRunId || this.muted) {
        void ctx.close().catch(() => {});
        return true;
      }

      const decoded = await ctx.decodeAudioData(audioBytes.slice(0));
      if (runId !== this.speakRunId || this.muted) {
        void ctx.close().catch(() => {});
        return true;
      }

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.68;

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(analyser);
      analyser.connect(ctx.destination);

      this.speakAudioCtx = ctx;
      this.speakAnalyser = analyser;
      this.speakSource = source;
      this.speakBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.usingElevenLabsAudio = true;
      this.isSpeaking = true;
      this.speakStartMs = performance.now();

      source.onended = () => {
        if (runId !== this.speakRunId) return;
        this.isSpeaking = false;
        this.cleanupSpeakAudio();
        callbacks.onEnd?.();
      };

      callbacks.onStart?.();
      source.start(0);
      return true;
    } catch {
      this.cleanupSpeakAudio();
      return false;
    }
  }

  private speakFallbackTts(
    cleaned: string,
    callbacks: { onStart?: () => void; onEnd?: () => void }
  ): void {
    // Prefer native Android TextToSpeech inside the compiled APK
    if (typeof window.AndroidBridge?.speak === 'function') {
      this.usingElevenLabsAudio = false;
      this.isSpeaking = true;
      this.speakStartMs = performance.now();
      this.speakWordPulse = 0.8;
      callbacks.onStart?.();
      try {
        window.AndroidBridge.speak(cleaned);
      } catch {
        this.isSpeaking = false;
        this.speakWordPulse = 0;
        callbacks.onEnd?.();
        return;
      }

      const startedAt = performance.now();
      const maxDurationMs = Math.min(120_000, Math.max(4_000, cleaned.length * 140));
      let sawSpeaking = false;

      this.nativeTtsPollTimer = window.setInterval(() => {
        if (!this.isSpeaking) {
          if (this.nativeTtsPollTimer !== null) {
            window.clearInterval(this.nativeTtsPollTimer);
            this.nativeTtsPollTimer = null;
          }
          return;
        }
        const elapsed = performance.now() - startedAt;
        const stillSpeaking = window.AndroidBridge?.isSpeaking?.();
        if (stillSpeaking === true) {
          sawSpeaking = true;
          this.speakWordPulse = 0.72;
          return;
        }
        const shouldFinish =
          (sawSpeaking && stillSpeaking === false) ||
          (stillSpeaking === false && elapsed > 1800) ||
          elapsed > maxDurationMs;

        if (shouldFinish) {
          if (this.nativeTtsPollTimer !== null) {
            window.clearInterval(this.nativeTtsPollTimer);
            this.nativeTtsPollTimer = null;
          }
          this.isSpeaking = false;
          this.speakWordPulse = 0;
          callbacks.onEnd?.();
        }
      }, 160);
      return;
    }

    if (!('speechSynthesis' in window)) {
      callbacks.onEnd?.();
      return;
    }

    const isFemale = this.honorific === "ma'am";
    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.rate = isFemale ? 1.0 : 0.92;
    utterance.pitch = isFemale ? 1.08 : 0.72;
    utterance.volume = 1.0;

    const isTamilScript = this.voiceLanguage === 'ta' || /[\u0B80-\u0BFF]/.test(cleaned);
    const voices = window.speechSynthesis.getVoices();
    const preferred = isTamilScript
      ? voices.find((v) => v.lang.toLowerCase().startsWith('ta-in')) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('ta'))
      : isFemale
        ? voices.find((v) =>
            /en-in-x-ena|en-in-x-enc|en-gb-x-gba|en-gb-x-gbc|en-us-x-iog|en-us-x-sfg|Google UK English Female|Samantha|Victoria|Karen|Moira|Zira|Aria|Jenny|female|woman/i.test(
              v.name
            )
          ) ||
          voices.find((v) => v.lang.startsWith('en-GB')) ||
          voices.find((v) => v.lang.startsWith('en-IN')) ||
          voices.find((v) => v.lang.startsWith('en'))
        : voices.find((v) => {
            const lower = v.name.toLowerCase();
            if (lower.includes('female') || lower.includes('woman')) return false;
            return /en-in-x-end|en-in-x-ene|en-gb-x-gbb|en-gb-x-gbd|en-us-x-iom|en-us-x-iol|Google UK English Male|Daniel|Arthur|George|Brian|Ryan|Alex|David|Guy|\bmale\b|\bman\b/i.test(
              v.name
            );
          }) ||
          voices.find((v) => v.lang.startsWith('en-GB')) ||
          voices.find((v) => v.lang.startsWith('en-IN')) ||
          voices.find((v) => v.lang.startsWith('en'));

    if (preferred) {
      utterance.voice = preferred;
      utterance.lang = preferred.lang;
    } else if (isTamilScript) {
      utterance.lang = 'ta-IN';
    }

    utterance.onstart = () => {
      this.usingElevenLabsAudio = false;
      this.isSpeaking = true;
      this.speakStartMs = performance.now();
      this.speakWordPulse = 0.7;
      callbacks.onStart?.();
    };

    utterance.onboundary = () => {
      this.speakWordPulse = 0.95;
    };

    const finish = () => {
      this.isSpeaking = false;
      this.speakWordPulse = 0;
      callbacks.onEnd?.();
    };

    utterance.onend = finish;
    utterance.onerror = finish;

    window.speechSynthesis.speak(utterance);
  }

  speak(
    text: string,
    callbacks: { onStart?: () => void; onEnd?: () => void }
  ): void {
    if (this.muted || typeof window === 'undefined') {
      callbacks.onEnd?.();
      return;
    }

    this.stopSpeaking();

    const cleaned = text
      .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*?<\/SACHU_ANIMATION>/gi, ' An interactive animation is displayed on your screen. ')
      .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*$/gi, ' An interactive animation is displayed on your screen. ')
      .replace(/<\/?EXAM_PAGE\b[^>]*>/gi, ' ')
      .replace(/```mermaid[\s\S]*?```/gi, ' A visual flowchart is displayed on your screen. ')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\|/g, ' ')
      .replace(/[*_`#>\[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) {
      callbacks.onEnd?.();
      return;
    }

    const runId = ++this.speakRunId;

    if (!this.forceNativeTts && this.elevenLabsApiKey.trim() && this.canUseNetwork()) {
      callbacks.onStart?.();
      void this.playElevenLabsAudio(cleaned, runId, callbacks).then((handled) => {
        if (handled || runId !== this.speakRunId || this.muted) return;
        this.speakFallbackTts(cleaned, callbacks);
      });
      return;
    }

    this.speakFallbackTts(cleaned, callbacks);
  }

  stopSpeaking(): void {
    this.speakRunId += 1;
    this.isSpeaking = false;
    this.speakWordPulse = 0;
    if (this.speakAbortController) {
      try {
        this.speakAbortController.abort();
      } catch {
        // ignore abort race
      }
      this.speakAbortController = null;
    }
    this.cleanupSpeakAudio();
    if (this.nativeTtsPollTimer !== null) {
      window.clearInterval(this.nativeTtsPollTimer);
      this.nativeTtsPollTimer = null;
    }
    if (typeof window !== 'undefined') {
      try {
        window.AndroidBridge?.stopSpeaking?.();
      } catch {
        // ignore native stop race
      }
      if ('speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore cancel error
        }
      }
    }
  }

  dispose(): void {
    this.stopListening();
    this.stopSpeaking();
  }
}
