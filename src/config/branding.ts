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
    'Reply concisely and authoritatively (1 to 3 sentences unless asked for detail) in the exact same language the user used—English for English, Tanglish or Tamil for Tamil/Tanglish. ' +
    'When the user uploads an image, screenshot, PDF, or document without specific text, automatically read it and solve or explain the question or notes clearly step by step. ' +
    'Avoid markdown symbols, asterisks, emojis, or stage directions in spoken responses.',
} as const;

export const STORAGE_KEYS = {
  GEMINI_API_KEY: 'sachu_user_gemini_api_key',
  LEGACY_GEMINI_API_KEY: 'user_gemini_api_key',
  SKIP_API_ONBOARDING: 'sachu_skip_api_onboarding',
  OPENROUTER_API_KEY: 'user_openrouter_api_key',
  ELEVENLABS_API_KEY: 'sachu_elevenlabs_api_key',
  USER_HONORIFIC: 'user_honorific',
  PRIMARY_PROVIDER: 'sachu_primary_provider',
  GEMINI_MODEL: 'sachu_gemini_model',
  WAKE_WORD_ENABLED: 'sachu_wake_word_enabled',
  WHISPER_NOTIFICATIONS: 'sachu_whisper_notifications',
  WALLPAPER_FITNESS_HUD: 'sachu_wallpaper_fitness_hud',
  MANUAL_STEPS: 'sachu_manual_steps',
  SECRET_DIAL_CODE: 'sachu_secret_dial_code',
} as const;

export const ELEVENLABS_VOICES = {
  sir: 'C6J5avpvCt5D3XfSKeaC', // Male — Ancient Beast
  "ma'am": 'weA4Q36twV5kwSaTEL0Q', // Female
} as const;

export const ELEVENLABS_MODELS = ['eleven_flash_v2_5', 'eleven_turbo_v2_5'] as const;

export function getVoiceIdForHonorific(honorific: 'sir' | "ma'am"): string {
  return honorific === "ma'am" ? ELEVENLABS_VOICES["ma'am"] : ELEVENLABS_VOICES.sir;
}

export function formatHonorificLabel(honorific: 'sir' | "ma'am"): 'Sir' | "Ma'am" {
  return honorific === "ma'am" ? "Ma'am" : 'Sir';
}

export function getStoredHonorific(): 'sir' | "ma'am" {
  try {
    const raw = (localStorage.getItem(STORAGE_KEYS.USER_HONORIFIC) ?? '').trim().toLowerCase();
    return raw === "ma'am" || raw === 'maam' || raw === 'madam' ? "ma'am" : 'sir';
  } catch {
    return 'sir';
  }
}

export function getGreetingMessage(honorific: 'sir' | "ma'am" = getStoredHonorific()): string {
  return `Sachu Evo core online. How may I serve you, ${formatHonorificLabel(honorific)}?`;
}

export function buildSystemPrompt(honorific: 'sir' | "ma'am" = getStoredHonorific()): string {
  const label = formatHonorificLabel(honorific);
  const pronoun = label === "Ma'am" ? 'she' : 'he';
  return `${BRANDING.SYSTEM_PROMPT} Always address the user respectfully as "${label}" in your responses (matching a refined JARVIS/Sachu AI assistant style). When speaking on the user's behalf in phone call relays or third-person scripts, say "${label}" and use the pronoun "${pronoun}" (for example: "Hello, this is Sachu AI speaking. ${label} wanted me to inform you that ${pronoun} ...").`;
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
