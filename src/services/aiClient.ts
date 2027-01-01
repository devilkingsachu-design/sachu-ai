import {
  BRANDING,
  DEFAULT_GEMINI_MODEL,
  OPENROUTER_DEFAULT_MODEL,
  STORAGE_KEYS,
  TANGLISH_SYSTEM_INSTRUCTION,
  buildSystemPrompt,
  formatHonorificLabel,
  getActiveVoiceId,
  getStoredHonorific,
  getStoredVoiceLanguage,
} from '../config/branding';
import { formatMemoryVaultForSystemPrompt } from './memoryVault';
import type {
  AIProvider,
  ChatAttachment,
  ChatMessage,
  GeminiModelId,
  PriorityEmailItem,
  QuizQuestion,
  QuizSessionData,
  ReferenceImage,
  StoredSettings,
  TodayEmailItem,
  UserHonorific,
  VisionScanMode,
  VoiceLanguage,
  WhatsAppWhitelistEntry,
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

export function normalizePhoneKey(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits.length >= 7 ? digits : '';
}

function parseStoredWhitelist(raw: string | null): WhatsAppWhitelistEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: WhatsAppWhitelistEntry[] = [];
    for (const item of parsed) {
      const number =
        typeof item === 'string'
          ? item.trim()
          : item && typeof item === 'object' && typeof item.number === 'string'
            ? item.number.trim()
            : '';
      const label =
        item && typeof item === 'object' && typeof item.label === 'string'
          ? item.label.trim()
          : '';
      const key = normalizePhoneKey(number);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(label ? { number, label } : { number });
    }
    return out;
  } catch {
    return [];
  }
}

export function syncWhatsAppAutoReplyConfig(
  enabled: boolean,
  whitelist: WhatsAppWhitelistEntry[]
): void {
  try {
    const numbers = whitelist.map((e) => e.number).filter(Boolean);
    window.AndroidBridge?.setWhatsAppAutoReplyConfig?.(enabled, JSON.stringify(numbers));
  } catch {
    // ignore outside APK
  }
}

export function syncCurrentVoiceConfig(
  settings: Pick<StoredSettings, 'elevenLabsApiKey' | 'honorific'> & {
    voiceLanguage?: VoiceLanguage;
    geminiKey?: string;
    openRouterKey?: string;
    whatsappAutoReplyEnabled?: boolean;
    whatsappAutoReplyWhitelist?: WhatsAppWhitelistEntry[];
  }
): void {
  try {
    const apiKey = (settings.elevenLabsApiKey ?? '').trim();
    const honorific = settings.honorific === "ma'am" ? "ma'am" : 'sir';
    const voiceLanguage: VoiceLanguage =
      settings.voiceLanguage === 'ta'
        ? 'ta'
        : settings.voiceLanguage === 'en'
          ? 'en'
          : getStoredVoiceLanguage();
    const voiceId = getActiveVoiceId(honorific, voiceLanguage);
    const label = formatHonorificLabel(honorific);
    window.AndroidBridge?.setHonorific?.(label);
    window.AndroidBridge?.setVoiceLanguage?.(voiceLanguage);
    window.AndroidBridge?.syncElevenLabsApiKey?.(apiKey);
    window.AndroidBridge?.syncVoiceConfig?.(apiKey, voiceId, label);
    const geminiKey = (
      settings.geminiKey ||
      getEnvGeminiApiKey() ||
      localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ||
      ''
    ).trim();
    window.AndroidBridge?.syncGeminiApiKey?.(geminiKey);
    const openRouterKey = (
      settings.openRouterKey ??
      localStorage.getItem(STORAGE_KEYS.OPENROUTER_API_KEY) ??
      localStorage.getItem('sachu_openrouter_api_key') ??
      ''
    ).trim();
    window.AndroidBridge?.syncOpenRouterApiKey?.(openRouterKey);
    window.AndroidBridge?.syncApiKeys?.(openRouterKey, geminiKey);
    const autoReplyEnabled =
      settings.whatsappAutoReplyEnabled !== undefined
        ? settings.whatsappAutoReplyEnabled
        : localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_ENABLED) === 'true';
    const autoReplyWhitelist =
      settings.whatsappAutoReplyWhitelist !== undefined
        ? settings.whatsappAutoReplyWhitelist
        : parseStoredWhitelist(localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_WHITELIST));
    syncWhatsAppAutoReplyConfig(autoReplyEnabled, autoReplyWhitelist);
  } catch {
    // ignore bridge sync errors outside APK
  }
}

