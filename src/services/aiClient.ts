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
  StoredSettings,
  UserHonorific,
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
 * Returns the active Gemini API key strictly from user-owned storage first
 * (`sachu_user_gemini_api_key`), falling back to `import.meta.env.VITE_GEMINI_API_KEY`
 * only if present.
 */
export function getActiveGeminiApiKey(): string {
  try {
    const userKey = (localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ?? '').trim();
    if (userKey) return userKey;
  } catch {
    // ignore storage access issues
  }
  const envKey = String(import.meta.env?.VITE_GEMINI_API_KEY ?? '').trim();
  return envKey;
}

export function syncCurrentVoiceConfig(settings: Pick<StoredSettings, 'elevenLabsApiKey' | 'honorific'>): void {
  try {
    const apiKey = (settings.elevenLabsApiKey ?? '').trim();
    const honorific = settings.honorific === "ma'am" ? "ma'am" : 'sir';
    const voiceId = getVoiceIdForHonorific(honorific);
    const label = formatHonorificLabel(honorific);
    window.AndroidBridge?.setHonorific?.(label);
    window.AndroidBridge?.syncVoiceConfig?.(apiKey, voiceId, label);
    window.AndroidBridge?.syncGeminiApiKey?.(getActiveGeminiApiKey());
  } catch {
    // ignore bridge sync errors outside APK
  }
}

export function loadStoredSettings(): StoredSettings {
  const geminiKey = getActiveGeminiApiKey();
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
    if (val) {
      localStorage.setItem(STORAGE_KEYS.GEMINI_API_KEY, val);
      localStorage.removeItem(STORAGE_KEYS.SKIP_API_ONBOARDING);
    } else {
      localStorage.removeItem(STORAGE_KEYS.GEMINI_API_KEY);
      localStorage.removeItem(STORAGE_KEYS.LEGACY_GEMINI_API_KEY);
    }
    try {
      window.AndroidBridge?.syncGeminiApiKey?.(val);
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
  localStorage.removeItem(STORAGE_KEYS.LEGACY_GEMINI_API_KEY);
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

    const systemPrompt = `${buildSystemPrompt(settings.honorific)}${formatMemoryVaultForSystemPrompt()}`;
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
      content: `${buildSystemPrompt(settings.honorific)}${formatMemoryVaultForSystemPrompt()}`,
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
