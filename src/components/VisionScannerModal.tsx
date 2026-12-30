import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, FileText, ScanSearch, Upload, X } from 'lucide-react';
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

  useEffect(() => {
    if (!open) {
      stopStream();
      return;
    }
    setMode(initialMode);
    setCameraState('loading');
    setCameraError(null);
    let cancelled = false;

    const startCamera = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (!cancelled) {
          setCameraState('fallback');
          setCameraError('Live camera stream is unavailable here. Use the camera capture button below.');
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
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
        if (!cancelled) {
          setCameraState('fallback');
          setCameraError('Camera access was denied or unavailable. Capture or pick a photo instead.');
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [initialMode, open, stopStream]);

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
        setCameraError('Could not load the captured photo. Please try again.');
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
      aria-label="Vision Scanner"
      className="fixed inset-0 z-50 flex flex-col bg-[#03070D]/95 backdrop-blur-md"
    >
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFallbackFile}
        className="hidden"
      />

      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-cyan-300/20 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-300/40 bg-cyan-400/15 text-cyan-200">
            <Camera className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <p className="text-xs font-semibold tracking-[0.14em] text-cyan-100 uppercase">
              Vision Scanner
            </p>
            <p className="text-[11px] text-slate-400">
              {mode === 'notes'
                ? 'Capture handwritten or printed notes to clean study guide'
                : 'Point at any object, diagram, or problem to explain'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            stopStream();
            onClose();
          }}
          aria-label="Close scanner"
          className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-white/5 text-slate-200 transition-colors hover:bg-white/15"
        >
          <X className="h-4.5 w-4.5" aria-hidden="true" />
        </button>
      </div>

      {/* Mode toggle bar */}
      <div className="flex justify-center px-4 pt-3">
        <div className="inline-flex rounded-xl border border-cyan-300/25 bg-[#07111C]/90 p-1">
          <button
            type="button"
            onClick={() => setMode('explain')}
            aria-pressed={mode === 'explain'}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold tracking-[0.04em] transition-all ${
              mode === 'explain'
                ? 'border border-cyan-300/60 bg-cyan-400/20 text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.22)]'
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
                ? 'border border-cyan-300/60 bg-cyan-400/20 text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.22)]'
                : 'border border-transparent text-slate-300 hover:text-white'
            }`}
          >
            <FileText className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
            Scan Notes
          </button>
        </div>
      </div>

      {/* Viewfinder area */}
      <div className="relative mx-4 my-4 flex flex-1 items-center justify-center overflow-hidden rounded-2xl border border-cyan-300/30 bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover ${cameraState === 'live' ? 'opacity-100' : 'opacity-0'}`}
        />

        {/* Holographic reticle overlay */}
        {cameraState === 'live' && (
          <div className="pointer-events-none absolute inset-6 sm:inset-10">
            <span className="absolute top-0 left-0 h-8 w-8 rounded-tl-xl border-t-2 border-l-2 border-cyan-300" />
            <span className="absolute top-0 right-0 h-8 w-8 rounded-tr-xl border-t-2 border-r-2 border-cyan-300" />
            <span className="absolute bottom-0 left-0 h-8 w-8 rounded-bl-xl border-b-2 border-l-2 border-cyan-300" />
            <span className="absolute bottom-0 right-0 h-8 w-8 rounded-br-xl border-b-2 border-r-2 border-cyan-300" />
            <div className="absolute inset-x-2 top-1/2 h-px bg-gradient-to-r from-transparent via-cyan-300/75 to-transparent shadow-[0_0_12px_rgba(34,211,238,0.85)]" />
          </div>
        )}

        {cameraState === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <p className="text-xs font-semibold tracking-[0.18em] text-cyan-200 uppercase">
              Starting camera…
            </p>
          </div>
        )}

        {cameraState === 'fallback' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-300/35 bg-cyan-400/10 text-cyan-200">
              <Camera className="h-7 w-7" aria-hidden="true" />
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-slate-200">
              {cameraError || 'Use your device camera or choose a photo to scan.'}
            </p>
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-cyan-300/60 bg-cyan-400/20 px-5 py-2.5 text-xs font-semibold tracking-[0.08em] text-white uppercase shadow-[0_0_24px_rgba(34,211,238,0.28)] transition-colors hover:bg-cyan-400/30"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              Open Camera / Photo
            </button>
          </div>
        )}
      </div>

      {/* Controls footer */}
      <div className="flex items-center justify-center gap-6 px-4 pb-7 pt-1">
        <button
          type="button"
          onClick={() => fallbackInputRef.current?.click()}
          className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-300/45 hover:bg-white/10"
        >
          <Upload className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          Upload
        </button>

        <button
          type="button"
          disabled={cameraState !== 'live' || capturing}
          onClick={handleCaptureFrame}
          aria-label={mode === 'notes' ? 'Capture notes photo' : 'Capture photo to explain'}
          className="flex h-18 w-18 cursor-pointer items-center justify-center rounded-full border-2 border-cyan-200 bg-cyan-400/20 p-1.5 shadow-[0_0_32px_rgba(34,211,238,0.45)] transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
        >
          <span className="h-full w-full rounded-full bg-white transition-colors hover:bg-cyan-100" />
        </button>

        <button
          type="button"
          onClick={() => {
            stopStream();
            onClose();
          }}
          className="inline-flex h-12 cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