export function loadStoredSettings(): StoredSettings {
  const geminiKey =
    getEnvGeminiApiKey() ||
    (localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ?? '').trim();
  const openRouterKey = (
    localStorage.getItem(STORAGE_KEYS.OPENROUTER_API_KEY) ||
    localStorage.getItem('sachu_openrouter_api_key') ||
    ''
  ).trim();
  const openRouterEngineMode =
    (localStorage.getItem(STORAGE_KEYS.OPENROUTER_ENGINE_MODE) ?? '').trim() ||
    'Amazon Ergo (amazon/ergo-1.0) + Free Auto-Fallback';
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

  const whatsappAutoReplyEnabled =
    localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_ENABLED) === 'true';
  const whatsappAutoReplyWhitelist = parseStoredWhitelist(
    localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_WHITELIST)
  );

  const nativeFitnessHud = window.AndroidBridge?.getWallpaperFitnessHud?.();
  const storedFitnessHud = localStorage.getItem(STORAGE_KEYS.WALLPAPER_FITNESS_HUD);
  const wallpaperFitnessHudEnabled =
    typeof nativeFitnessHud === 'boolean'
      ? nativeFitnessHud
      : storedFitnessHud !== 'false';

  const honorific: UserHonorific = getStoredHonorific();
  const voiceLanguage: VoiceLanguage = getStoredVoiceLanguage();

  const nativeSecretCode = window.AndroidBridge?.getSecretDialCode?.()?.trim() ?? '';
  const storedSecretCode = (localStorage.getItem(STORAGE_KEYS.SECRET_DIAL_CODE) ?? '').trim();
  const secretDialCode = (storedSecretCode || nativeSecretCode || '77777').replace(/[^0-9*#]/g, '') || '77777';

  return {
    geminiKey,
    openRouterKey,
    openRouterEngineMode,
    elevenLabsApiKey,
    provider,
    geminiModel,
    wakeWordEnabled,
    whisperNotificationsEnabled,
    whatsappAutoReplyEnabled,
    whatsappAutoReplyWhitelist,
    wallpaperFitnessHudEnabled,
    honorific,
    voiceLanguage,
    secretDialCode,
  };
}

export function saveStoredSettings(next: Partial<StoredSettings>): void {
  if (next.geminiKey !== undefined) {
    const val = next.geminiKey.trim();
    if (val) localStorage.setItem(STORAGE_KEYS.GEMINI_API_KEY, val);
    else localStorage.removeItem(STORAGE_KEYS.GEMINI_API_KEY);
    try {
      const orKey = (
        localStorage.getItem(STORAGE_KEYS.OPENROUTER_API_KEY) ||
        localStorage.getItem('sachu_openrouter_api_key') ||
        ''
      ).trim();
      const gmKey = (val || getEnvGeminiApiKey()).trim();
      window.AndroidBridge?.syncGeminiApiKey?.(gmKey);
      window.AndroidBridge?.syncApiKeys?.(orKey, gmKey);
    } catch {
      // ignore outside APK
    }
  }
  if (next.openRouterKey !== undefined) {
    const val = next.openRouterKey.trim();
    if (val) {
      localStorage.setItem(STORAGE_KEYS.OPENROUTER_API_KEY, val);
      localStorage.setItem('sachu_openrouter_api_key', val);
    } else {
      localStorage.removeItem(STORAGE_KEYS.OPENROUTER_API_KEY);
      localStorage.removeItem('sachu_openrouter_api_key');
    }
    try {
      const gmKey = (
        localStorage.getItem(STORAGE_KEYS.GEMINI_API_KEY) ||
        getEnvGeminiApiKey()
      ).trim();
      window.AndroidBridge?.syncOpenRouterApiKey?.(val);
      window.AndroidBridge?.syncApiKeys?.(val, gmKey);
    } catch {
      // ignore outside APK
    }
  }
  if (next.openRouterEngineMode !== undefined) {
    localStorage.setItem(STORAGE_KEYS.OPENROUTER_ENGINE_MODE, next.openRouterEngineMode);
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
  if (
    next.whatsappAutoReplyEnabled !== undefined ||
    next.whatsappAutoReplyWhitelist !== undefined
  ) {
    const enabled =
      next.whatsappAutoReplyEnabled !== undefined
        ? next.whatsappAutoReplyEnabled
        : localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_ENABLED) === 'true';
    const whitelist =
      next.whatsappAutoReplyWhitelist !== undefined
        ? next.whatsappAutoReplyWhitelist
        : parseStoredWhitelist(localStorage.getItem(STORAGE_KEYS.WHATSAPP_AUTO_REPLY_WHITELIST));
    localStorage.setItem(
      STORAGE_KEYS.WHATSAPP_AUTO_REPLY_ENABLED,
      enabled ? 'true' : 'false'
    );
    localStorage.setItem(
      STORAGE_KEYS.WHATSAPP_AUTO_REPLY_WHITELIST,
      JSON.stringify(whitelist)
    );
    syncWhatsAppAutoReplyConfig(enabled, whitelist);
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
  if (next.voiceLanguage !== undefined) {
    localStorage.setItem(STORAGE_KEYS.VOICE_LANGUAGE, next.voiceLanguage);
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
  if (
    next.elevenLabsApiKey !== undefined ||
    next.honorific !== undefined ||
    next.voiceLanguage !== undefined
  ) {
    const apiKey =
      next.elevenLabsApiKey !== undefined
        ? next.elevenLabsApiKey.trim()
        : (localStorage.getItem(STORAGE_KEYS.ELEVENLABS_API_KEY) ?? '').trim();
    const honorific = next.honorific !== undefined ? next.honorific : getStoredHonorific();
    const voiceLanguage =
      next.voiceLanguage !== undefined ? next.voiceLanguage : getStoredVoiceLanguage();
    syncCurrentVoiceConfig({ elevenLabsApiKey: apiKey, honorific, voiceLanguage });
  }
}

export function clearStoredKeys(): void {
  localStorage.removeItem(STORAGE_KEYS.GEMINI_API_KEY);
  localStorage.removeItem(STORAGE_KEYS.OPENROUTER_API_KEY);
  localStorage.removeItem('sachu_openrouter_api_key');
  localStorage.removeItem(STORAGE_KEYS.ELEVENLABS_API_KEY);
  syncCurrentVoiceConfig({
    elevenLabsApiKey: '',
    openRouterKey: '',
    honorific: getStoredHonorific(),
    voiceLanguage: getStoredVoiceLanguage(),
  });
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
  payload: unknown,
  customChain?: readonly string[]
): Promise<{
  ok: boolean;
  status: number;
  data: GeminiResponsePayload;
  errorMessage?: string;
  modelUsed: string;
  allBusy?: boolean;
}> {
  const models: string[] = [];
  for (const m of customChain ?? [preferredModel, ...GEMINI_FALLBACK_MODELS]) {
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
const OPENROUTER_VISION_MODELS = [
  'openai/gpt-6.3-astra',
  'openai/gpt-4o',
  'anthropic/claude-sonnet-4',
  'google/gemini-2.5-flash',
  'google/gemma-3-27b-it:free',
] as const;

const OPENROUTER_ERGO_MODELS = [
  'amazon/ergo-1.0',
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
  'openrouter/free',
] as const;

const OPENROUTER_FREE_TEXT_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
  'openrouter/free',
] as const;

function normalizeVisionDataUrl(imageInput: string, mimeType = 'image/jpeg'): string {
  const url = imageInput.trim();
  return url.startsWith('data:') ? url : `data:${mimeType};base64,${url.replace(/\s+/g, '')}`;
}

export async function callOpenRouter(
  prompt: string,
  systemInstruction: string,
  imageBase64OrNull?: string | null,
  expectJson = false,
  settings?: StoredSettings,
  imageMimeType = 'image/jpeg',
  preferErgo = false
): Promise<string> {
  const currentSettings = settings ?? loadStoredSettings();
  const openRouterKey = (currentSettings.openRouterKey ?? '').trim();
  if (!openRouterKey) {
    throw new Error('No OpenRouter API key saved.');
  }

  const hasImage = Boolean(imageBase64OrNull && imageBase64OrNull.trim().length > 0);
  const engineMode =
    currentSettings.openRouterEngineMode || 'Amazon Ergo (amazon/ergo-1.0) + Free Auto-Fallback';

  // CRITICAL: NEVER send images/video frames to text-only amazon/ergo-1.0.
  // Route multimodal media through verified frontier vision models first, then Gemini fallback.
  // Route explicit animation/simulation requests straight to amazon/ergo-1.0 first (max_tokens: 8192).
  const models: readonly string[] = hasImage
    ? OPENROUTER_VISION_MODELS
    : preferErgo
      ? OPENROUTER_ERGO_MODELS
      : engineMode.includes('100% Free Models Only')
        ? OPENROUTER_FREE_TEXT_MODELS
        : OPENROUTER_ERGO_MODELS;

  const fullContent = systemInstruction
    ? `${systemInstruction}\n\n---\n\n${prompt}`
    : prompt;

  const messageContent:
    | string
    | Array<{ type: string; text?: string; image_url?: { url: string } }> = hasImage
    ? [
        { type: 'text', text: fullContent },
        { type: 'image_url', image_url: { url: normalizeVisionDataUrl(imageBase64OrNull!, imageMimeType) } },
      ]
    : fullContent;

  let lastError: Error = new Error('OpenRouter request failed.');

  for (const modelId of models) {
    try {
      const response = await fetch(OPENROUTER_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://sachu.ai',
          'X-Title': BRANDING.APP_NAME,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            {
              role: 'user',
              content: messageContent,
            },
          ],
          max_tokens: 8192,
          ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
          temperature: expectJson ? 0.1 : 0.7,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as OpenRouterResponsePayload;

      if (!response.ok) {
        const errText =
          data?.error?.message || `OpenRouter returned HTTP ${response.status} for ${modelId}.`;
        lastError = new Error(errText);
        // Try next model on quota, payment, provider errors, unsupported format, or 5xx
        if (
          response.status === 400 ||
          response.status === 402 ||
          response.status === 404 ||
          response.status === 429 ||
          response.status >= 500
        ) {
          continue;
        }
        throw new Error(errText);
      }

      let text = (data.choices?.[0]?.message?.content ?? '').trim();
      if (!text) {
        continue;
      }

      if (expectJson) {
        text = text
          .replace(/```(?:json)?/gi, '')
          .replace(/```/g, '')
          .trim();
      }

      return text;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Stop immediately only on explicit auth failure (401)
      if (/\b401\b|invalid api key|unauthorized/i.test(lastError.message)) {
        break;
      }
    }
  }

  throw lastError;
}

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

  const isPdfDoc =
    activeAttachment?.kind === 'document' &&
    ((activeAttachment.mimeType || '').toLowerCase().includes('pdf') ||
      activeAttachment.name.toLowerCase().endsWith('.pdf'));

  const isVisualAttachment =
    activeAttachment?.kind === 'image' || activeAttachment?.kind === 'video';

  const userOnlyPrompt = prompt.split('\n\n[Live device context]')[0] ?? prompt;
  const examSpec = !activeAttachment ? detectExamAnswerSpec(userOnlyPrompt) : null;
  const examInstruction = examSpec ? buildExamAnswerInstruction(examSpec) : '';
  const explicitAnimRequested = !activeAttachment && isExplicitAnimationRequest(userOnlyPrompt);
  const scienceAnimTopic =
    !activeAttachment ? detectScienceOrAnimationIntent(userOnlyPrompt) : null;
  const animationInstruction = scienceAnimTopic
    ? buildAnimationInstruction(examSpec?.cleanTopic || scienceAnimTopic)
    : '';

  const systemPrompt = `${buildSystemPrompt(settings.honorific, settings.voiceLanguage)}${STUDY_EXPLANATION_INSTRUCTION}${examInstruction}${animationInstruction}${formatMemoryVaultForSystemPrompt()}`;

  const videoPromptNote =
    activeAttachment?.kind === 'video'
      ? `\n\n[Attached 16-Frame Chronological 4×4 Trajectory Grid (F1..F16) from "${activeAttachment.name}"${activeAttachment.durationSec ? ` (${activeAttachment.durationSec.toFixed(1)}s duration)` : ''}.]\n` +
        `SPATIO-TEMPORAL TRAJECTORY & PEN-STROKE RECONSTRUCTION INSTRUCTIONS:\n` +
        `- Read tiles strictly in chronological order row-by-row: Row 1 (F1→F2→F3→F4), Row 2 (F5→F6→F7→F8), Row 3 (F9→F10→F11→F12), Row 4 (F13→F14→F15→F16).\n` +
        `- Track moving objects, hands, fingers, stylus/pen tips, pointers, and gestures across consecutive tiles to reconstruct the exact continuous path/trajectory.\n` +
        `- If someone is writing, drawing, sketching in the air, or tracing characters/shapes/digits/equations with a finger or pen, trace the stroke start points, turns, curves, loops, direction changes, and lifts across F1..F16 to reconstruct the exact written word, number, symbol, or drawing.\n` +
        `- Explain what happens step by step across the timeline with your final confident conclusion first, followed by concise chronological frame evidence.`
      : '';

  const baseEffectivePrompt =
    (prompt.trim() || (activeAttachment ? DEFAULT_ATTACHMENT_PROMPT : '')) + videoPromptNote;

  const textDocContext =
    activeAttachment?.kind === 'document' && !isPdfDoc
      ? (() => {
          const parsed = parseDataUrl(activeAttachment.dataUrl);
          const decoded = parsed ? decodeBase64Text(parsed.base64) : '';
          return `\n\n[Attached document: ${activeAttachment.name}]\n${decoded.slice(0, 24000)}`;
        })()
      : '';

  const openRouterKey = settings.openRouterKey.trim();
  const geminiKey = settings.geminiKey.trim();

  // Route ALL non-PDF queries (text, MBBS essays, 60fps animations, Tanglish, images & video frames)
  // through OpenRouter FIRST whenever an OpenRouter API key is saved so Gemini quota is NEVER drained
  // unless OpenRouter fails.
  const shouldTryOpenRouterFirst = Boolean(openRouterKey) && !isPdfDoc;

  if (shouldTryOpenRouterFirst) {
    const compactHistory = history
      .slice(-6)
      .filter((m) => m.text && m.text.trim())
      .map((m) => {
        const cleanText = m.text
          .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*?<\/SACHU_ANIMATION>/gi, '[interactive animation]')
          .slice(0, 600);
        return `${m.role === 'assistant' ? 'Sachu' : 'User'}: ${cleanText}`;
      })
      .join('\n');

    const promptWithHistory = compactHistory
      ? `[Recent Conversation]\n${compactHistory}\n\n[Current Message]\n${baseEffectivePrompt}${textDocContext}`
      : `${baseEffectivePrompt}${textDocContext}`;

    try {
      const text = await callOpenRouter(
        promptWithHistory,
        systemPrompt,
        isVisualAttachment ? activeAttachment!.dataUrl : null,
        false,
        settings,
        activeAttachment?.kind === 'video' ? 'image/jpeg' : activeAttachment?.mimeType || 'image/jpeg',
        explicitAnimRequested
      );
      if (text) return text;
    } catch (orErr) {
      // Fall back to Gemini ONLY if OpenRouter fails AND a Gemini key is configured
      if (!geminiKey) {
        const errMsg = orErr instanceof Error ? orErr.message : String(orErr);
        if (isGeminiOverloadError(0, errMsg) || isGeminiModelUnavailableError(0, errMsg)) {
          throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
        }
        throw orErr;
      }
    }
  }

  // Gemini path (PDF documents, no OpenRouter key saved, or fallback after OpenRouter failure)
  if (!geminiKey) {
    throw new Error('No OpenRouter or Google Gemini API key saved. Open Settings to configure your key.');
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
            mime_type:
              msg.attachment?.kind === 'video'
                ? 'image/jpeg'
                : msg.attachment?.mimeType || parsed.mimeType,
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
          mime_type:
            activeAttachment.kind === 'video'
              ? 'image/jpeg'
              : activeAttachment.mimeType || parsed.mimeType,
          data: parsed.base64,
        },
      });
    }
  }
  userParts.push({ text: baseEffectivePrompt });
  contents.push({ role: 'user', parts: userParts });

  const res = await postGeminiWithFallback(geminiKey, settings.geminiModel, {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents,
    generationConfig: {
      maxOutputTokens: 8192,
    },
  });

  if (!res.ok) {
    const apiError = res.errorMessage ?? `Gemini returned HTTP ${res.status}.`;
    if (isProxyGenerationDisabled(apiError)) {
      throw new Error(
        'AI Studio preview blocks direct Google API calls (PROXY_GENERATION_DISABLED). Save an OpenRouter key in Settings to use Amazon Ergo & free vision in preview.'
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
    throw new AllGeminiModelsBusyError(formatCloudCongestedReply(settings.honorific));
  }
  return text;
}

export interface JsonPlannerParams {
  settings: StoredSettings;
  systemPrompt: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  modelChain?: readonly string[];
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
  modelChain,
}: JsonPlannerParams): Promise<string> {
  const openRouterKey = settings.openRouterKey.trim();
  const geminiKey = settings.geminiKey.trim();

  // Prefer OpenRouter (amazon/ergo-1.0 + free auto-fallback) whenever key is saved
  if (openRouterKey) {
    try {
      const text = await callOpenRouter(userPrompt, systemPrompt, null, true, settings);
      if (text) return text;
    } catch (orErr) {
      if (!geminiKey) {
        throw orErr instanceof Error ? orErr : new Error(String(orErr));
      }
    }
  }

  if (!geminiKey) {
    throw new Error('No API key configured for action planning.');
  }

  const res = await postGeminiWithFallback(
    geminiKey,
    settings.geminiModel,
    {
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
    },
    modelChain
  );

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

export interface ExamAnswerSpec {
  mode: 'essay' | 'long' | 'short';
  pageCount: 5 | 3 | 2;
  cleanTopic: string;
}

export function cleanAcademicTopic(rawInput: string): string {
  const stripped = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you|would\s+you)\s+/i, '')
    .replace(
      /^(?:write|give(?:\s+me)?|prepare|generate|explain|describe|discuss|make)\s+(?:an?\s+|the\s+)?/i,
      ''
    )
    .replace(
      /\b(?:full\s+essay|essay|long\s+answer|long\s+note|long\s+question|short\s+answer|short\s+note|short\s+question|question|notes?|summary|answer)\b/gi,
      ' '
    )
    .replace(/\b(?:for\s+mbbs|for\s+university(?:\s+exam)?|for\s+exam|mbbs|university\s+exam|with\s+diagrams?|and\s+diagrams?|in\s+detail|please|thank\s*you)\b/gi, ' ')
    .replace(/^(?:on|about|of|regarding|for|the)\s+/i, '')
    .replace(/[?.!,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return stripped || rawInput.trim().slice(0, 80);
}

export function detectExamAnswerSpec(rawInput: string): ExamAnswerSpec | null {
  const cleaned = rawInput.trim();
  if (!cleaned) return null;

  let mode: ExamAnswerSpec['mode'] | null = null;
  let pageCount: ExamAnswerSpec['pageCount'] = 2;

  if (/\b(?:full\s+)?essay\b/i.test(cleaned)) {
    mode = 'essay';
    pageCount = 5;
  } else if (/\b(?:long\s+answer|long\s+note|long\s+question)\b/i.test(cleaned)) {
    mode = 'long';
    pageCount = 3;
  } else if (/\b(?:short\s+answer|short\s+note|short\s+question)\b/i.test(cleaned)) {
    mode = 'short';
    pageCount = 2;
  }

  if (!mode) return null;
  return {
    mode,
    pageCount,
    cleanTopic: cleanAcademicTopic(cleaned),
  };
}

export function buildExamAnswerInstruction(spec: ExamAnswerSpec): string {
  const structureHint =
    spec.pageCount === 5
      ? `- Page 1 (title: "Definition, Introduction & Formation/Roots"): Clear university-standard definition, overview, embryological/anatomical origin, roots/formation, and introductory context.
- Page 2 (title: "Gross Anatomy, Course & Relations"): Detailed anatomical course, anatomical boundaries, relations, key landmarks, and structural organization.
- Page 3 (title: "Branches, Distribution & Pathway"): Complete branches/distribution/mechanism with bulleted breakdown AND at least ONE valid \`\`\`mermaid\`\`\` flowchart (\`flowchart TD\`) tracing the full pathway (e.g., roots -> trunks -> divisions -> cords -> branches, or physiological cycle).
- Page 4 (title: "Clinical Correlations & Applied Anatomy"): High-yield clinical correlations, nerve/organ injuries (such as Erb's palsy and Klumpke's palsy or hallmark lesions/conditions relevant to ${spec.cleanTopic}), signs/symptoms, and diagnostic/management highlights.
- Page 5 (title: "Summary Table & High-Yield Revision"): A comprehensive Markdown comparison/summary table plus high-yield exam viva bullet points.`
      : spec.pageCount === 3
        ? `- Page 1 (title: "Definition, Introduction & Gross Anatomy"): Clear university-exam definition, origin/formation, gross anatomy, and important relations.
- Page 2 (title: "Branches, Mechanism & Pathway Flowchart"): Distribution, mechanism, and at least ONE valid \`\`\`mermaid\`\`\` flowchart (\`flowchart TD\`) illustrating the key pathway or physiological cycle.
- Page 3 (title: "Clinical Correlations & Summary Table"): Applied anatomy/clinical correlations (relevant lesions or syndromes) plus a clean Markdown summary table.`
        : `- Page 1 (title: "Definition, Key Anatomy & Pathway Flowchart"): Concise definition, core structural/physiological points, and ONE valid \`\`\`mermaid\`\`\` flowchart (\`flowchart TD\`) showing the key pathway or cycle.
- Page 2 (title: "Clinical Correlations & Summary Table"): Key applied anatomy/clinical correlations plus a concise Markdown summary table.`;

  return `

### Multi-Page University / MBBS Exam Format (CRITICAL)
You MUST write a complete, exam-ready ${spec.pageCount}-page ${spec.mode === 'essay' ? 'Full Essay' : spec.mode === 'long' ? 'Long Answer' : 'Short Answer'} about "${spec.cleanTopic}".
Wrap EACH page strictly inside \`<EXAM_PAGE page="N" title="Page Title"> ... </EXAM_PAGE>\` tags from \`page="1"\` through \`page="${spec.pageCount}"\`.
Do NOT skip any page and do NOT truncate mid-page. Output ALL ${spec.pageCount} \`<EXAM_PAGE>\` blocks cleanly:
${structureHint}
- Inside every page, use clear Markdown headings (\`##\`, \`###\`), bulleted key points, and **bold key anatomical/clinical terms**.
- Include at least ONE valid \`\`\`mermaid\`\`\` flowchart block using simple alphanumeric node IDs and short quoted labels (no HTML tags inside Mermaid blocks).`;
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

const SCIENCE_MEDICAL_REGEX =
  /\b(?:mbbs|anatomy|physiology|biochemistry|pathology|pharmacology|microbiology|histology|embryology|surgery|medicine|neuroanatomy|cardiology|pulmonology|nephrology|brachial\s+plexus|circle\s+of\s+willis|cranial\s+nerves?|heart|cardiac\s+cycle|nephron|ecg|ekg|action\s+potential|krebs\s+cycle|glycolysis|atp|mitochondria|dna|rna|transcription|translation|cell\s+cycle|mitosis|meiosis|synapse|neuron|respiration|pulmonary|glomerular|coagulation|immune|antibody|insulin|thyroid|pituitary|adrenal|liver|kidney|lung|brain|spinal\s+cord|femoral|sciatic|median\s+nerve|ulnar\s+nerve|radial\s+nerve|facial\s+nerve|vagus|sarcomere|muscle\s+contraction|photosynthesis|quantum|doppler|relativity|electromagnetic|thermodynamics|circuit|transistor|osmosis|diffusion|enzyme|catalyst|reaction\s+mechanism|fluid\s+dynamics|bernoulli|pendulum|wave\s+motion|orbit|gravity)\b/i;

const EXPLICIT_ANIMATION_REGEX =
  /\b(?:explain\s+with\s+(?:image\s+and\s+)?animation|with\s+animation|interactive\s+animation|generate\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|create\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|make\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|build\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|show\s+(?:me\s+)?(?:an?\s+)?animation|animate|simulate|simulation\s+(?:of|for)|canvas\s+animation|animated\s+(?:diagram|explanation|simulation)|60\s*fps\s+animation)\b/i;

export function isExplicitAnimationRequest(rawInput: string): boolean {
  const cleaned = rawInput.trim();
  return Boolean(cleaned && EXPLICIT_ANIMATION_REGEX.test(cleaned));
}

export function isMedicalDiagramTopic(rawInput: string): boolean {
  const cleaned = rawInput.trim();
  return Boolean(cleaned && SCIENCE_MEDICAL_REGEX.test(cleaned));
}

export function detectScienceOrAnimationIntent(rawInput: string): string | null {
  const cleaned = rawInput.trim();
  if (!cleaned) return null;
  if (cleaned.split(/\s+/).length < 2 && !EXPLICIT_ANIMATION_REGEX.test(cleaned)) {
    return null;
  }
  const hasExplicitAnim = EXPLICIT_ANIMATION_REGEX.test(cleaned);
  const isExam = Boolean(detectExamAnswerSpec(cleaned));
  const isScienceOrMedical = SCIENCE_MEDICAL_REGEX.test(cleaned);

  if (!hasExplicitAnim && !isExam && !isScienceOrMedical) return null;

  const topic = cleanAcademicTopic(cleaned)
    .replace(
      /\b(?:explain\s+with\s+image\s+and\s+animation|with\s+image\s+and\s+animation|with\s+animation|and\s+animation|interactive\s+animation|generate\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|create\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|make\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|build\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|show\s+(?:me\s+)?(?:an?\s+)?animation|animate|simulate|simulation\s+(?:of|for)|animated|image\s+and|with\s+image|please)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  return (topic || cleaned).slice(0, 80);
}

export function buildAnimationInstruction(topic: string): string {
  return `

### Universal 60fps Interactive HTML5 Canvas Animation (MANDATORY)
You MUST generate a complete, self-contained, 60fps interactive HTML5 <canvas> animation wrapped inside <SACHU_ANIMATION title="${topic}"> <!DOCTYPE html><html><body style="margin:0;overflow:hidden;background:#030712;"><canvas id="c"></canvas><script>...</script></body></html> </SACHU_ANIMATION>. Use rich particle physics, glowing trails, smooth requestAnimationFrame motion, and responsive window.innerWidth/innerHeight sizing. NEVER say you cannot generate animations.

Additional Rules:
- Keep the canvas full-bleed inside the iframe (\`margin:0; overflow:hidden; background:#030712;\`) with crisp high-contrast neon accents (cyan \`#22d3ee\`, sky \`#38bdf8\`, emerald \`#34d399\`, amber \`#fbbf24\`, rose \`#fb7185\`).
- Handle \`window.devicePixelRatio\` and window resize smoothly at 60fps.
- Zero external CDN links or markdown fences inside \`<SACHU_ANIMATION>\`—pure vanilla HTML5 Canvas + JavaScript only.
- NEVER truncate the \`<script>\` or forget the closing \`</SACHU_ANIMATION>\` tag.
- Write a brief clear explanation of "${topic}" above the animation block.`;
}

const IMAGE_GEN_REGEX =
  /^(?:hey\s+sachu[,:\s]+)?(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|render|paint|draw|illustrate)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:ai\s+|hd\s+|4k\s+|realistic\s+)?(?:image|picture|photo|artwork|art|illustration|painting|portrait|wallpaper|poster|sketch)\s+(?:of|showing|depicting|for)\s+(.+)/i;

const DRAW_SHORT_REGEX =
  /^(?:hey\s+sachu[,:\s]+)?(?:please\s+)?(?:draw|paint|sketch)\s+(?:me\s+)?(?:an?\s+)?(.+)/i;

export function parseImageGenerationPrompt(rawInput: string): string | null {
  const cleaned = rawInput.trim();
  if (!cleaned) return null;
  // Avoid hijacking "draw a flowchart", "simulate ...", or "diagram with animation" requests
  if (/\b(?:flowchart|mermaid|animation|canvas|animate|simulate|simulation|essay|long\s+answer|short\s+answer|quiz)\b/i.test(cleaned)) {
    return null;
  }
  const match = cleaned.match(IMAGE_GEN_REGEX) || cleaned.match(DRAW_SHORT_REGEX);
  if (!match?.[1]) return null;
  const subject = match[1].replace(/[?.!]+$/g, '').trim();
  if (subject.length < 3) return null;
  return subject.slice(0, 300);
}

export async function generateFreeAiImage(
  cleanPrompt: string,
  settings?: StoredSettings
): Promise<{ url: string; prompt: string; source: 'pollinations' | 'gemini' }> {
  const trimmed = cleanPrompt.trim();
  const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(trimmed)}?width=1024&height=1024&nologo=true`;

  // Verify Pollinations URL loads cleanly (zero Gemini quota used)
  const loadedPollinations = await new Promise<boolean>((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => resolve(true), 12000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(true);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    img.src = pollinationsUrl;
  });

  if (loadedPollinations) {
    return { url: pollinationsUrl, prompt: trimmed, source: 'pollinations' };
  }

  // Fallback to Gemini Image Generation only if Pollinations fails AND a Gemini key exists
  const geminiKey = (settings ?? loadStoredSettings()).geminiKey.trim();
  if (geminiKey) {
    try {
      const url = `${GEMINI_API_BASE}/gemini-2.5-flash-image-preview:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const res = await postGeminiJson(url, {
        contents: [{ parts: [{ text: `Generate an image of: ${trimmed}` }] }],
        generationConfig: { responseModalities: ['IMAGE'] },
      });
      if (res.ok) {
        const parts = res.data.candidates?.[0]?.content?.parts as
          | Array<{ inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }>
          | undefined;
        const imgPart = parts?.find((p) => p.inlineData?.data || p.inline_data?.data);
        const mime = imgPart?.inlineData?.mimeType || imgPart?.inline_data?.mime_type || 'image/png';
        const b64 = imgPart?.inlineData?.data || imgPart?.inline_data?.data;
        if (b64) {
          return { url: `data:${mime};base64,${b64}`, prompt: trimmed, source: 'gemini' };
        }
      }
    } catch {
      // return Pollinations URL anyway so browser/WebView can retry loading it
    }
  }

  return { url: pollinationsUrl, prompt: trimmed, source: 'pollinations' };
}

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

