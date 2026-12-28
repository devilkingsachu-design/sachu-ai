/**
 * Real-time browser voice engine:
 * - Microphone level telemetry via Web Audio API AnalyserNode
 * - Speech recognition via Web Speech API (SpeechRecognition / webkitSpeechRecognition)
 * - Spoken responses via SpeechSynthesis TTS with dynamic speech-reactive orb telemetry
 */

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

  private isListening = false;
  private usingNativeRecognition = false;
  private isSpeaking = false;
  private muted = false;
  private speakStartMs = 0;
  private speakWordPulse = 0;
  private nativeTtsPollTimer: number | null = null;

  /**
   * Samples live Web Audio API AnalyserNode (when listening) and rhythmic
   * syllable cadence (when SpeechSynthesis TTS is speaking) with zero allocations.
   */
  sampleTelemetry(out: VoiceAudioTelemetry): void {
    out.active = this.isListening || this.isSpeaking;
    out.isSpeaking = this.isSpeaking;

    if (this.isSpeaking && !this.muted) {
      const t = (performance.now() - this.speakStartMs) * 0.001;
      // Smooth multi-harmonic vocal envelope reflecting active SpeechSynthesis cadence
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
      // Gentle subtle pulse while native Android SpeechRecognizer handles mic hardware directly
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

    // Start Web Audio API AnalyserNode for real-time mic hologram sync (optional best-effort)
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
    recognition.lang = 'en-US';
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

  speak(
    text: string,
    callbacks: { onStart?: () => void; onEnd?: () => void }
  ): void {
    if (this.muted || typeof window === 'undefined') {
      callbacks.onEnd?.();
      return;
    }

    this.stopSpeaking();

    const cleaned = text.replace(/[*_`#>\[\]]/g, '').trim();
    if (!cleaned) {
      callbacks.onEnd?.();
      return;
    }

    // Prefer native Android TextToSpeech inside the compiled APK for guaranteed deep voice output
    if (typeof window.AndroidBridge?.speak === 'function') {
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

    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.rate = 0.95;
    utterance.pitch = 0.85;
    utterance.volume = 1.0;

    // Detect Tamil script vs English/Tanglish and prefer a deep, calm, authoritative voice
    const isTamilScript = /[\u0B80-\u0BFF]/.test(cleaned);
    const voices = window.speechSynthesis.getVoices();
    const preferred = isTamilScript
      ? voices.find((v) => v.lang.toLowerCase().startsWith('ta-in')) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('ta'))
      : voices.find((v) =>
          /Google UK English Male|Daniel|Arthur|George|Brian|Ryan|Alex|David|Guy/i.test(v.name)
        ) ||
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

  stopSpeaking(): void {
    this.isSpeaking = false;
    this.speakWordPulse = 0;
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
