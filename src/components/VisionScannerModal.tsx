import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Maximize,
  Mic,
  MicOff,
  Scan,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { scanImageWithGeminiVision } from '../services/aiClient';
import { SachuVoiceEngine } from '../services/voiceEngine';
import type { StoredSettings } from '../types/assistant';
import { OrbAvatar } from './OrbAvatar';

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se';

interface VisionScannerModalProps {
  imageDataUrl: string;
  settings: StoredSettings;
  voiceEngine: SachuVoiceEngine | null;
  onClose: () => void;
  onReplaceImage: (dataUrl: string) => void;
  onScanComplete: (resultText: string, croppedDataUrl: string, question: string) => void;
}

const DEFAULT_CROP: CropRect = { x: 0.14, y: 0.22, w: 0.72, h: 0.44 };
const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const MIN_CROP_SIZE = 0.08;
const QUICK_PROMPTS = ['What is this?', 'Translate', 'Solve this'];

export function VisionScannerModal({
  imageDataUrl,
  settings,
  voiceEngine,
  onClose,
  onReplaceImage,
  onScanComplete,
}: VisionScannerModalProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const filePickerRef = useRef<HTMLInputElement | null>(null);

  const [crop, setCrop] = useState<CropRect>(DEFAULT_CROP);
  const [question, setQuestion] = useState('');
  const [scanning, setScanning] = useState(false);
  const [listening, setListening] = useState(false);
  const [resultText, setResultText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [imgBox, setImgBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

  const dragStateRef = useRef<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startCrop: CropRect;
    boxWidth: number;
    boxHeight: number;
  } | null>(null);

  const isFullScreen =
    crop.x <= 0.005 && crop.y <= 0.005 && crop.w >= 0.99 && crop.h >= 0.99;

  const measureImageBox = useCallback(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img || !img.naturalWidth || !img.naturalHeight) return;
    const stageRect = stage.getBoundingClientRect();
    const imgAspect = img.naturalWidth / img.naturalHeight;
    const stageAspect = stageRect.width / Math.max(1, stageRect.height);

    let width = stageRect.width;
    let height = stageRect.height;
    let left = 0;
    let top = 0;

    if (imgAspect > stageAspect) {
      width = stageRect.width;
      height = width / imgAspect;
      top = (stageRect.height - height) / 2;
    } else {
      height = stageRect.height;
      width = height * imgAspect;
      left = (stageRect.width - width) / 2;
    }

    setImgBox({ left, top, width, height });
  }, []);

  useEffect(() => {
    measureImageBox();
    window.addEventListener('resize', measureImageBox);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureImageBox) : null;
    if (stageRef.current) ro?.observe(stageRef.current);
    return () => {
      window.removeEventListener('resize', measureImageBox);
      ro?.disconnect();
    };
  }, [imageDataUrl, measureImageBox]);

  useEffect(() => {
    setResultText(null);
    setErrorText(null);
  }, [imageDataUrl]);

  const startDrag = (handle: DragHandle, e: React.PointerEvent) => {
    if (!imgBox) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragStateRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
      boxWidth: Math.max(1, imgBox.width),
      boxHeight: Math.max(1, imgBox.height),
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    e.preventDefault();
    const dx = (e.clientX - drag.startClientX) / drag.boxWidth;
    const dy = (e.clientY - drag.startClientY) / drag.boxHeight;
    const s = drag.startCrop;

    let nx = s.x;
    let ny = s.y;
    let nw = s.w;
    let nh = s.h;

    if (drag.handle === 'move') {
      nx = Math.min(1 - s.w, Math.max(0, s.x + dx));
      ny = Math.min(1 - s.h, Math.max(0, s.y + dy));
    } else {
      if (drag.handle === 'nw' || drag.handle === 'sw') {
        const right = s.x + s.w;
        nx = Math.min(right - MIN_CROP_SIZE, Math.max(0, s.x + dx));
        nw = right - nx;
      } else {
        nw = Math.min(1 - s.x, Math.max(MIN_CROP_SIZE, s.w + dx));
      }

      if (drag.handle === 'nw' || drag.handle === 'ne') {
        const bottom = s.y + s.h;
        ny = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, s.y + dy));
        nh = bottom - ny;
      } else {
        nh = Math.min(1 - s.y, Math.max(MIN_CROP_SIZE, s.h + dy));
      }
    }

    setCrop({ x: nx, y: ny, w: nw, h: nh });
  };

  const stopDrag = () => {
    dragStateRef.current = null;
  };

  const cropToBase64Jpeg = async (): Promise<string> => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) {
      return imageDataUrl;
    }

    const sx = Math.round(crop.x * img.naturalWidth);
    const sy = Math.round(crop.y * img.naturalHeight);
    const sw = Math.max(1, Math.round(crop.w * img.naturalWidth));
    const sh = Math.max(1, Math.round(crop.h * img.naturalHeight));

    const maxDim = 1440;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return imageDataUrl;

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  };

  const handleScan = async (overridePrompt?: string) => {
    if (!imageDataUrl || scanning) return;
    const effectivePrompt = (overridePrompt ?? question).trim() || 'What is this? Identify, translate, or explain it clearly.';
    setScanning(true);
    setErrorText(null);
    setResultText(null);

    try {
      const croppedDataUrl = await cropToBase64Jpeg();
      const reply = await scanImageWithGeminiVision({
        settings,
        imageDataUrl: croppedDataUrl,
        prompt: effectivePrompt,
      });
      setResultText(reply);
      onScanComplete(reply, croppedDataUrl, effectivePrompt);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to scan the selected region.');
    } finally {
      setScanning(false);
    }
  };

  const handleToggleVoicePrompt = async () => {
    if (!voiceEngine) return;
    if (listening) {
      voiceEngine.stopListening();
      setListening(false);
      return;
    }
    setListening(true);
    const started = await voiceEngine.startListening({
      onInterim: (text) => setQuestion(text),
      onFinal: (text) => {
        setListening(false);
        setQuestion(text);
      },
      onEnd: () => setListening(false),
      onError: () => setListening(false),
    });
    if (!started) setListening(false);
  };

  const handlePickFallbackImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onReplaceImage(reader.result);
        setCrop(DEFAULT_CROP);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sachu Vision Scanner"
      className="fixed inset-0 z-50 flex flex-col bg-[#04060A]/98 text-white"
      style={{ fontFamily: "'Outfit', system-ui, -apple-system, sans-serif" }}
    >
      {/* Header */}
      <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-[#070B11] px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          <OrbAvatar size={26} />
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold tracking-[0.2em] text-cyan-100 sm:text-sm">
              SACHU VISION SCANNER
            </h2>
            <p
              className="text-[10px] tracking-[0.16em] text-slate-400"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {scanning ? 'ANALYZING REGION…' : 'DRAG BOX · GEMINI 2.5 FLASH'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCrop(isFullScreen ? DEFAULT_CROP : FULL_CROP)}
            className={`flex h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium tracking-[0.08em] transition-colors ${
              isFullScreen
                ? 'border-cyan-300/75 bg-cyan-400/20 text-cyan-100'
                : 'border-white/15 bg-black/50 text-slate-200 hover:border-cyan-300/40 hover:text-cyan-100'
            }`}
          >
            <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Full Screen</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (listening) voiceEngine?.stopListening();
              onClose();
            }}
            aria-label="Close Vision Scanner"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/50 text-slate-300 transition-colors hover:border-white/30 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Screenshot & Interactive Crop Stage */}
      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black p-3 select-none"
        onPointerMove={handlePointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
      >
        {imageDataUrl ? (
          <>
            <img
              ref={imgRef}
              src={imageDataUrl}
              alt="Captured screen for AI scanning"
              draggable={false}
              onLoad={measureImageBox}
              className="max-h-full max-w-full object-contain"
            />

            {imgBox && (
              <div
                className="pointer-events-none absolute overflow-hidden"
                style={{
                  left: imgBox.left,
                  top: imgBox.top,
                  width: imgBox.width,
                  height: imgBox.height,
                }}
              >
                {/* Futuristic Cyan/Silver Scan-Beam Animation */}
                <div
                  aria-hidden="true"
                  className="sachu-scan-beam pointer-events-none absolute inset-x-0 h-[2px] bg-gradient-to-r from-transparent via-cyan-200 to-transparent shadow-[0_0_18px_rgba(103,232,249,0.95),0_0_36px_rgba(226,232,240,0.65)]"
                />

                {/* Dimmed outside scrim around selected crop box */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    boxShadow: 'inset 0 0 0 9999px rgba(2, 6, 14, 0.45)',
                    clipPath: `polygon(0% 0%, 0% 100%, ${crop.x * 100}% 100%, ${crop.x * 100}% ${crop.y * 100}%, ${(crop.x + crop.w) * 100}% ${crop.y * 100}%, ${(crop.x + crop.w) * 100}% ${(crop.y + crop.h) * 100}%, ${crop.x * 100}% ${(crop.y + crop.h) * 100}%, ${crop.x * 100}% 100%, 100% 100%, 100% 0%)`,
                  }}
                />

                {/* Interactive Draggable & Resizable Highlight Box */}
                <div
                  onPointerDown={(e) => startDrag('move', e)}
                  className="pointer-events-auto absolute touch-none border border-cyan-200/90 shadow-[0_0_24px_rgba(34,211,238,0.35),inset_0_0_18px_rgba(226,232,240,0.12)]"
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`,
                    cursor: 'move',
                  }}
                >
                  {/* Four glowing resize corner handles */}
                  <button
                    type="button"
                    aria-label="Resize top-left corner"
                    onPointerDown={(e) => startDrag('nw', e)}
                    className="absolute -top-2.5 -left-2.5 h-6 w-6 cursor-nwse-resize touch-none border-t-[3px] border-l-[3px] border-cyan-200 bg-transparent"
                  />
                  <button
                    type="button"
                    aria-label="Resize top-right corner"
                    onPointerDown={(e) => startDrag('ne', e)}
                    className="absolute -top-2.5 -right-2.5 h-6 w-6 cursor-nesw-resize touch-none border-t-[3px] border-r-[3px] border-cyan-200 bg-transparent"
                  />
                  <button
                    type="button"
                    aria-label="Resize bottom-left corner"
                    onPointerDown={(e) => startDrag('sw', e)}
                    className="absolute -bottom-2.5 -left-2.5 h-6 w-6 cursor-nesw-resize touch-none border-b-[3px] border-l-[3px] border-cyan-200 bg-transparent"
                  />
                  <button
                    type="button"
                    aria-label="Resize bottom-right corner"
                    onPointerDown={(e) => startDrag('se', e)}
                    className="absolute -bottom-2.5 -right-2.5 h-6 w-6 cursor-nwse-resize touch-none border-b-[3px] border-r-[3px] border-cyan-200 bg-transparent"
                  />
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/10 bg-[#0B0F17] p-6 text-center">
            <Scan className="h-8 w-8 text-cyan-300" aria-hidden="true" />
            <h3 className="text-sm font-medium text-white">No Captured Screen Found</h3>
            <p className="text-xs leading-relaxed text-slate-400">
              Long-press the floating Sachu AI logo over any app on Android to capture it, or pick an image below to test the scanner.
            </p>
            <input
              ref={filePickerRef}
              type="file"
              accept="image/*"
              onChange={handlePickFallbackImage}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => filePickerRef.current?.click()}
              className="mt-1 flex h-10 cursor-pointer items-center gap-2 rounded-full bg-white px-4 text-xs font-semibold text-black hover:bg-cyan-100"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Choose Image</span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom Controls & Live Scan Result */}
      <footer className="shrink-0 space-y-2.5 border-t border-white/10 bg-[#070B11] px-4 pt-3 pb-4 sm:px-6">
        {(resultText || errorText) && (
          <div
            role="status"
            className={`max-h-36 overflow-y-auto rounded-2xl border px-3.5 py-2.5 text-xs leading-relaxed ${
              errorText
                ? 'border-rose-400/35 bg-rose-950/35 text-rose-100'
                : 'border-cyan-300/30 bg-[#0C1520] text-slate-100'
            }`}
          >
            {errorText ? (
              <span>{errorText}</span>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.14em] text-cyan-200">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>SCAN RESULT</span>
                </div>
                <p>{resultText}</p>
              </div>
            )}
          </div>
        )}

        {/* Quick-prompt pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
          {QUICK_PROMPTS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={scanning || !imageDataUrl}
              onClick={() => {
                setQuestion(chip);
                void handleScan(chip);
              }}
              className="shrink-0 cursor-pointer rounded-full border border-white/15 bg-black/50 px-3 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-300/50 hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {chip}
            </button>
          ))}
        </div>

        {/* Optional text/voice prompt + primary Scan & Search button */}
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-white/15 bg-[#0E131B] px-3 py-1">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleScan();
                }
              }}
              placeholder="Ask about this area (optional)…"
              disabled={scanning}
              className="h-9 min-w-0 flex-1 bg-transparent text-xs text-white placeholder:text-slate-500 focus:outline-none sm:text-sm"
            />
            <button
              type="button"
              onClick={() => void handleToggleVoicePrompt()}
              aria-label={listening ? 'Stop voice prompt' : 'Speak prompt'}
              className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${
                listening
                  ? 'bg-cyan-400/25 text-cyan-200 ring-1 ring-cyan-300/60'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          </div>

          <button
            type="button"
            disabled={scanning || !imageDataUrl}
            onClick={() => void handleScan()}
            className="flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full bg-cyan-300 px-4 text-xs font-semibold tracking-[0.08em] text-black transition-colors hover:bg-cyan-200 disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-slate-500 sm:px-5"
          >
            {scanning ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Scanning…</span>
              </>
            ) : (
              <>
                <Scan className="h-4 w-4" aria-hidden="true" />
                <span>Scan &amp; Search</span>
              </>
            )}
          </button>
        </div>
      </footer>
    </div>
  );
}
