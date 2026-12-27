/**
 * Lightweight background wake-word detector listening for "Hey Sachu"
 * via Web Speech API while idle. Automatically pauses during active listening or speech.
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export class SachuWakeWordListener {
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private paused = false;
  private restartTimer: number | null = null;
  private onWake: ((trailingCommand: string) => void) | null = null;
  private lastWakeAt = 0;

  isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  start(onWake: (trailingCommand: string) => void): boolean {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return false;
    this.onWake = onWake;
    this.active = true;
    this.paused = false;
    this.boot();
    return true;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.stopEngine();
    } else if (this.active) {
      this.scheduleRestart(250);
    }
  }

  stop(): void {
    this.active = false;
    this.paused = false;
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.stopEngine();
  }

  private boot(): void {
    if (!this.active || this.paused) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    this.stopEngine();

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';

      rec.onresult = (event) => {
        if (!this.active || this.paused) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0]?.transcript?.trim() ?? '';
          const match = transcript.match(/\b(?:hey\s+sachu|hi\s+sachu|ok\s+sachu|sachu)\b[\s,]*(.*)$/i);
          if (match) {
            const now = Date.now();
            if (now - this.lastWakeAt < 2500) return;
            this.lastWakeAt = now;
            const trailing = (match[1] ?? '').trim();
            this.stopEngine();
            this.onWake?.(trailing);
            return;
          }
        }
      };

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          this.active = false;
        }
      };

      rec.onend = () => {
        this.recognition = null;
        if (this.active && !this.paused) {
          this.scheduleRestart(500);
        }
      };

      this.recognition = rec;
      rec.start();
    } catch {
      this.scheduleRestart(1200);
    }
  }

  private stopEngine(): void {
    if (this.recognition) {
      try {
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // Ignore already-stopped errors
      }
      this.recognition = null;
    }
  }

  private scheduleRestart(delayMs: number): void {
    if (this.restartTimer !== null) window.clearTimeout(this.restartTimer);
    this.restartTimer = window.setTimeout(() => {
      this.restartTimer = null;
      this.boot();
    }, delayMs);
  }
}
