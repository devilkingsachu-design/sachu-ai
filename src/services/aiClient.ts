import {
  BRANDING,
  DEFAULT_GEMINI_MODEL,
  OPENROUTER_DEFAULT_MODEL,
  STORAGE_KEYS,
  buildSystemPrompt,
  formatHonorificLabel,
  getStoredHonorific,
  getVoiceIdForHonorific,
} from '../config/branding';
import { formatMemoryVaultForSystemPrompt } from './memoryVault';
import type {
  AIProvider,
  ChatAttachment,
  ChatMessage,
  GeminiModelId,
  QuizQuestion,
  QuizSessionData,
  ReferenceImage,
  StoredSettings,
  UserHonorific,
  VisionScanMode,
} from '../types/assistant';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const GEMINI_FALLBACK_MODELS = ['gemini-3-flash', 'gemini-3.5-flash-lite'] as const;

export const PREVIEW_PROXY_INFO_NOTE =
  'Gemini key saved (AI Studio preview blocks direct Google API calls; works natively in APK or use OpenRouter in preview).';

export function isProxyGenerationDisabled(message: string): boolean {
  return message.toUpperCase().includes('PROXY_GENERATION_DISABLED');
}

export function formatCloudCongestedReply(
  honorific: UserHonorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  return `Cloud neural link is congested at the moment, ${label}, though all local device systems remain fully operational.`;
}

export function isGeminiOverloadError(status: number, message: string): boolean {
  if (status === 503 || status === 429) return true;
  return /\b(503|429|high demand|overloaded|resource_exhausted|rate limit|quota|temporarily unavailable|service unavailable|try again later|busy)\b/i.test(
    message
  );
}

export function isGeminiModelUnavailableError(status: number, message: string): boolean {
  if (status === 404) return true;
  return /\b(404|not_found|no longer available|not found for api version|is not supported for generatecontent|deprecated|retired)\b/i.test(
    message
  );
}

export class AllGeminiModelsBusyError extends Error {
  readonly code = 'GEMINI_OVERLOADED';
  constructor(message: string) {
    super(message);
    this.name = 'AllGeminiModelsBusyError';
  }
}

export function isAllGeminiModelsBusyError(err: unknown): boolean {
  if (err instanceof AllGeminiModelsBusyError) return true;
  if (err instanceof Error) {
    return isGeminiOverloadError(0, err.message) || isGeminiModelUnavailableError(0, err.message);
  }
  return false;
}

export function isCloudBusyOrUnavailableError(err: unknown): boolean {
  if (isAllGeminiModelsBusyError(err)) return true;
  if (err instanceof Error) {
    return /\b(high demand|overloaded|temporarily unavailable|service unavailable|network error|failed to fetch|timed out|timeout|aborted|offline)\b/i.test(
      err.message
    );
  }
  return false;
}

/**
 * Loads user-owned settings strictly from device localStorage.
 * Zero default API keys are ever hardcoded or bundled.
 */
/**
 * Reads the built-in Gemini API key directly from VITE_GEMINI_API_KEY or
 * process.env.GEMINI_API_KEY on startup.
 */
function getEnvGeminiApiKey(): string {
  const viteKey = String(import.meta.env?.VITE_GEMINI_API_KEY ?? '').trim();
  if (viteKey) return viteKey;
  if (typeof process !== 'undefined' && process.env?.GEMINI_API_KEY) {
    return String(process.env.GEMINI_API_KEY).trim();
  }
  return '';
}

export function syncCurrentVoiceConfig(settings: Pick<StoredSettings, 'elevenLabsApiKey' | 'honorific'>): void {
  try {
    const apiKey = (settings.elevenLabsApiKey ?? '').trim();
    const honorific = settings.honorific === "ma'am" ? "ma'am" : 'sir';
    const voiceId = getVoiceIdForHonorific(honorific);
    const label = formatHonorificLabel(honorific);
    window.AndroidBridge?.setHonorific?.(label);
    window.AndroidBridge?.syncVoiceConfig?.(apiKey, voiceId, label);
    const geminiKey =
      getEnvGeminiApiKey() ||
      (localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ?? '').trim();
    window.AndroidBridge?.syncGeminiApiKey?.(geminiKey);
  } catch {
    // ignore bridge sync errors outside APK
  }
}

