import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  FileText,
  RefreshCw,
  ScanSearch,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { VisionScanMode } from '../types/assistant';

interface VisionScannerModalProps {
  open: boolean;
  initialMode: VisionScanMode;
  onClose: () => void;
  onCapture: (imageDataUrl: string, mode: VisionScanMode) => void;
}

const MAX_DIMENSION = 1280;

function readFileAsJpegDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const rawUrl = String(reader.result ?? '');
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height, 1));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function VisionScannerModal({
  open,
  initialMode,
  onClose,
  onCapture,
}: VisionScannerModalProps) {
  const [mode, setMode] = useState<VisionScanMode>(initialMode);
  const [cameraState, setCameraState] = useState<'loading' | 'live' | 'fallback'>('loading');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);
  const mountedOpenRef = useRef(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopStream();
    setCameraState('loading');
    setCameraError(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('fallback');
      setCameraError(
        'In-app camera stream is unavailable in this browser. Tap Retry Camera or choose a photo.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (!mountedOpenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraState('live');
    } catch {
      if (!mountedOpenRef.current) return;
      setCameraState('fallback');
      setCameraError(
        'Camera permission was denied or busy. Tap Retry Camera to grant access in-app.'
      );
    }
  }, [stopStream]);

  useEffect(() => {
    if (!open) {
      mountedOpenRef.current = false;
      stopStream();
      return;
    }
    mountedOpenRef.current = true;
    setMode(initialMode);
    void startCamera();

    return () => {
      mountedOpenRef.current = false;
      stopStream();
    };
  }, [initialMode, open, startCamera, stopStream]);

  const handleRetryCamera = useCallback(() => {
    try {
      window.AndroidBridge?.requestCameraPermission?.();
    } catch {
      // ignore outside APK
    }
    setCameraState('loading');
    window.setTimeout(() => {
      if (mountedOpenRef.current) {
        void startCamera();
      }
    }, 380);
  }, [startCamera]);

  const handleCaptureFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || capturing) return;
    setCapturing(true);
    try {
      const scale = Math.min(1, MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight, 1));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      stopStream();
      onCapture(dataUrl, mode);
    } finally {
      setCapturing(false);
    }
  }, [capturing, mode, onCapture, stopStream]);

  const handleFallbackFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setCapturing(true);
      try {
        const dataUrl = await readFileAsJpegDataUrl(file);
        stopStream();
        onCapture(dataUrl, mode);
      } catch {
        setCameraError('Could not load the selected photo. Please try again.');
      } finally {
        setCapturing(false);
      }
    },
    [mode, onCapture, stopStream]
  );

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Iron Man Optical Vision Scanner"
      className="fixed inset-0 z-50 flex flex-col bg-black"
    >
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        onChange={handleFallbackFile}
        className="hidden"
      />

      {/* Full-screen live optical camera viewport */}
      <div className="relative flex-1 overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover transition-opacity duration-300 ${
            cameraState === 'live' ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Subtle optical vignette & tactical cyan grid */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'radial-gradient(circle at center, transparent 48%, rgba(2, 8, 18, 0.78) 100%), linear-gradient(to right, rgba(34, 211, 238, 0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(34, 211, 238, 0.06) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 44px 44px, 44px 44px',
          }}
        />

        {/* Top HUD telemetry bar */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 px-4 pt-4">
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-cyan-300/35 bg-[#040B14]/80 px-3 py-2 backdrop-blur-md">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-300/40 bg-cyan-400/15 text-cyan-200 shadow-[0_0_14px_rgba(34,211,238,0.35)]">
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <div>
              <p
                className="text-[10px] font-bold tracking-[0.2em] text-cyan-200 uppercase"
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                {cameraState === 'live' ? 'OPTICAL MATRIX: LOCKED' : 'OPTICAL MATRIX: INIT'}
              </p>
              <p className="text-[10px] text-slate-300">
                {mode === 'notes'
                  ? 'Mode: Notes → Study Guide / PDF'
                  : 'Mode: Identify & Explain Target'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            aria-label="Close Optical Scanner"
            className="pointer-events-auto inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-cyan-300/30 bg-[#040B14]/80 text-cyan-100 backdrop-blur-md transition-colors hover:border-cyan-300/70 hover:bg-cyan-400/15"
          >
            <X className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
        </div>

        {/* Live Iron Man HUD Reticle + Rotating Rings + Laser Scanline */}
        {cameraState === 'live' && (
          <div className="pointer-events-none absolute inset-6 top-20 bottom-44 z-10 sm:inset-10 sm:top-20 sm:bottom-44">
            {/* Corner Glowing Reticle Brackets */}
            <span className="absolute top-0 left-0 h-9 w-9 rounded-tl-xl border-t-2 border-l-2 border-cyan-300 shadow-[-2px_-2px_12px_rgba(34,211,238,0.55)]" />
            <span className="absolute top-0 right-0 h-9 w-9 rounded-tr-xl border-t-2 border-r-2 border-cyan-300 shadow-[2px_-2px_12px_rgba(34,211,238,0.55)]" />
            <span className="absolute bottom-0 left-0 h-9 w-9 rounded-bl-xl border-b-2 border-l-2 border-cyan-300 shadow-[-2px_2px_12px_rgba(34,211,238,0.55)]" />
            <span className="absolute bottom-0 right-0 h-9 w-9 rounded-br-xl border-b-2 border-r-2 border-cyan-300 shadow-[2px_2px_12px_rgba(34,211,238,0.55)]" />

            {/* Telemetry tags inside corners */}
            <span
              className="absolute top-1.5 left-3 text-[9px] font-semibold tracking-[0.18em] text-cyan-300/90 uppercase"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              ARC-OPTIC // LIVE
            </span>
            <span
              className="absolute top-1.5 right-3 text-[9px] font-semibold tracking-[0.18em] text-cyan-300/90 uppercase"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              1280P · REAR CAM
            </span>
            <span
              className="absolute bottom-1.5 left-3 text-[9px] font-semibold tracking-[0.18em] text-cyan-300/80 uppercase"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              TARGET LOCK: ACTIVE
            </span>
            <span
              className="absolute right-3 bottom-1.5 text-[9px] font-semibold tracking-[0.18em] text-cyan-300/80 uppercase"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              SACHU HUD v4.2
            </span>

            {/* Central Concentric Rotating Reticle Crosshair */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
              <div className="relative flex h-36 w-36 items-center justify-center sm:h-44 sm:w-44">
                <div
                  className="absolute inset-0 rounded-full border border-dashed border-cyan-300/55 shadow-[0_0_24px_rgba(34,211,238,0.22)]"
                  style={{ animation: 'hudSpinSlow 18s linear infinite' }}
                />
                <div
                  className="absolute inset-4 rounded-full border-2 border-t-cyan-300 border-r-transparent border-b-sky-400/80 border-l-transparent"
                  style={{ animation: 'hudSpinReverse 9s linear infinite' }}
                />
                <div className="h-14 w-14 rounded-full border border-cyan-200/45 bg-cyan-400/5" />
                <span className="absolute h-5 w-px bg-cyan-300/90" />
                <span className="absolute h-px w-5 bg-cyan-300/90" />
                <span className="h-1.5 w-1.5 rounded-full bg-cyan-200 shadow-[0_0_10px_rgba(34,211,238,1)]" />
              </div>
            </div>

            {/* Smooth top-to-bottom glowing laser scanline sweep */}
            <div
              className="absolute inset-x-1 h-0.5 bg-gradient-to-r from-transparent via-cyan-300 to-transparent shadow-[0_0_18px_3px_rgba(34,211,238,0.8)]"
              style={{ animation: 'laserSweep 2.6s ease-in-out infinite' }}
            >
              <div className="h-6 w-full -translate-y-3 bg-gradient-to-b from-transparent via-cyan-400/15 to-transparent" />
            </div>
          </div>
        )}

        {/* Loading overlay */}
        {cameraState === 'loading' && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="relative flex h-20 w-20 items-center justify-center">
              <div
                className="absolute inset-0 rounded-full border-2 border-t-cyan-300 border-r-transparent border-b-cyan-400/40 border-l-transparent"
                style={{ animation: 'hudSpinSlow 1.4s linear infinite' }}
              />
              <Camera className="h-7 w-7 text-cyan-200" aria-hidden="true" />
            </div>
            <p
              className="text-xs font-semibold tracking-[0.22em] text-cyan-200 uppercase"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              Initializing Optical Feed…
            </p>
          </div>
        )}

        {/* Permission denied / unavailable in-app fallback (never forces external camera) */}
        {cameraState === 'fallback' && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-cyan-300/40 bg-cyan-400/15 text-cyan-200 shadow-[0_0_24px_rgba(34,211,238,0.28)]">
              <Camera className="h-7 w-7" aria-hidden="true" />
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-slate-200">
              {cameraError || 'Grant camera permission to open the live in-app optical scanner.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleRetryCamera}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-cyan-300/70 bg-cyan-400/20 px-5 py-2.5 text-xs font-semibold tracking-[0.08em] text-white uppercase shadow-[0_0_24px_rgba(34,211,238,0.3)] transition-colors hover:bg-cyan-400/30"
              >
                <RefreshCw className="h-4 w-4 text-cyan-200" aria-hidden="true" />
                Retry Camera
              </button>
              <button
                type="button"
                onClick={() => fallbackInputRef.current?.click()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2.5 text-xs font-semibold tracking-[0.06em] text-slate-200 transition-colors hover:bg-white/15"
              >
                <Upload className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                Pick Image
              </button>
            </div>
          </div>
        )}

        {/* Bottom HUD Controls Dock over camera */}
        <div className="pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3 border-t border-cyan-300/20 bg-gradient-to-t from-[#02060D] via-[#040B14]/92 to-[#040B14]/65 px-4 pt-3 pb-6 backdrop-blur-md">
          {/* Mode Toggles */}
          <div className="inline-flex rounded-xl border border-cyan-300/30 bg-[#07111C]/90 p-1">
            <button
              type="button"
              onClick={() => setMode('explain')}
              aria-pressed={mode === 'explain'}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold tracking-[0.04em] transition-all ${
                mode === 'explain'
                  ? 'border border-cyan-300/65 bg-cyan-400/20 text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.25)]'
                  : 'border border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <ScanSearch className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              Explain / Identify
            </button>
            <button
              type="button"
              onClick={() => setMode('notes')}
              aria-pressed={mode === 'notes'}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold tracking-[0.04em] transition-all ${
                mode === 'notes'
                  ? 'border border-cyan-300/65 bg-cyan-400/20 text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.25)]'
                  : 'border border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <FileText className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              Scan Notes to Study Guide / PDF
            </button>
          </div>

          {/* Primary Capture + Utility Buttons */}
          <div className="flex w-full max-w-md items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-300/45 hover:bg-white/10"
            >
              <Upload className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              Upload
            </button>

            <button
              type="button"
              disabled={cameraState !== 'live' || capturing}
              onClick={handleCaptureFrame}
              className="inline-flex h-12 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-cyan-200/80 bg-cyan-400/25 px-4 text-xs font-bold tracking-[0.1em] text-white uppercase shadow-[0_0_28px_rgba(34,211,238,0.38)] transition-all hover:bg-cyan-400/35 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Sparkles className="h-4 w-4 text-cyan-200" aria-hidden="true" />
              {capturing ? 'Analyzing…' : 'Capture & Analyze'}
            </button>

            <button
              type="button"
              onClick={handleRetryCamera}
              title="Retry Camera"
              className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-300/45 hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              Retry
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
