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
  GEMINI_API_KEY: 'user_gemini_api_key',
  OPENROUTER_API_KEY: 'user_openrouter_api_key',
  USER_HONORIFIC: 'user_honorific',
  PRIMARY_PROVIDER: 'sachu_primary_provider',
  GEMINI_MODEL: 'sachu_gemini_model',
  FLOATING_ORB_ENABLED: 'sachu_floating_orb_enabled',
  WAKE_WORD_ENABLED: 'sachu_wake_word_enabled',
  WALLPAPER_FITNESS_HUD: 'sachu_wallpaper_fitness_hud',
  MONOCHROME_MODE: 'sachu_monochrome_mode',
  MANUAL_STEPS: 'sachu_manual_steps',
} as const;

export function getStoredHonorific(): 'sir' | "ma'am" {
  try {
    return localStorage.getItem(STORAGE_KEYS.USER_HONORIFIC) === "ma'am" ? "ma'am" : 'sir';
  } catch {
    return 'sir';
  }
}

export function getGreetingMessage(honorific: 'sir' | "ma'am" = getStoredHonorific()): string {
  return `Sachu Evo core online. How may I serve you, ${honorific}?`;
}

export function buildSystemPrompt(honorific: 'sir' | "ma'am" = getStoredHonorific()): string {
  return `${BRANDING.SYSTEM_PROMPT} Always address the user respectfully as "${honorific}" in your responses (matching a refined JARVIS/Sachu AI assistant style).`;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const GEMINI_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Recommended - Fast & Active)',
    description: 'Active low-latency multimodal engine with minimal token footprint.',
  },
  {
    id: 'gemini-3.5-flash',
    label: 'Gemini 3.5 Flash (High Intelligence)',
    description: 'Higher-intelligence reasoning, coding, and vision analysis.',
  },
] as const;

export const OPENROUTER_DEFAULT_MODEL = 'openrouter/free';