const ALLOWED_DIAGRAM_MIMES = new Set(['image/jpeg', 'image/png', 'image/svg+xml']);

async function queryWikimediaCommons(gsrsearchExpr: string, cleanLabel: string): Promise<ReferenceImage[]> {
  const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${gsrsearchExpr}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json&origin=*`;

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
      if (!ALLOWED_DIAGRAM_MIMES.has(mime)) continue;
      const thumbnailUrl = info.thumburl || info.url;
      const fullUrl = info.url || info.thumburl;
      if (!thumbnailUrl || !fullUrl) continue;
      const title = (page.title ?? cleanLabel)
        .replace(/^File:/i, '')
        .replace(/\.[a-zA-Z0-9]{2,5}$/, '')
        .replace(/_/g, ' ')
        .trim();
      results.push({
        title: title || cleanLabel,
        thumbnailUrl,
        fullUrl,
        pageUrl: info.descriptionurl,
      });
    }

    return results;
  } catch {
    return [];
  }
}

export async function fetchMedicalDiagrams(topic: string): Promise<ReferenceImage[]> {
  const cleanMedicalTopic = cleanAcademicTopic(topic)
    .replace(/\b(?:diagram|diagrams|labeled|labelled|labelled\s+diagram|medical|anatomy\s+of|physiology\s+of|animation|animated|interactive|explain\s+with|image\s+and)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanMedicalTopic) return [];

  // Primary exact Wikimedia Commons anatomy query (gsrlimit=4, iiurlwidth=800)
  const primaryEndpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=filetype:bitmap+${encodeURIComponent(cleanMedicalTopic + ' anatomy')}&gsrlimit=4&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json&origin=*`;
  const primaryResults: ReferenceImage[] = [];
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    const response = await fetch(primaryEndpoint, { signal: controller.signal });
    window.clearTimeout(timer);
    if (response.ok) {
      const data = (await response.json()) as WikimediaQueryResponse;
      for (const page of Object.values(data?.query?.pages ?? {})) {
        const info = page.imageinfo?.[0];
        if (!info) continue;
        const mime = (info.mime ?? '').toLowerCase();
        if (mime && !ALLOWED_DIAGRAM_MIMES.has(mime)) continue;
        const thumbnailUrl = info.thumburl || info.url;
        const fullUrl = info.url || info.thumburl;
        if (!thumbnailUrl || !fullUrl) continue;
        const title = (page.title ?? cleanMedicalTopic)
          .replace(/^File:/i, '')
          .replace(/\.[a-zA-Z0-9]{2,5}$/, '')
          .replace(/_/g, ' ')
          .trim();
        primaryResults.push({
          title: title || cleanMedicalTopic,
          thumbnailUrl,
          fullUrl,
          pageUrl: info.descriptionurl,
        });
      }
    }
  } catch {
    // ignore primary error and fall back below
  }

  if (primaryResults.length >= 2) {
    return primaryResults.slice(0, 2);
  }

  const diagramFallback = await queryWikimediaCommons(
    `filetype:bitmap+${encodeURIComponent(`${cleanMedicalTopic} diagram`)}`,
    cleanMedicalTopic
  );

  const plainFallback =
    primaryResults.length + diagramFallback.length >= 2
      ? []
      : await queryWikimediaCommons(encodeURIComponent(cleanMedicalTopic), cleanMedicalTopic);

  const seen = new Set<string>();
  const combined: ReferenceImage[] = [];
  for (const item of [...primaryResults, ...diagramFallback, ...plainFallback]) {
    const key = item.fullUrl || item.thumbnailUrl;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
    if (combined.length >= 2) break;
  }
  return combined;
}

