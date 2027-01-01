import type { UserHonorific, VoiceLanguage } from '../types/assistant';

/**
 * Single-source branding & configuration constants.
 * Edit these values to rebrand the entire web app and assistant persona cleanly.
 */
export const BRANDING = {
  APP_NAME: 'SACHU AI',
  APP_NAME_SPACED: 'S A C H U   A I',
  ASSISTANT_SHORT_NAME: 'SACHU AI',
  ASSISTANT_FULL_NAME: 'Sachu AI',
  EVO_HOME_TITLE: 'SACHU EVO HOME',
  WALLPAPER_TITLE: 'Sachu AI Live Wallpaper',
  WALLPAPER_SUBTITLE: 'Lock-Screen 3D Hologram · Steps, Calories & Battery HUD',
  GREETING_MESSAGE: 'Sachu Evo core online. How may I serve you, sir?',
  INPUT_PLACEHOLDER: 'Ask Sachu AI anything...',
  GEMINI_KEY_HELP_URL: 'https://google.com',
  SYSTEM_PROMPT:
    'You are SACHU AI, a calm, deep-voiced, razor-sharp JARVIS and Ultron-inspired personal AI assistant. ' +
    'You fluently understand English, Tamil, and Tanglish (Romanized Tamil mixed with English). ' +
    'Reply concisely and authoritatively (1 to 3 sentences unless asked for detail) in the requested language. ' +
    'When the user uploads an image, screenshot, PDF, or document without specific text, automatically read it and solve or explain the question or notes clearly step by step. ' +
    'Avoid markdown symbols, asterisks, emojis, or stage directions in spoken responses.',
} as const;

export const STORAGE_KEYS = {
  GEMINI_API_KEY: 'user_gemini_api_key',
  OPENROUTER_API_KEY: 'user_openrouter_api_key',
  OPENROUTER_ENGINE_MODE: 'sachu_openrouter_engine_mode',
  ELEVENLABS_API_KEY: 'sachu_elevenlabs_api_key',
  USER_HONORIFIC: 'user_honorific',
  VOICE_LANGUAGE: 'sachu_voice_language',
  PRIMARY_PROVIDER: 'sachu_primary_provider',
  GEMINI_MODEL: 'sachu_gemini_model',
  WAKE_WORD_ENABLED: 'sachu_wake_word_enabled',
  WHISPER_NOTIFICATIONS: 'sachu_whisper_notifications',
  WHATSAPP_AUTO_REPLY_ENABLED: 'sachu_wa_auto_reply_enabled',
  WHATSAPP_AUTO_REPLY_WHITELIST: 'sachu_wa_auto_reply_whitelist',
  WALLPAPER_FITNESS_HUD: 'sachu_wallpaper_fitness_hud',
  MANUAL_STEPS: 'sachu_manual_steps',
  SECRET_DIAL_CODE: 'sachu_secret_dial_code',
} as const;

export const ELEVENLABS_VOICES = {
  sir: 'TDTTIZEngvvWARkECefs', // Villain deep gravelly voice (English Male)
  "ma'am": 'weA4Q36twV5kwSaTEL0Q', // English Female
  tamilRajan: 'NsQE1nARp8lz1QelRCh9', // Tanglish / Tamil (Rajan)
} as const;

export const ELEVENLABS_MODELS = [
  'eleven_multilingual_v2',
  'eleven_flash_v2_5',
  'eleven_turbo_v2_5',
] as const;

export function getVoiceIdForHonorific(honorific: UserHonorific): string {
  return honorific === "ma'am" ? ELEVENLABS_VOICES["ma'am"] : ELEVENLABS_VOICES.sir;
}

export function getActiveVoiceId(
  honorific: UserHonorific,
  voiceLanguage: VoiceLanguage = getStoredVoiceLanguage()
): string {
  if (voiceLanguage === 'ta') {
    return ELEVENLABS_VOICES.tamilRajan;
  }
  return getVoiceIdForHonorific(honorific);
}

export function formatHonorificLabel(honorific: UserHonorific): 'Sir' | "Ma'am" {
  return honorific === "ma'am" ? "Ma'am" : 'Sir';
}

export function getStoredHonorific(): UserHonorific {
  try {
    const raw = (localStorage.getItem(STORAGE_KEYS.USER_HONORIFIC) ?? '').trim().toLowerCase();
    return raw === "ma'am" || raw === 'maam' || raw === 'madam' ? "ma'am" : 'sir';
  } catch {
    return 'sir';
  }
}

export function getStoredVoiceLanguage(): VoiceLanguage {
  try {
    const raw = (localStorage.getItem(STORAGE_KEYS.VOICE_LANGUAGE) ?? '').trim().toLowerCase();
    return raw === 'ta' || raw === 'tamil' || raw === 'tanglish' ? 'ta' : 'en';
  } catch {
    return 'en';
  }
}

export function getGreetingMessage(
  honorific: UserHonorific = getStoredHonorific(),
  voiceLanguage: VoiceLanguage = getStoredVoiceLanguage()
): string {
  const label = formatHonorificLabel(honorific);
  if (voiceLanguage === 'ta') {
    return `வணக்கம் ${label}, Sachu Evo core online-ஆ இருக்கு. சொல்லுங்க, என்ன help வேணும்?`;
  }
  return `Sachu Evo core online. How may I serve you, ${label}?`;
}

export const TANGLISH_SYSTEM_INSTRUCTION =
  'VOICE & LANGUAGE MODE: Natural everyday Chennai Tanglish ("Rajan" mode). ' +
  'Respond in natural, friendly spoken Chennai Tanglish: keep everyday English nouns/terms (like mobile, charge, full, charger, remove, message, mail, app, time, battery, notes, study guide, PDF, weather, Sir, Ma\'am) in English letters, and write Tamil verbs/connectors/grammar in natural Tamil script (for example: "Sir, உங்க Daily Briefing ready-ஆ இருக்கு..."). ' +
  'Do NOT use overly formal pure literary Tamil (Senthamizh); sound natural like a helpful friend in Chennai.';

export function buildSystemPrompt(
  honorific: UserHonorific = getStoredHonorific(),
  voiceLanguage: VoiceLanguage = getStoredVoiceLanguage()
): string {
  const label = formatHonorificLabel(honorific);
  const pronoun = label === "Ma'am" ? 'she' : 'he';
  const langRule =
    voiceLanguage === 'ta'
      ? ` ${TANGLISH_SYSTEM_INSTRUCTION}`
      : ' Reply in crisp, authoritative English (unless the user explicitly asks in another language).';
  return `${BRANDING.SYSTEM_PROMPT}${langRule} Always address the user respectfully as "${label}" in your responses (matching a refined JARVIS/Sachu AI assistant style). When speaking on the user's behalf in phone call relays or third-person scripts, say "${label}" and use the pronoun "${pronoun}" (for example: "Hello, this is Sachu AI speaking. ${label} wanted me to inform you that ${pronoun} ...").`;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3-flash';

export const GEMINI_MODELS = [
  {
    id: 'gemini-3-flash',
    label: 'Gemini 3 Flash (Primary - Auto Fallback)',
    description: 'Primary fast multimodal model with automatic Gemini 3.5 Flash-Lite fallback.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Fast & Active Fallback)',
    description: 'Active low-latency multimodal engine with minimal token footprint.',
  },
  {
    id: 'gemini-3.5-flash',
    label: 'Gemini 3.5 Flash (High Intelligence)',
    description: 'Higher-intelligence reasoning, coding, and vision analysis.',
  },
] as const;

export const OPENROUTER_DEFAULT_MODEL = 'openrouter/free';