export function loadStoredSettings(): StoredSettings {
  const geminiKey =
    getEnvGeminiApiKey() ||
    (localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ?? '').trim();
  const openRouterKey = (localStorage.getItem(STORAGE_KEYS.OPENROUTER_API_KEY) ?? '').trim();
  const elevenLabsApiKey = (localStorage.getItem(STORAGE_KEYS.ELEVENLABS_API_KEY) ?? '').trim();
  const rawProvider = localStorage.getItem(STORAGE_KEYS.PRIMARY_PROVIDER);
  const provider: AIProvider =
    rawProvider === 'openrouter' || rawProvider === 'gemini'
      ? rawProvider
      : geminiKey
        ? 'gemini'
        : openRouterKey
          ? 'openrouter'
          : 'gemini';

  const rawModel = localStorage.getItem(STORAGE_KEYS.GEMINI_MODEL);
  const geminiModel: GeminiModelId =
    rawModel === 'gemini-3-flash' ||
    rawModel === 'gemini-3.5-flash' ||
    rawModel === 'gemini-3.5-flash-lite'
      ? rawModel
      : DEFAULT_GEMINI_MODEL;

  if (rawModel && rawModel !== geminiModel) {
    localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, geminiModel);
  }

  const wakeWordEnabled =
    localStorage.getItem(STORAGE_KEYS.WAKE_WORD_ENABLED) === 'true';

  const nativeWhisper = window.AndroidBridge?.getWhisperNotificationsEnabled?.();
  const storedWhisper = localStorage.getItem(STORAGE_KEYS.WHISPER_NOTIFICATIONS);
  const whisperNotificationsEnabled =
    typeof nativeWhisper === 'boolean'
      ? nativeWhisper
      : storedWhisper === 'true';

  const nativeFitnessHud = window.AndroidBridge?.getWallpaperFitnessHud?.();
  const storedFitnessHud = localStorage.getItem(STORAGE_KEYS.WALLPAPER_FITNESS_HUD);
  const wallpaperFitnessHudEnabled =
    typeof nativeFitnessHud === 'boolean'
      ? nativeFitnessHud
      : storedFitnessHud !== 'false';

  const honorific: UserHonorific = getStoredHonorific();

  const nativeSecretCode = window.AndroidBridge?.getSecretDialCode?.()?.trim() ?? '';
  const storedSecretCode = (localStorage.getItem(STORAGE_KEYS.SECRET_DIAL_CODE) ?? '').trim();
  const secretDialCode = (storedSecretCode || nativeSecretCode || '77777').replace(/[^0-9*#]/g, '') || '77777';

  return {
    geminiKey,
    openRouterKey,
    elevenLabsApiKey,
    provider,
    geminiModel,
    wakeWordEnabled,
    whisperNotificationsEnabled,
    wallpaperFitnessHudEnabled,
    honorific,
    secretDialCode,
  };
}

export function saveStoredSettings(next: Partial<StoredSettings>): void {
  if (next.geminiKey !== undefined) {
    const val = next.geminiKey.trim();
    if (val) localStorage.setItem(STORAGE_KEYS.GEMINI_API_KEY, val);
    else localStorage.removeItem(STORAGE_KEYS.GEMINI_API_KEY);
    try {
      window.AndroidBridge?.syncGeminiApiKey?.(val || getEnvGeminiApiKey());
    } catch {
      // ignore outside APK
    }
  }
  if (next.openRouterKey !== undefined) {
    const val = next.openRouterKey.trim();
    if (val) localStorage.setItem(STORAGE_KEYS.OPENROUTER_API_KEY, val);
    else localStorage.removeItem(STORAGE_KEYS.OPENROUTER_API_KEY);
  }
  if (next.elevenLabsApiKey !== undefined) {
    const val = next.elevenLabsApiKey.trim();
    if (val) localStorage.setItem(STORAGE_KEYS.ELEVENLABS_API_KEY, val);
    else localStorage.removeItem(STORAGE_KEYS.ELEVENLABS_API_KEY);
  }
  if (next.provider !== undefined) {
    localStorage.setItem(STORAGE_KEYS.PRIMARY_PROVIDER, next.provider);
  }
  if (next.geminiModel !== undefined) {
    localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, next.geminiModel);
  }
  if (next.wakeWordEnabled !== undefined) {
    localStorage.setItem(
      STORAGE_KEYS.WAKE_WORD_ENABLED,
      next.wakeWordEnabled ? 'true' : 'false'
    );
    window.AndroidBridge?.setWakeWordEnabled?.(next.wakeWordEnabled);
  }
  if (next.whisperNotificationsEnabled !== undefined) {
    localStorage.setItem(
      STORAGE_KEYS.WHISPER_NOTIFICATIONS,
      next.whisperNotificationsEnabled ? 'true' : 'false'
    );
    window.AndroidBridge?.setWhisperNotificationsEnabled?.(next.whisperNotificationsEnabled);
  }
  if (next.wallpaperFitnessHudEnabled !== undefined) {
    localStorage.setItem(
      STORAGE_KEYS.WALLPAPER_FITNESS_HUD,
      next.wallpaperFitnessHudEnabled ? 'true' : 'false'
    );
    window.AndroidBridge?.setWallpaperFitnessHud?.(next.wallpaperFitnessHudEnabled);
  }
  if (next.honorific !== undefined) {
    localStorage.setItem(STORAGE_KEYS.USER_HONORIFIC, next.honorific);
  }
  if (next.secretDialCode !== undefined) {
    const cleaned = next.secretDialCode.replace(/[^0-9*#]/g, '').trim();
    const finalCode = cleaned || '77777';
    localStorage.setItem(STORAGE_KEYS.SECRET_DIAL_CODE, finalCode);
    try {
      window.AndroidBridge?.setSecretDialCode?.(finalCode);
    } catch {
      // ignore outside APK
    }
  }
  if (next.elevenLabsApiKey !== undefined || next.honorific !== undefined) {
    const apiKey =
      next.elevenLabsApiKey !== undefined
        ? next.elevenLabsApiKey.trim()
        : (localStorage.getItem(STORAGE_KEYS.ELEVENLABS_API_KEY) ?? '').trim();
    const honorific = next.honorific !== undefined ? next.honorific : getStoredHonorific();
    syncCurrentVoiceConfig({ elevenLabsApiKey: apiKey, honorific });
  }
}

export function clearStoredKeys(): void {
  localStorage.removeItem(STORAGE_KEYS.GEMINI_API_KEY);
  localStorage.removeItem(STORAGE_KEYS.OPENROUTER_API_KEY);
  localStorage.removeItem(STORAGE_KEYS.ELEVENLABS_API_KEY);
  syncCurrentVoiceConfig({ elevenLabsApiKey: '', honorific: getStoredHonorific() });
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function decodeBase64Text(base64: string): string {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?:
    | {
        message?: string;
        code?: number;
        status?: string;
      }
    | string;
}

interface OpenRouterResponsePayload {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

function extractGeminiText(data: GeminiResponsePayload): string {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

function extractGeminiErrorMessage(
  data: GeminiResponsePayload,
  rawText: string,
  status: number
): string {
  if (typeof data?.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  if (data?.error && typeof data.error === 'object' && data.error.message) {
    return data.error.message;
  }
  if (rawText.trim()) {
    return rawText.trim();
  }
  return `Gemini returned HTTP ${status}.`;
}

/**
 * Executes Gemini REST POST requests through native Kotlin `AndroidBridge.httpPost`
 * when running inside the Android APK, falling back to browser `fetch()` on the web.
 */
async function postGeminiJson(
  url: string,
  payload: unknown
): Promise<{ ok: boolean; status: number; data: GeminiResponsePayload; errorMessage?: string }> {
  const jsonBody = JSON.stringify(payload);

  if (typeof window !== 'undefined' && typeof window.AndroidBridge?.httpPost === 'function') {
    const rawText = window.AndroidBridge.httpPost(url, jsonBody);
    let data: GeminiResponsePayload = {};
    try {
      data = JSON.parse(rawText) as GeminiResponsePayload;
    } catch {
      return {
        ok: false,
        status: 500,
        data: {},
        errorMessage: rawText.trim() || 'Invalid response returned from Android HTTP bridge.',
      };
    }

    if (data?.error) {
      const code =
        typeof data.error === 'object' && typeof data.error.code === 'number'
          ? data.error.code
          : 500;
      return {
        ok: false,
        status: code,
        data,
        errorMessage: extractGeminiErrorMessage(data, rawText, code),
      };
    }

    return { ok: true, status: 200, data };
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: jsonBody,
  });

  const rawText = await response.text().catch(() => '');
  let data: GeminiResponsePayload = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as GeminiResponsePayload;
    } catch {
      data = {};
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      data,
      errorMessage: extractGeminiErrorMessage(data, rawText, response.status),
    };
  }

  return { ok: true, status: response.status, data };
}

async function postGeminiWithFallback(
  apiKey: string,
  preferredModel: string,
  payload: unknown
): Promise<{
  ok: boolean;
  status: number;
  data: GeminiResponsePayload;
  errorMessage?: string;
  modelUsed: string;
  allBusy?: boolean;
}> {
  const models: string[] = [];
  for (const m of [preferredModel, ...GEMINI_FALLBACK_MODELS]) {
    if (m && !models.includes(m)) models.push(m);
  }

  let lastRes: { ok: boolean; status: number; data: GeminiResponsePayload; errorMessage?: string } = {
    ok: false,
    status: 503,
    data: {},
    errorMessage: 'All Gemini models are temporarily busy.',
  };
  let sawOnlyOverload = false;

  for (let i = 0; i < models.length; i++) {
    const modelId = models[i];
    const url = `${GEMINI_API_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await postGeminiJson(url, payload);
    if (res.ok) {
      return { ...res, modelUsed: modelId };
    }

    lastRes = res;
    const msg = res.errorMessage ?? `Gemini returned HTTP ${res.status}.`;
    if (isProxyGenerationDisabled(msg)) {
      return { ...res, modelUsed: modelId, allBusy: false };
    }

    const overload = isGeminiOverloadError(res.status, msg);
    const unavailable = isGeminiModelUnavailableError(res.status, msg);
    if (overload || unavailable) {
      sawOnlyOverload = true;
      // Immediately retry with the next fallback model in chain (`gemini-3.5-flash-lite`)
      if (i < models.length - 1) {
        continue;
      }
      return { ...res, modelUsed: modelId, allBusy: sawOnlyOverload };
    }

    // Non-recoverable error (e.g., invalid API key) stops chain immediately
    return { ...res, modelUsed: modelId, allBusy: false };
  }

  return { ...lastRes, modelUsed: models[models.length - 1], allBusy: sawOnlyOverload };
}

export interface ApiKeyValidationResult {
  ok: boolean;
  message: string;
  savedInPreview?: boolean;
}

/**
 * Validates the user's API key directly against Google Gemini (via native AndroidBridge
 * when available, else browser fetch) or OpenRouter (100% direct browser fetch).
 */
export async function validateApiKey(
  provider: AIProvider,
  apiKey: string,
  geminiModel: GeminiModelId = DEFAULT_GEMINI_MODEL
): Promise<ApiKeyValidationResult> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return { ok: false, message: 'Please paste a valid API key first.' };
  }

  try {
    if (provider === 'gemini') {
      const res = await postGeminiWithFallback(trimmedKey, geminiModel, {
        contents: [{ parts: [{ text: 'Reply OK' }] }],
      });

      if (!res.ok) {
        const apiError = res.errorMessage ?? `Gemini returned HTTP ${res.status}.`;
        if (isProxyGenerationDisabled(apiError) && trimmedKey.startsWith('AIza')) {
          return {
            ok: true,
            savedInPreview: true,
            message: PREVIEW_PROXY_INFO_NOTE,
          };
        }
        return {
          ok: false,
          message: apiError,
        };
      }

      return { ok: true, message: `Verified with ${res.modelUsed}.` };
    }

    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
        'X-Title': BRANDING.APP_NAME,
      },
      body: JSON.stringify({
        model: OPENROUTER_DEFAULT_MODEL,
        messages: [{ role: 'user', content: 'Reply OK' }],
        max_tokens: 16,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as OpenRouterResponsePayload;

    if (!response.ok) {
      const apiError = data?.error?.message;
      return {
        ok: false,
        message: apiError || `OpenRouter returned HTTP ${response.status}.`,
      };
    }

    return { ok: true, message: 'Verified with OpenRouter (Free).' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error while validating API key.';
    if (provider === 'gemini' && isProxyGenerationDisabled(message) && trimmedKey.startsWith('AIza')) {
      return {
        ok: true,
        savedInPreview: true,
        message: PREVIEW_PROXY_INFO_NOTE,
      };
    }
    return { ok: false, message };
  }
}

export interface SendMessageParams {
  settings: StoredSettings;
  history: ChatMessage[];
  prompt: string;
  imageDataUrl?: string;
  attachment?: ChatAttachment;
}

const DEFAULT_ATTACHMENT_PROMPT =
  'Please read this uploaded image or document carefully and solve or explain any question or notes step by step.';

/**
 * Sends text or multimodal vision/document queries directly from the browser/WebView via
 * native fetch() using strictly the user's own localStorage API key.
 */
export async function sendAssistantMessage({
  settings,
  history,
  prompt,
  imageDataUrl,
  attachment,
}: SendMessageParams): Promise<string> {
  const activeAttachment: ChatAttachment | undefined =
    attachment ??
    (imageDataUrl
      ? { kind: 'image', name: 'image', mimeType: 'image/jpeg', dataUrl: imageDataUrl }
      : undefined);

  const activeProvider: AIProvider =
    settings.provider === 'openrouter' && settings.openRouterKey
      ? 'openrouter'
      : settings.geminiKey
        ? 'gemini'
        : settings.openRouterKey
          ? 'openrouter'
          : settings.provider;

  if (activeProvider === 'gemini') {
    const apiKey = settings.geminiKey.trim();
    if (!apiKey) {
      throw new Error('No Google Gemini API key saved. Open Settings to configure your key.');
    }

    const contents: Array<{
      role: 'user' | 'model';
      parts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }>;
    }> = [];

    for (const msg of history.slice(-10)) {
      const parts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }> = [];
      const histDataUrl = msg.attachment?.dataUrl ?? msg.imageDataUrl;
      if (histDataUrl) {
        const parsed = parseDataUrl(histDataUrl);
        if (parsed) {
          parts.push({
            inline_data: {
              mime_type: msg.attachment?.mimeType || parsed.mimeType,
              data: parsed.base64,
            },
          });
        }
      }
      if (msg.text) {
        parts.push({ text: msg.text });
      }
      if (parts.length > 0) {
        contents.push({
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts,
        });
      }
    }

    const userParts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }> = [];
    if (activeAttachment) {
      const parsed = parseDataUrl(activeAttachment.dataUrl);
      if (parsed) {
        userParts.push({
          inline_data: {
            mime_type: activeAttachment.mimeType || parsed.mimeType,
            data: parsed.base64,
          },
        });
      }
    }
    userParts.push({
      text: prompt.trim() || (activeAttachment ? DEFAULT_ATTACHMENT_PROMPT : ''),
    });
    contents.push({ role: 'user', parts: userParts });

    const systemPrompt = `${buildSystemPrompt(settings.honorific)}${STUDY_EXPLANATION_INSTRUCTION}${formatMemoryVaultForSystemPrompt()}`;
    const res = await postGeminiWithFallback(apiKey, settings.geminiModel, {
      system_instruction: {
        parts: [{ text: systemPrompt }],
      },
      contents,
    });

    if (!res.ok) {
      const apiError = res.errorMessage ?? `Gemini returned HTTP ${res.status}.`;
      if (isProxyGenerationDisabled(apiError)) {
        throw new Error(
          'AI Studio preview blocks direct Google API calls (PROXY_GENERATION_DISABLED). Switch to OpenRouter in preview, or install the Android APK to run Gemini natively.'
        );
      }
      if (res.allBusy || isGeminiOverloadError(res.status, apiError) || isGeminiModelUnavailableError(res.status, apiError)) {
        throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
      }
      throw new Error(apiError);
    }

    const text = extractGeminiText(res.data);
    if (!text) {
      throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
    }
    return text;
  }

  // OpenRouter (Free) via direct native fetch()
  const openRouterKey = settings.openRouterKey.trim();
  if (!openRouterKey) {
    throw new Error('No OpenRouter API key saved. Open Settings to configure your key.');
  }

  const messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
  }> = [
    {
      role: 'system',
      content: `${buildSystemPrompt(settings.honorific)}${STUDY_EXPLANATION_INSTRUCTION}${formatMemoryVaultForSystemPrompt()}`,
    },
  ];

  for (const msg of history.slice(-10)) {
    messages.push({
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: msg.text,
    });
  }

  const effectivePrompt = prompt.trim() || (activeAttachment ? DEFAULT_ATTACHMENT_PROMPT : '');

  if (activeAttachment?.kind === 'image') {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: effectivePrompt },
        { type: 'image_url', image_url: { url: activeAttachment.dataUrl } },
      ],
    });
  } else if (activeAttachment?.kind === 'document') {
    const parsed = parseDataUrl(activeAttachment.dataUrl);
    const mime = (activeAttachment.mimeType || parsed?.mimeType || '').toLowerCase();
    if (mime.includes('pdf') || activeAttachment.name.toLowerCase().endsWith('.pdf')) {
      throw new Error(
        'PDF documents are read natively by Google Gemini. Switch Primary AI Provider to Google Gemini in Settings to analyze PDF notes.'
      );
    }
    const textContent = parsed ? decodeBase64Text(parsed.base64) : '';
    messages.push({
      role: 'user',
      content: `${effectivePrompt}\n\n[Attached document: ${activeAttachment.name}]\n${textContent.slice(0, 24000)}`,
    });
  } else {
    messages.push({ role: 'user', content: effectivePrompt });
  }

  const response = await fetch(OPENROUTER_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openRouterKey}`,
      'Content-Type': 'application/json',
      'X-Title': BRANDING.APP_NAME,
    },
    body: JSON.stringify({
      model: OPENROUTER_DEFAULT_MODEL,
      messages,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as OpenRouterResponsePayload;
  if (!response.ok) {
    const errMsg = data?.error?.message || `OpenRouter returned HTTP ${response.status}.`;
    if (isGeminiOverloadError(response.status, errMsg) || isGeminiModelUnavailableError(response.status, errMsg)) {
      throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
    }
    throw new Error(errMsg);
  }

  const text = (data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) {
    throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
  }
  return text;
}

export interface JsonPlannerParams {
  settings: StoredSettings;
  systemPrompt: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
}

/**
 * Requests structured JSON output from the user's configured Gemini model
 * (via native AndroidBridge.httpPost in APK or browser fetch on web), with
 * OpenRouter JSON fallback if only OpenRouter is configured.
 */
export async function callJsonPlanner({
  settings,
  systemPrompt,
  userPrompt,
  responseSchema,
}: JsonPlannerParams): Promise<string> {
  const activeProvider: AIProvider =
    settings.provider === 'openrouter' && settings.openRouterKey
      ? 'openrouter'
      : settings.geminiKey
        ? 'gemini'
        : settings.openRouterKey
          ? 'openrouter'
          : settings.provider;

  if (activeProvider === 'gemini') {
    const apiKey = settings.geminiKey.trim();
    if (!apiKey) {
      throw new Error('No Google Gemini API key saved.');
    }
    const res = await postGeminiWithFallback(apiKey, settings.geminiModel, {
      system_instruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema,
        temperature: 0.1,
      },
    });

    if (!res.ok) {
      const msg = res.errorMessage ?? `Gemini planner returned HTTP ${res.status}.`;
      if (res.allBusy) {
        throw new AllGeminiModelsBusyError(msg);
      }
      throw new Error(msg);
    }

    const text = extractGeminiText(res.data);
    if (!text) {
      throw new Error('Empty JSON plan received from Gemini.');
    }
    return text;
  }

  const openRouterKey = settings.openRouterKey.trim();
  if (!openRouterKey) {
    throw new Error('No API key configured for action planning.');
  }

  const response = await fetch(OPENROUTER_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openRouterKey}`,
      'Content-Type': 'application/json',
      'X-Title': BRANDING.APP_NAME,
    },
    body: JSON.stringify({
      model: OPENROUTER_DEFAULT_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as OpenRouterResponsePayload;
  if (!response.ok) {
    throw new Error(data?.error?.message || `OpenRouter planner returned HTTP ${response.status}.`);
  }
  const text = (data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) {
    throw new Error('Empty JSON plan received from OpenRouter.');
  }
  return text;
}

export const STUDY_EXPLANATION_INSTRUCTION = `

### Structured Explanations, Diagrams & Visual Aids
- For knowledge, study, medical, scientific, technical, or multi-step "how/why/explain" questions, structure your reply clearly like a top tutor:
  - Use Markdown headings (\`##\`, \`###\`), concise bulleted key takeaways, **bold key terms**, and Markdown tables when comparing items.
  - Whenever explaining a process, cycle, pathway, mechanism, anatomy hierarchy, algorithm, or workflow—or when the user asks for a diagram/flowchart—include ONE valid \`\`\`mermaid\`\`\` code block (prefer \`flowchart TD\` or \`flowchart LR\`, simple alphanumeric node IDs, and quoted short labels).
  - Keep every label concise and avoid special HTML tags inside Mermaid blocks.
  - For quick confirmations, greetings, device commands, or short casual replies, stay brief and natural without adding headings or diagrams.

### Strict Ordering & Transport Checkout Policy
- Sachu AI must NEVER claim "Order confirmed", "Transaction complete", or "Ticket booked" in text.
- Always instruct the user to tap a shop or transport card to complete checkout in the respective app (e.g. Swiggy, Zomato, RedBus, TNSTC, or Ixigo).`;

const IMAGE_REQUEST_REGEX =
  /\b(?:show|find|fetch|display|give|send|get)\s+(?:me\s+)?(?:an?\s+|some\s+|the\s+)?(?:reference\s+)?(?:images?|photos?|pictures?|pics?|diagrams?|illustrations?|charts?|anatomy\s+diagram|x-?ray|sketch)\s+(?:of|for|about|showing)\s+([^?.!,\n]+)/i;

const IMAGE_REQUEST_ALT_REGEX =
  /^([^?.!,\n]{3,60}?)\s+(?:image|photo|picture|diagram|illustration|pic)s?\b/i;

export function parseImageSearchQuery(rawInput: string): string | null {
  const cleaned = rawInput.trim();
  if (!cleaned) return null;

  let match = cleaned.match(IMAGE_REQUEST_REGEX);
  if (!match) {
    // Only match short trailing queries like "brachial plexus diagram"
    if (cleaned.split(/\s+/).length <= 8) {
      match = cleaned.match(IMAGE_REQUEST_ALT_REGEX);
    }
  }
  if (!match) return null;

  const topic = match[1]
    .replace(/\b(?:please|thanks|thank you|sachu|sir|ma'am|maam|for me|and explain|with explanation|in detail)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (topic.length < 2) return null;
  return topic.slice(0, 80);
}

interface WikimediaImageInfo {
  thumburl?: string;
  url?: string;
  mime?: string;
  descriptionurl?: string;
}

interface WikimediaPage {
  pageid?: number;
  title?: string;
  imageinfo?: WikimediaImageInfo[];
}

interface WikimediaQueryResponse {
  query?: {
    pages?: Record<string, WikimediaPage>;
  };
}

export async function searchWikimediaReferenceImages(query: string): Promise<ReferenceImage[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    cleanQuery
  )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json&origin=*`;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    const response = await fetch(endpoint, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!response.ok) return [];

    const data = (await response.json()) as WikimediaQueryResponse;
    const pages = Object.values(data?.query?.pages ?? {});
    const results: ReferenceImage[] = [];

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const mime = (info.mime ?? '').toLowerCase();
      if (mime && !mime.startsWith('image/')) continue;
      const thumbnailUrl = info.thumburl || info.url;
      const fullUrl = info.url || info.thumburl;
      if (!thumbnailUrl || !fullUrl) continue;
      const title = (page.title ?? cleanQuery)
        .replace(/^File:/i, '')
        .replace(/\.[a-zA-Z0-9]{2,5}$/, '')
        .replace(/_/g, ' ')
        .trim();
      results.push({
        title: title || cleanQuery,
        thumbnailUrl,
        fullUrl,
        pageUrl: info.descriptionurl,
      });
      if (results.length >= 3) break;
    }

    return results;
  } catch {
    return [];
  }
}

export interface VisionScanParams {
  settings: StoredSettings;
  mode: VisionScanMode;
  imageDataUrl: string;
}

const VISION_EXPLAIN_PROMPT = `Analyze the attached camera frame clearly like an expert tutor.
- Start with a concise 1-sentence direct identification of what is shown (great to speak aloud).
- Follow with clean Markdown headings (\`##\`), bulleted key points, and **bold key terms**.
- If it shows a problem, equation, circuit, anatomical structure, device, or scientific process, explain it step by step and include ONE valid \`\`\`mermaid\`\`\` flowchart (\`flowchart TD\`) when a pathway/process/workflow applies.
- Keep Mermaid labels short and plain text (no HTML tags).`;

const VISION_NOTES_PROMPT = `You are a high-accuracy handwritten & printed notes scanner.
Extract ALL legible text, headings, labels, formulas, definitions, and diagram relationships from the attached photo.
Format the extracted content as a clean, PDF-ready study guide:
- Start with a short 1-sentence summary of the scanned topic.
- Use clear Markdown headings (\`##\`, \`###\`), structured bullet points, **bold key terms**, and Markdown tables when comparisons exist.
- Preserve equations/values accurately (mark any unreadable word as \`[unclear]\` rather than inventing content).
- If the notes contain a flowchart, cycle, pathway, or diagram, recreate it faithfully as ONE valid \`\`\`mermaid\`\`\` block (\`flowchart TD\`).`;

/**
 * Sends a captured camera JPEG frame to Gemini multimodal (`gemini-3-flash` with
 * `gemini-3.5-flash-lite` fallback) for either live object/problem explanation
 * or full handwritten/printed notes extraction into a study guide.
 */
export async function analyzeVisionScan({
  settings,
  mode,
  imageDataUrl,
}: VisionScanParams): Promise<string> {
  const parsed = parseDataUrl(imageDataUrl);
  if (!parsed) {
    throw new Error('Could not read captured image data.');
  }

  const promptText = mode === 'notes' ? VISION_NOTES_PROMPT : VISION_EXPLAIN_PROMPT;
  const activeProvider: AIProvider =
    settings.provider === 'openrouter' && settings.openRouterKey
      ? 'openrouter'
      : settings.geminiKey
        ? 'gemini'
        : settings.openRouterKey
          ? 'openrouter'
          : settings.provider;

  if (activeProvider === 'gemini') {
    const apiKey = settings.geminiKey.trim();
    if (!apiKey) {
      throw new Error('No Google Gemini API key saved. Open Settings to configure your key.');
    }
    const systemPrompt = `${buildSystemPrompt(settings.honorific)}${STUDY_EXPLANATION_INSTRUCTION}`;
    const res = await postGeminiWithFallback(apiKey, 'gemini-3-flash', {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: parsed.mimeType || 'image/jpeg', data: parsed.base64 } },
            { text: promptText },
          ],
        },
      ],
    });
    if (!res.ok) {
      const apiError = res.errorMessage ?? `Gemini vision returned HTTP ${res.status}.`;
      if (isProxyGenerationDisabled(apiError)) {
        throw new Error(
          'AI Studio preview blocks direct Google API calls (PROXY_GENERATION_DISABLED). Switch to OpenRouter in preview, or install the Android APK to run Gemini Vision natively.'
        );
      }
      if (
        res.allBusy ||
        isGeminiOverloadError(res.status, apiError) ||
        isGeminiModelUnavailableError(res.status, apiError)
      ) {
        throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
      }
      throw new Error(apiError);
    }
    const text = extractGeminiText(res.data);
    if (!text) {
      throw new Error('Received an empty response from Gemini Vision.');
    }
    return text;
  }

  const openRouterKey = settings.openRouterKey.trim();
  if (!openRouterKey) {
    throw new Error('No API key configured for Vision Scan.');
  }
  const response = await fetch(OPENROUTER_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openRouterKey}`,
      'Content-Type': 'application/json',
      'X-Title': BRANDING.APP_NAME,
    },
    body: JSON.stringify({
      model: OPENROUTER_DEFAULT_MODEL,
      messages: [
        { role: 'system', content: `${buildSystemPrompt(settings.honorific)}${STUDY_EXPLANATION_INSTRUCTION}` },
        {
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
  });
  const data = (await response.json().catch(() => ({}))) as OpenRouterResponsePayload;
  if (!response.ok) {
    throw new Error(data?.error?.message || `OpenRouter vision returned HTTP ${response.status}.`);
  }
  const text = (data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) {
    throw new Error('Received an empty response from Vision Scan.');
  }
  return text;
}

export interface GenerateQuizParams {
  settings: StoredSettings;
  topic: string;
  sourceContext?: string;
}

const QUIZ_JSON_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    topic: { type: 'STRING' },
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          question: { type: 'STRING' },
          options: {
            type: 'ARRAY',
            items: { type: 'STRING' },
          },
          correctIndex: { type: 'INTEGER' },
          explanation: { type: 'STRING' },
        },
        required: ['question', 'options', 'correctIndex', 'explanation'],
      },
    },
  },
  required: ['topic', 'questions'],
};

/**
 * Generates 5 crisp multiple-choice questions for Interactive Voice & Tap Quiz Mode.
 */
export async function generateQuizQuestions({
  settings,
  topic,
  sourceContext,
}: GenerateQuizParams): Promise<QuizSessionData> {
  const cleanTopic = topic.trim() || 'Key Concepts Review';
  const contextBlock = sourceContext
    ? `\n\nUse this exact study material as the primary source for the quiz:\n${sourceContext.slice(0, 6000)}`
    : '';

  const systemPrompt =
    'You are an expert quiz master. Return valid JSON ONLY matching the requested schema. ' +
    'Generate EXACTLY 5 crisp, fair, conceptually varied multiple-choice questions. ' +
    'Each question MUST have EXACTLY 4 concise answer options (no "A)" or "B." prefixes inside the option text). ' +
    'correctIndex MUST be an integer 0, 1, 2, or 3 pointing to the single correct option. ' +
    'explanation MUST be a single crisp spoken-friendly sentence (max 28 words). ' +
    'Vary correctIndex across the 5 questions so the answer is not always the same letter.';

  const userPrompt = `Create a 5-question multiple-choice quiz on: "${cleanTopic}".${contextBlock}`;

  const rawJson = await callJsonPlanner({
    settings,
    systemPrompt,
    userPrompt,
    responseSchema: QUIZ_JSON_SCHEMA,
  });

  const stripped = rawJson
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let parsed: { topic?: unknown; questions?: unknown[] };
  try {
    parsed = JSON.parse(stripped) as { topic?: unknown; questions?: unknown[] };
  } catch {
    throw new Error('Could not parse quiz questions from the AI response.');
  }

  const rawList = Array.isArray(parsed.questions) ? parsed.questions : [];
  const questions: QuizQuestion[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const qText = typeof rec.question === 'string' ? rec.question.trim() : '';
    const rawOptions = Array.isArray(rec.options) ? rec.options : [];
    const cleanedOptions = rawOptions
      .map((o) =>
        String(o ?? '')
          .replace(/^[A-Da-d][).:\-]\s*/, '')
          .trim()
      )
      .filter(Boolean)
      .slice(0, 4);

    if (!qText || cleanedOptions.length < 4) continue;
    const idxNum = Number(rec.correctIndex);
    const correctIndex =
      Number.isInteger(idxNum) && idxNum >= 0 && idxNum <= 3 ? idxNum : 0;
    const explanation =
      typeof rec.explanation === 'string' && rec.explanation.trim()
        ? rec.explanation.trim()
        : `The correct answer is ${cleanedOptions[correctIndex]}.`;

    questions.push({
      question: qText,
      options: [cleanedOptions[0], cleanedOptions[1], cleanedOptions[2], cleanedOptions[3]],
      correctIndex,
      explanation,
    });
    if (questions.length >= 5) break;
  }

  if (questions.length === 0) {
    throw new Error('No valid quiz questions were generated. Please try again.');
  }

  return {
    topic:
      typeof parsed.topic === 'string' && parsed.topic.trim()
        ? parsed.topic.trim()
        : cleanTopic,
    questions,
  };
}

export interface GroundedDiscoveryParams {
  settings: StoredSettings;
  userPrompt: string;
  expectedSchemaDescription: string;
}

export async function searchGroundedDiscovery({
  settings,
  userPrompt,
  expectedSchemaDescription,
}: GroundedDiscoveryParams): Promise<unknown> {
  const apiKey = settings.geminiKey.trim();
  if (!apiKey) {
    throw new Error('No Google Gemini API key saved. Open Settings to configure your key.');
  }

  const systemInstruction =
    `${buildSystemPrompt(settings.honorific)}\n` +
    `You are a grounded real-time search discovery engine for food, buses, and trains. Use Google Search grounding for real-time accurate info.\n` +
    `You MUST return your structured results as a valid JSON array wrapped strictly inside <SACHU_JSON> and </SACHU_JSON> tags.\n` +
    `Required Schema: ${expectedSchemaDescription}`;

  const payload = {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    tools: [{ googleSearch: {} }],
  };

  const res = await postGeminiWithFallback(apiKey, 'gemini-3-flash', payload);
  if (!res.ok) {
    const apiError = res.errorMessage ?? `Gemini grounded search returned HTTP ${res.status}.`;
    if (res.allBusy || isGeminiOverloadError(res.status, apiError)) {
      throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
    }
    throw new Error(apiError);
  }

  const rawText = extractGeminiText(res.data) || '';
  
  const match = rawText.match(/<SACHU_JSON>([\s\S]*?)<\/SACHU_JSON>/i);
  const jsonString = match ? match[1].trim() : rawText.trim();

  try {
    const cleaned = jsonString
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    return JSON.parse(cleaned);
  } catch {
    const firstBracket = jsonString.indexOf('[');
    const lastBracket = jsonString.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
      try {
        return JSON.parse(jsonString.slice(firstBracket, lastBracket + 1));
      } catch {
        // ignore
      }
    }
    throw new Error('Could not parse structured discovery data from search results.');
  }
}