export async function searchWikimediaReferenceImages(query: string): Promise<ReferenceImage[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];
  return fetchMedicalDiagrams(cleanQuery);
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
  const systemPrompt = `${buildSystemPrompt(settings.honorific, settings.voiceLanguage)}${STUDY_EXPLANATION_INSTRUCTION}`;
  const openRouterKey = settings.openRouterKey.trim();
  const geminiKey = settings.geminiKey.trim();

  // Route Vision Scan through OpenRouter free vision (google/gemma-3-27b-it:free) FIRST
  // so Gemini quota is NEVER drained unless OpenRouter fails.
  if (openRouterKey) {
    try {
      const text = await callOpenRouter(promptText, systemPrompt, imageDataUrl, false, settings);
      if (text) return text;
    } catch (orErr) {
      if (!geminiKey) {
        throw orErr instanceof Error ? orErr : new Error(String(orErr));
      }
    }
  }

  if (!geminiKey) {
    throw new Error('No API key configured for Vision Scan.');
  }

  const res = await postGeminiWithFallback(geminiKey, 'gemini-3-flash', {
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
        'AI Studio preview blocks direct Google API calls (PROXY_GENERATION_DISABLED). Save an OpenRouter key in Settings to run Vision Scan in preview.'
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

export interface GenerateQuizParams {
  settings: StoredSettings;
  topic: string;
  sourceContext?: string;
}

const QUIZ_ARRAY_SCHEMA: Record<string, unknown> = {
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
};

/**
 * Generates 5 high-yield MCQs strictly locked to the provided cleaned answer text via
 * gemini-3.5-flash-lite (fallback gemini-2.5-flash) with responseMimeType: "application/json"
 * and zero googleSearch tools so JSON never breaks. Never falls back to unrelated trivia.
 */
export async function generateQuizFromContent(
  cleanedText: string,
  settings: StoredSettings,
  topicTitle?: string
): Promise<QuizSessionData> {
  const trimmedSource = cleanedText.trim();
  const cleanTopic = (topicTitle ?? '').trim() || 'Key Concepts Review';

  if (!trimmedSource) {
    throw new Error('No explanation text found to generate quiz questions from.');
  }

  const tanglishQuizRule =
    settings.voiceLanguage === 'ta'
      ? ` ${TANGLISH_SYSTEM_INSTRUCTION} Write the questions, options, and explanations in natural everyday Chennai Tanglish (keep medical/technical English terms in English and Tamil connectors/verbs in natural Tamil script).`
      : '';

  const systemPrompt =
    `Generate 5 high-yield MBBS/academic MCQs derived STRICTLY and EXCLUSIVELY from the provided explanation text below. Never ask random general-knowledge questions outside this exact topic. ` +
    `Return ONLY a valid JSON array of 5 objects with this exact shape: [{ "question": "...", "options": ["A", "B", "C", "D"], "correctIndex": 0, "explanation": "..." }]. ` +
    'Each question MUST have EXACTLY 4 concise answer options (do NOT prefix options with "A)" or "B."). ' +
    'correctIndex MUST be an integer 0, 1, 2, or 3 pointing to the single correct option, varied across the 5 questions. ' +
    'explanation MUST be 1 crisp spoken-friendly sentence (max 30 words).' +
    tanglishQuizRule;

  const userPrompt =
    `Topic Title: ${cleanTopic}\n\n` +
    `Provided Explanation Text (ALL 5 MCQs MUST come strictly and exclusively from this text):\n` +
    `${trimmedSource.slice(0, 24000)}`;

  const openRouterKey = settings.openRouterKey.trim();
  const geminiKey = settings.geminiKey.trim();
  let rawJson = '';

  // Route Quiz generation through OpenRouter (amazon/ergo-1.0 + free auto-fallback) first
  if (openRouterKey) {
    try {
      rawJson = await callOpenRouter(userPrompt, systemPrompt, null, true, settings);
    } catch (orErr) {
      if (!geminiKey) {
        throw orErr instanceof Error ? orErr : new Error(String(orErr));
      }
    }
  }

  if (!rawJson) {
    if (!geminiKey) {
      throw new Error('No API key configured for Quiz Mode.');
    }
    const res = await postGeminiWithFallback(
      geminiKey,
      'gemini-3.5-flash-lite',
      {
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
          responseSchema: QUIZ_ARRAY_SCHEMA,
          temperature: 0.15,
        },
      },
      ['gemini-3.5-flash-lite', 'gemini-2.5-flash']
    );

    if (!res.ok) {
      const msg = res.errorMessage ?? `Gemini quiz returned HTTP ${res.status}.`;
      if (res.allBusy) {
        throw new AllGeminiModelsBusyError(msg);
      }
      throw new Error(msg);
    }
    rawJson = extractGeminiText(res.data);
  }

  const stripped = rawJson
    .trim()
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(stripped);
  } catch {
    const firstBracket = stripped.indexOf('[');
    const lastBracket = stripped.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      try {
        parsedRaw = JSON.parse(stripped.slice(firstBracket, lastBracket + 1));
      } catch {
        throw new Error('Could not parse quiz questions from the AI response.');
      }
    } else {
      throw new Error('Could not parse quiz questions from the AI response.');
    }
  }

  const rawList: unknown[] = Array.isArray(parsedRaw)
    ? parsedRaw
    : parsedRaw && typeof parsedRaw === 'object' && Array.isArray((parsedRaw as { questions?: unknown[] }).questions)
      ? ((parsedRaw as { questions?: unknown[] }).questions as unknown[])
      : [];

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
    throw new Error('No valid quiz questions were generated for this answer. Please try again.');
  }

  const resolvedTopic =
    !Array.isArray(parsedRaw) &&
    parsedRaw &&
    typeof parsedRaw === 'object' &&
    typeof (parsedRaw as { topic?: unknown }).topic === 'string' &&
    String((parsedRaw as { topic?: unknown }).topic).trim()
      ? String((parsedRaw as { topic?: unknown }).topic).trim()
      : cleanTopic;

  return {
    topic: resolvedTopic,
    questions,
  };
}

