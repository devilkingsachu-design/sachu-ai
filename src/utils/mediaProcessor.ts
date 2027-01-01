export interface ProcessedImageResult {
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface ProcessedVideoStoryboardResult {
  dataUrl: string;
  frameCount: number;
  durationSec: number;
  sizeBytes: number;
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  const base64Len = dataUrl.length - commaIdx - 1;
  return Math.floor((base64Len * 3) / 4);
}

/**
 * Compresses any image File/Blob to a crisp JPEG Base64 data URL capped at maxDim (default 1280px).
 * Keeps Android WebView memory low and ensures fast OpenRouter Vision uploads.
 */
export async function compressImageToJpegBase64(
  file: File,
  maxDim = 1280,
  quality = 0.84
): Promise<ProcessedImageResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image file.'));
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width || 640;
    const naturalH = img.naturalHeight || img.height || 480;
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas context unavailable for image compression.');
    }

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    // Explicitly free backing buffer for WebView stability
    canvas.width = 0;
    canvas.height = 0;

    return {
      dataUrl,
      width: targetW,
      height: targetH,
      sizeBytes: estimateBase64Bytes(dataUrl),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function formatVideoTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

/**
 * Extracts `frameCount` (default 16) evenly-spaced HD frames from t=0.05*duration to
 * t=0.95*duration onto an offscreen 4×4 canvas trajectory grid (1600×1200 JPEG at 0.85 quality),
 * labeled F1..F16 in the top-left corner of each tile.
 * Never uses FileReader.readAsDataURL(); uses URL.createObjectURL + 3s metadata timeout +
 * Promise.race 600ms per-seek timeout so 20–100 MB phone videos never hang or crash WebView RAM.
 */
export async function extractVideoStoryboardFrames(
  file: File,
  frameCount = 16,
  quality = 0.85
): Promise<ProcessedVideoStoryboardResult> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        video.onloadedmetadata = null;
        video.onerror = null;
        fn();
      };
      const timeout = window.setTimeout(() => {
        done(() => reject(new Error('Timed out reading video metadata (3s).')));
      }, 3000);
      video.onloadedmetadata = () => done(resolve);
      video.onerror = () => done(() => reject(new Error('Could not decode this video format.')));
    });

    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const vidW = video.videoWidth || 640;
    const vidH = video.videoHeight || 360;

    const cols = 4;
    const rows = Math.max(1, Math.ceil(frameCount / cols));
    const canvasWidth = 1600;
    const canvasHeight = 1200;
    const tileW = Math.floor(canvasWidth / cols);
    const tileH = Math.floor(canvasHeight / rows);

    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas context unavailable for video frame extraction.');
    }

    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const startTime = durationSec * 0.05;
    const endTime = durationSec * 0.95;
    const span = Math.max(0, endTime - startTime);

    for (let i = 0; i < frameCount; i++) {
      const ratio = frameCount > 1 ? i / (frameCount - 1) : 0;
      const targetTime =
        durationSec <= 0.1
          ? 0
          : Math.min(durationSec - 0.02, Math.max(0, startTime + ratio * span));

      // Wrap each seek in Promise.race with a 600ms timeout so Android WebView never hangs on skipped seeks
      const seekPromise = new Promise<void>((resolve) => {
        const onSeeked = () => {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked, { once: true });
        try {
          video.currentTime = targetTime;
        } catch {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }
      });

      const timeoutPromise = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 600);
      });

      await Promise.race([seekPromise, timeoutPromise]);

      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * tileW;
      const y = row * tileH;

      // Preserve aspect ratio with clean letterboxing inside each 400x300 tile
      ctx.fillStyle = '#020617';
      ctx.fillRect(x, y, tileW, tileH);
      const srcAspect = vidW / Math.max(1, vidH);
      const tileAspect = tileW / Math.max(1, tileH);
      let drawW = tileW;
      let drawH = tileH;
      let offsetX = 0;
      let offsetY = 0;
      if (srcAspect > tileAspect) {
        drawH = Math.round(tileW / srcAspect);
        offsetY = Math.floor((tileH - drawH) / 2);
      } else {
        drawW = Math.round(tileH * srcAspect);
        offsetX = Math.floor((tileW - drawW) / 2);
      }

      try {
        ctx.drawImage(video, x + offsetX, y + offsetY, drawW, drawH);
      } catch {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x, y, tileW, tileH);
      }

      // Thin grid border for sharp F1..F16 visual separation
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, tileW - 2, tileH - 2);

      // Crisp F1..F16 badge in the top-left corner of each tile
      const label = `F${i + 1}`;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
      ctx.fillRect(x + 6, y + 6, 48, 26);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 6, y + 6, 48, 26);
      ctx.fillStyle = '#67e8f9';
      ctx.font = 'bold 16px monospace';
      ctx.fillText(label, x + 14, y + 24);
    }

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 0;
    canvas.height = 0;

    return {
      dataUrl,
      frameCount,
      durationSec,
      sizeBytes: estimateBase64Bytes(dataUrl),
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