export async function generateQuizQuestions({
  settings,
  topic,
  sourceContext,
}: GenerateQuizParams): Promise<QuizSessionData> {
  const cleanedContent = (sourceContext ?? '').trim() || topic.trim();
  return generateQuizFromContent(cleanedContent, settings, topic);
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
    `${buildSystemPrompt(settings.honorific, settings.voiceLanguage)}\n` +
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

  const res = await postGeminiWithFallback(apiKey, 'gemini-3.5-flash-lite', payload, [
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
  ]);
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
      .replace(/```(?:json)?/gi, '')
      .replace(/```/g, '')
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

const SPAM_EMAIL_LOCAL_REGEX =
  /\b(otp|one[\s-]*time\s+password|verification\s+code|upi|debited|credited|a\/c|account\s+statement|transaction\s+alert|order\s+confirmed|shipped|out\s+for\s+delivery|delivered|invoice|receipt|newsletter|unsubscribe|%[\s]*off|flash\s+sale|promo|discount|coupon|cashback|webinar|noreply|no-reply|digest)\b/i;

export function filterPriorityEmailsLocally(emails: TodayEmailItem[]): PriorityEmailItem[] {
  return emails
    .filter((em) => {
      const combined = `${em.sender} ${em.subject} ${em.snippet ?? ''}`;
      return !SPAM_EMAIL_LOCAL_REGEX.test(combined);
    })
    .map((em) => ({
      sender: em.sender,
      subject: em.subject || em.snippet || '(No subject)',
      time: em.time,
      appLabel: em.appLabel,
      reason: 'Personal / direct correspondence',
    }));
}

export async function triageTodayEmails(
  settings: StoredSettings,
  emails: TodayEmailItem[]
): Promise<PriorityEmailItem[]> {
  if (!emails || emails.length === 0) return [];
  const apiKey = settings.geminiKey.trim();
  if (!apiKey) {
    return filterPriorityEmailsLocally(emails);
  }

  const compactInput = emails.slice(0, 50).map((em, idx) => ({
    index: idx,
    sender: em.sender,
    subject: em.subject,
    snippet: (em.snippet ?? '').slice(0, 140),
    time: em.time,
    appLabel: em.appLabel,
  }));

  const promptText =
    `Filter these today emails strictly. DROP all OTPs, bank/UPI alerts, transaction receipts, order/delivery updates, promotional deals, newsletters, automated app alerts, and marketing spam.\n` +
    `KEEP ONLY genuine personal emails from real people, professors/college/university, job/internship/interview, or urgent direct matters.\n` +
    `Return ONLY a JSON array inside <SACHU_JSON>...</SACHU_JSON>: [{"sender": "...", "subject": "...", "time": "...", "reason": "short reason why important"}]. If none are important, return [].\n\n` +
    `Emails:\n${JSON.stringify(compactInput)}`;

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [{ text: promptText }],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 700,
    },
  };

  try {
    const res = await postGeminiWithFallback(apiKey, 'gemini-3.5-flash-lite', payload, [
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash',
    ]);
    if (!res.ok) {
      return filterPriorityEmailsLocally(emails);
    }
    const rawText = extractGeminiText(res.data) || '';
    const match = rawText.match(/<SACHU_JSON>([\s\S]*?)<\/SACHU_JSON>/i);
    const jsonString = (match ? match[1] : rawText)
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    const firstBracket = jsonString.indexOf('[');
    const lastBracket = jsonString.lastIndexOf(']');
    const slice =
      firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket
        ? jsonString.slice(firstBracket, lastBracket + 1)
        : jsonString;
    const parsed = JSON.parse(slice);
    if (!Array.isArray(parsed)) {
      return filterPriorityEmailsLocally(emails);
    }
    return parsed
      .filter((it) => it && typeof it.sender === 'string' && typeof it.subject === 'string')
      .map((it) => ({
        sender: String(it.sender).trim(),
        subject: String(it.subject).trim(),
        time: typeof it.time === 'string' ? it.time.trim() : '',
        reason: typeof it.reason === 'string' ? it.reason.trim() : undefined,
      }));
  } catch {
    return filterPriorityEmailsLocally(emails);
  }
}



