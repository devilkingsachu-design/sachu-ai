import { callJsonPlanner, isAllGeminiModelsBusyError } from './aiClient';
import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import {
  parseDirectWhatsAppChainCommand,
  parseLocalAppSearchPlan,
  parseLocalCameraCapturePlan,
  parseLocalDownloadDeletePlan,
} from './agentRouter';
import {
  buildCallRelayActionPlan,
  buildWhatsAppVoiceNotePlan,
  parseCallAndRelayCommand,
  parseWhatsAppVoiceNoteCommand,
} from './callParser';
import {
  buildOrderActionPlan,
  parseOrderCommand,
} from './orderParser';
import {
  loadSessionEntities,
  saveSessionEntities,
} from './sessionMemory';
import { executeRoutineMacro } from './routines';
import {
  executeSmartReminder,
  parseSmartReminderCommand,
} from './reminders';
import {
  buildTravelBookingPlan,
  parseTravelCommand,
} from './travelParser';
import type {
  ActionPlan,
  ActionStep,
  ActionStepType,
  PendingConfirmation,
  PrepareDeleteResult,
  StoredSettings,
  UserHonorific,
} from '../types/assistant';

const ALLOWED_STEP_TYPES = new Set<ActionStepType>([
  'OPEN_APP',
  'CAPTURE_GALLERY_PHOTO',
  'CALL_AND_SPEAK_RELAY',
  'SEND_WHATSAPP_VOICE_NOTE',
  'SEND_WHATSAPP_DIRECT',
  'ORDER_FOOD_OR_PRODUCT',
  'UI_INTERACT',
  'READ_SCREEN_AND_DECIDE',
  'ANALYZE_CURRENT_SCREEN',
  'EXECUTE_ROUTINE',
  'DAILY_BRIEFING',
  'SET_SMART_REMINDER',
  'BOOK_TRAVEL_OR_RIDE',
  'open_app',
  'tap_search_and_type',
  'click_nth_result',
  'seek_video_seconds',
  'click_text',
  'type_text',
  'scroll',
  'wait_ms',
  'prepare_delete_recent_file',
  'OPEN_CAMERA',
  'SWITCH_SELFIE',
  'CAPTURE_PHOTO',
  'SEND_WHATSAPP_MEDIA',
]);

const ATOMIC_SEQUENCE_TYPES = new Set<ActionStepType>([
  'OPEN_APP',
  'CAPTURE_GALLERY_PHOTO',
  'CALL_AND_SPEAK_RELAY',
  'SEND_WHATSAPP_VOICE_NOTE',
  'SEND_WHATSAPP_DIRECT',
  'ORDER_FOOD_OR_PRODUCT',
  'UI_INTERACT',
  'READ_SCREEN_AND_DECIDE',
  'OPEN_CAMERA',
  'SWITCH_SELFIE',
  'CAPTURE_PHOTO',
  'SEND_WHATSAPP_MEDIA',
]);

const ACTION_PLAN_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    isActionPlan: {
      type: 'BOOLEAN',
      description:
        'True if the user wants Sachu AI to operate the phone (open apps, capture gallery photos/selfies, place speakerphone call-and-speak relays, click/type/scroll/back/home, inspect the screen dynamically, search, play/skip videos, or find/delete a downloaded file). False for pure conversation, study help, or general Q&A.',
    },
    spokenSummary: {
      type: 'STRING',
      description:
        'One brief, calm, Ultron-style confirmation sentence to speak aloud before executing (no markdown or emojis). Empty string if isActionPlan is false.',
    },
    steps: {
      type: 'ARRAY',
      description: 'Ordered atomic actions for executeAutonomousTask.',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: [
              'OPEN_APP',
              'CAPTURE_GALLERY_PHOTO',
              'CALL_AND_SPEAK_RELAY',
              'SEND_WHATSAPP_VOICE_NOTE',
              'SEND_WHATSAPP_DIRECT',
              'ORDER_FOOD_OR_PRODUCT',
              'UI_INTERACT',
              'READ_SCREEN_AND_DECIDE',
              'ANALYZE_CURRENT_SCREEN',
              'EXECUTE_ROUTINE',
              'DAILY_BRIEFING',
              'SET_SMART_REMINDER',
              'BOOK_TRAVEL_OR_RIDE',
              'OPEN_CAMERA',
              'SWITCH_SELFIE',
              'CAPTURE_PHOTO',
              'SEND_WHATSAPP_MEDIA',
              'open_app',
              'tap_search_and_type',
              'click_nth_result',
              'seek_video_seconds',
              'click_text',
              'type_text',
              'scroll',
              'wait_ms',
              'prepare_delete_recent_file',
            ],
          },
          type: { type: 'STRING' },
          appName: { type: 'STRING' },
          packageName: { type: 'STRING' },
          lens: { type: 'STRING', enum: ['front', 'back'] },
          saveToGallery: { type: 'BOOLEAN' },
          shareToWhatsAppContact: { type: 'STRING' },
          contactName: { type: 'STRING' },
          spokenMessage: { type: 'STRING' },
          intent: { type: 'STRING', enum: ['CLICK', 'TYPE', 'SCROLL', 'BACK', 'HOME'] },
          targetText: { type: 'STRING' },
          inputText: { type: 'STRING' },
          goal: { type: 'STRING' },
          platform: { type: 'STRING', enum: ['swiggy', 'zomato', 'amazon', 'flipkart', 'auto'] },
          itemQuery: { type: 'STRING' },
          contact: { type: 'STRING' },
          query: { type: 'STRING' },
          submit: { type: 'BOOLEAN' },
          index: { type: 'INTEGER' },
          seconds: { type: 'INTEGER' },
          text: { type: 'STRING' },
          direction: { type: 'STRING', enum: ['down', 'up'] },
          ms: { type: 'INTEGER' },
          category: { type: 'STRING', enum: ['video', 'any'] },
          folder: { type: 'STRING' },
          mode: { type: 'STRING', enum: ['gaming', 'sleep', 'focus', 'normal'] },
          alarmTime: { type: 'STRING' },
          reminderKind: { type: 'STRING', enum: ['time', 'location'] },
          reminderTask: { type: 'STRING' },
          triggerAtMs: { type: 'NUMBER' },
          placeQuery: { type: 'STRING' },
          locationMode: { type: 'STRING', enum: ['arrive', 'leave'] },
          travelMode: { type: 'STRING', enum: ['bus', 'train', 'cab', 'bike'] },
          origin: { type: 'STRING' },
          destination: { type: 'STRING' },
          travelDate: { type: 'STRING' },
          preferredPackage: { type: 'STRING' },
          passengerJson: { type: 'STRING' },
        },
        required: ['action'],
      },
    },
  },
  required: ['isActionPlan', 'spokenSummary', 'steps'],
};

function buildPlannerSystemPrompt(honorific: UserHonorific = getStoredHonorific()): string {
  const label = formatHonorificLabel(honorific);
  const pronoun = label === "Ma'am" ? 'she' : 'he';
  return `You are the Universal Autonomous Android Agent Planner for SACHU AI.
You understand English, Tamil, and Tanglish (Romanized Tamil mixed with English).
The active user honorific is "${label}" (third-person pronoun: "${pronoun}"). ALWAYS use "${label}" and "${pronoun}" in confirmations and phone call relay scripts.

Decide if the user's request asks to operate the Android device or execute one or more tasks across any app.
If it is purely conversation, tutoring, explanation, or general Q&A, return:
{ "isActionPlan": false, "spokenSummary": "", "steps": [] }

Otherwise, break ANY natural language request into an ordered "steps" array using these atomic actions:
1. OPEN_APP — { "action": "OPEN_APP", "appName": "YouTube", "packageName": "com.google.android.youtube" }
   Known packages: YouTube=com.google.android.youtube, Chrome=com.android.chrome, WhatsApp=com.whatsapp, Settings=com.android.settings, Maps=com.google.android.apps.maps, Spotify=com.spotify.music, Instagram=com.instagram.android, Telegram=org.telegram.messenger, Gmail=com.google.android.gm, Play Store=com.android.vending.
2. CAPTURE_GALLERY_PHOTO — { "action": "CAPTURE_GALLERY_PHOTO", "lens": "front" | "back", "saveToGallery": true, "shareToWhatsAppContact": "optional name" }
   ALWAYS prefer CAPTURE_GALLERY_PHOTO when the user wants to take a photo or selfie and save it to Gallery and/or send it on WhatsApp! Use lens="front" for selfies, lens="back" otherwise.
3. CALL_AND_SPEAK_RELAY — { "action": "CALL_AND_SPEAK_RELAY", "contactName": "Mom", "spokenMessage": "Hello, this is Sachu AI speaking on behalf of ${label}. ${label === "Ma'am" ? 'She' : 'He'} wanted me to inform you that ${pronoun} does not want dinner today." }
   Use whenever the user asks to call someone and tell/inform/say/ask/let know a message to them aloud! Extract ONLY the contact name (before any separator like "tell", "inform", "say", "ask", "and tell", "to tell") into contactName. Rewrite first-person words ("I", "I'm", "my", "me") into third-person matching "${label}".
3b. SEND_WHATSAPP_VOICE_NOTE — { "action": "SEND_WHATSAPP_VOICE_NOTE", "contactName": "Mom", "spokenMessage": "Hello, this is Sachu AI speaking on behalf of ${label}. ${label === "Ma'am" ? 'She' : 'He'} wanted me to inform you that ${pronoun} will be home late." }
   Use whenever the user asks to send a voice message/note on WhatsApp or tell/inform someone a message on WhatsApp! Extract ONLY the contact name into contactName and rewrite first-person words into third-person matching "${label}".
3c. ORDER_FOOD_OR_PRODUCT — { "action": "ORDER_FOOD_OR_PRODUCT", "platform": "swiggy" | "zomato" | "amazon" | "flipkart", "itemQuery": "biryani" }
   Use whenever the user asks to order food or buy a product (Swiggy/Zomato for food, Amazon/Flipkart for products). Default to "swiggy" for food and "amazon" for products when platform is unspecified.
4. UI_INTERACT — { "action": "UI_INTERACT", "intent": "CLICK" | "TYPE" | "SCROLL" | "BACK" | "HOME", "targetText": "...", "inputText": "..." }
5. READ_SCREEN_AND_DECIDE — { "action": "READ_SCREEN_AND_DECIDE", "goal": "concise description of the goal to accomplish on the current app screen" }
   Use for open-ended, unfamiliar, or multi-screen app tasks where Sachu AI should inspect live screen nodes and decide step-by-step until done!
6. tap_search_and_type — { "action": "tap_search_and_type", "query": "...", "submit": true }
7. click_nth_result — { "action": "click_nth_result", "index": 3 } (1-based index)
8. seek_video_seconds — { "action": "seek_video_seconds", "seconds": 60 } (forward +, rewind -)
9. wait_ms — { "action": "wait_ms", "ms": 1500 }
10. prepare_delete_recent_file — { "action": "prepare_delete_recent_file", "category": "video" | "any", "folder": "Download" }
   ALWAYS use prepare_delete_recent_file (never blind deletion) whenever asked to find/delete a recently downloaded movie/file.
11. EXECUTE_ROUTINE — { "action": "EXECUTE_ROUTINE", "mode": "gaming" | "sleep" | "focus" | "normal", "alarmTime": "optional HH:MM" }
   Use for Gaming Mode, Sleep Mode, Work/Focus Mode, or restoring Normal Mode.
12. DAILY_BRIEFING — { "action": "DAILY_BRIEFING" }
   Use for morning briefing, status report, or daily summary requests.
13. ANALYZE_CURRENT_SCREEN — { "action": "ANALYZE_CURRENT_SCREEN", "goal": "question or request about the active screen" }
   Use when the user asks "analyze my screen", "what's on my screen", "summarize this", or "help me reply to this".
14. SET_SMART_REMINDER — { "action": "SET_SMART_REMINDER", "reminderKind": "time" | "location", "reminderTask": "...", "triggerAtMs": 1735490000000, "placeQuery": "Ongur", "locationMode": "arrive" | "leave" }
   Use whenever the user asks to be reminded at a time/delay or when reaching/leaving a location.
15. BOOK_TRAVEL_OR_RIDE — { "action": "BOOK_TRAVEL_OR_RIDE", "travelMode": "bus" | "train" | "cab" | "bike", "origin": "optional source city", "destination": "target city or drop", "travelDate": "Today/Tomorrow/Weekday" }
   Use for Bus (redBus/AbhiBus), Train (ixigo/IRCTC), or Cab/Bike (Uber/Rapido) booking commands.

Tone for spokenSummary: calm, crisp, poised Ultron-style confirmation in one short sentence addressing "${label}" (e.g., "Understood, ${label}. Capturing a front-facing photo to your gallery and dispatching it to Mom on WhatsApp." or "Consider it done, ${label}. Calling Amma on speakerphone to deliver your message.").

Examples:
User: "take a selfie and send it to Mom on WhatsApp"
-> {
  "isActionPlan": true,
  "spokenSummary": "Understood, ${label}. Capturing a selfie to your gallery and forwarding it to Mom on WhatsApp.",
  "steps": [
    { "action": "CAPTURE_GALLERY_PHOTO", "lens": "front", "saveToGallery": true, "shareToWhatsAppContact": "Mom" }
  ]
}

User: "call Mom and tell her I don't want dinner today"
-> {
  "isActionPlan": true,
  "spokenSummary": "Understood, ${label}. Placing a speakerphone call to Mom and relaying your message once she answers.",
  "steps": [
    { "action": "CALL_AND_SPEAK_RELAY", "contactName": "Mom", "spokenMessage": "Hello, this is Sachu AI speaking on behalf of ${label}. ${label === "Ma'am" ? 'She' : 'He'} wanted me to inform you that ${pronoun} doesn't want dinner today." }
  ]
}

User: "open Settings and turn on Dark theme"
-> {
  "isActionPlan": true,
  "spokenSummary": "At once, ${label}. Opening Settings and locating the Dark theme toggle.",
  "steps": [
    { "action": "OPEN_APP", "appName": "Settings", "packageName": "com.android.settings" },
    { "action": "READ_SCREEN_AND_DECIDE", "goal": "Open Display settings and turn on Dark theme." }
  ]
}

Always return valid JSON matching the exact schema.`;
}

export const MAX_AGENT_STEPS = 10;

const DYNAMIC_DECIDE_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    done: {
      type: 'BOOLEAN',
      description:
        'True ONLY when the user end goal is ACTUALLY visible and confirmed on the live screen (e.g., Google Maps place card, Swiggy/Zomato cart, WhatsApp sent checkmark). NEVER return true after only opening an app or typing a search.',
    },
    goalConfirmed: {
      type: 'BOOLEAN',
      description:
        'True only when concrete visual evidence of the finished destination state is present in screenNodes.',
    },
    summary: {
      type: 'STRING',
      description: 'Brief calm status message describing what is visibly confirmed on screen.',
    },
    discoveredShopName: {
      type: 'STRING',
      description: 'Exact restaurant, store, or shop name visible on screen if relevant.',
    },
    discoveredDistance: {
      type: 'STRING',
      description: 'Exact distance (e.g., "1.2 km") visible on screen if relevant.',
    },
    nextAction: {
      type: 'OBJECT',
      properties: {
        intent: { type: 'STRING', enum: ['CLICK', 'TYPE', 'SCROLL', 'BACK', 'HOME'] },
        targetText: { type: 'STRING' },
        inputText: { type: 'STRING' },
        direction: { type: 'STRING', enum: ['down', 'up'] },
      },
    },
  },
  required: ['done', 'goalConfirmed', 'summary'],
};

const DYNAMIC_DECIDE_SYSTEM_PROMPT = `You are the closed-loop Android Screen Co-Pilot for SACHU AI (up to 10 iterative steps).
You receive:
- The user's end goal
- Session entity memory (lastRestaurantName, lastItemQuery, lastContactName, lastDistance)
- Previously attempted actions
- A compact JSON snapshot of visible Accessibility nodes on the current Android screen (text, contentDescription, viewId, clickable, editable, scrollable).

Pick the single best next atomic action to move closer to the end goal:
- CLICK: set targetText to the exact visible text or contentDescription of the button/row to tap.
- TYPE: set inputText (and optional targetText of the input field label/hint).
- SCROLL: set direction to "down" or "up".
- BACK: navigate back only if stuck on a wrong dialog. NEVER issue HOME automatically after a messaging or WhatsApp task so the user stays on the completed chat.

CRITICAL RULES:
- Return { "done": true, "goalConfirmed": true, ... } ONLY when the target destination state is clearly visible in screenNodes (for example, the Google Maps place card showing the shop name, the Swiggy/Zomato cart, or the WhatsApp sent state).
- NEVER stop early just because an app opened or a search ran — keep issuing nextAction steps (up to 10 steps) until the goal is actually confirmed on screen.
- If a shop/restaurant name or distance is visible on screen, populate discoveredShopName and discoveredDistance so session memory stores them.
- Never loop infinitely on the exact same failed action. Return strictly valid JSON.`;

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function normalizeStep(raw: Record<string, unknown>): ActionStep | null {
  const token = String(raw.action ?? raw.type ?? '').trim();
  const upper = token.toUpperCase();
  const lower = token.toLowerCase();

  if (upper === 'OPEN_APP') {
    const appName = typeof raw.appName === 'string' ? raw.appName.trim() : undefined;
    const packageName = typeof raw.packageName === 'string' ? raw.packageName.trim() : undefined;
    if (!appName && !packageName) return null;
    return {
      type: 'OPEN_APP',
      action: 'OPEN_APP',
      ...(appName ? { appName } : {}),
      ...(packageName ? { packageName } : {}),
    };
  }

  if (upper === 'CAPTURE_GALLERY_PHOTO') {
    const lens: 'front' | 'back' = String(raw.lens ?? 'back').toLowerCase().includes('front') ? 'front' : 'back';
    const shareToWhatsAppContact = String(raw.shareToWhatsAppContact ?? raw.contact ?? '').trim();
    return {
      type: 'CAPTURE_GALLERY_PHOTO',
      action: 'CAPTURE_GALLERY_PHOTO',
      lens,
      saveToGallery: raw.saveToGallery !== false,
      ...(shareToWhatsAppContact ? { shareToWhatsAppContact } : {}),
    };
  }

  if (upper === 'CALL_AND_SPEAK_RELAY') {
    const contactName = String(raw.contactName ?? raw.contact ?? raw.recipient ?? '').trim();
    const spokenMessage = String(raw.spokenMessage ?? raw.message ?? raw.text ?? '').trim();
    if (!contactName || !spokenMessage) return null;
    return {
      type: 'CALL_AND_SPEAK_RELAY',
      action: 'CALL_AND_SPEAK_RELAY',
      contactName,
      spokenMessage,
    };
  }

  if (upper === 'SEND_WHATSAPP_VOICE_NOTE') {
    const contactName = String(raw.contactName ?? raw.contact ?? raw.recipient ?? '').trim();
    const spokenMessage = String(raw.spokenMessage ?? raw.message ?? raw.text ?? '').trim();
    if (!contactName || !spokenMessage) return null;
    return {
      type: 'SEND_WHATSAPP_VOICE_NOTE',
      action: 'SEND_WHATSAPP_VOICE_NOTE',
      contactName,
      spokenMessage,
    };
  }

  if (upper === 'SEND_WHATSAPP_DIRECT') {
    const contactName = String(raw.contactName ?? raw.contact ?? raw.recipient ?? '').trim();
    const messageText = String(raw.inputText ?? raw.spokenMessage ?? raw.message ?? raw.text ?? '').trim();
    if (!contactName || !messageText) return null;
    return {
      type: 'SEND_WHATSAPP_DIRECT',
      action: 'SEND_WHATSAPP_DIRECT',
      contactName,
      inputText: messageText,
    };
  }

  if (upper === 'ORDER_FOOD_OR_PRODUCT') {
    const itemQuery = String(raw.itemQuery ?? raw.query ?? raw.text ?? '').trim();
    if (!itemQuery) return null;
    const rawPlatform = String(raw.platform ?? raw.preferredPlatform ?? 'auto').trim().toLowerCase();
    const platform = (['swiggy', 'zomato', 'amazon', 'flipkart', 'auto'].includes(rawPlatform)
      ? rawPlatform
      : 'auto') as 'swiggy' | 'zomato' | 'amazon' | 'flipkart' | 'auto';
    return {
      type: 'ORDER_FOOD_OR_PRODUCT',
      action: 'ORDER_FOOD_OR_PRODUCT',
      platform,
      itemQuery,
    };
  }

  if (upper === 'UI_INTERACT') {
    const rawIntent = String(raw.intent ?? 'CLICK').trim().toUpperCase();
    const intent = (['CLICK', 'TYPE', 'SCROLL', 'BACK', 'HOME'].includes(rawIntent)
      ? rawIntent
      : 'CLICK') as 'CLICK' | 'TYPE' | 'SCROLL' | 'BACK' | 'HOME';
    const targetText = typeof raw.targetText === 'string' ? raw.targetText.trim() : undefined;
    const inputText = typeof raw.inputText === 'string' ? raw.inputText : undefined;
    const direction = String(raw.direction ?? 'down').toLowerCase() === 'up' ? 'up' : 'down';
    return {
      type: 'UI_INTERACT',
      action: 'UI_INTERACT',
      intent,
      ...(targetText ? { targetText } : {}),
      ...(inputText !== undefined ? { inputText } : {}),
      ...(intent === 'SCROLL' ? { direction } : {}),
    };
  }

  if (upper === 'READ_SCREEN_AND_DECIDE') {
    const goal = String(raw.goal ?? raw.text ?? raw.query ?? '').trim();
    if (!goal) return null;
    return {
      type: 'READ_SCREEN_AND_DECIDE',
      action: 'READ_SCREEN_AND_DECIDE',
      goal,
    };
  }

  if (upper === 'OPEN_CAMERA' || upper === 'SWITCH_SELFIE' || upper === 'CAPTURE_PHOTO') {
    const canonical = upper as ActionStepType;
    return { type: canonical, action: canonical };
  }
  if (upper === 'SEND_WHATSAPP_MEDIA') {
    const contact = String(raw.contact ?? raw.recipient ?? raw.to ?? raw.name ?? '').trim();
    return {
      type: 'SEND_WHATSAPP_MEDIA',
      action: 'SEND_WHATSAPP_MEDIA',
      ...(contact ? { contact } : {}),
    };
  }

  const rawType = lower as ActionStepType;
  if (!ALLOWED_STEP_TYPES.has(rawType)) return null;

  switch (rawType) {
    case 'open_app': {
      const appName = typeof raw.appName === 'string' ? raw.appName.trim() : undefined;
      const packageName = typeof raw.packageName === 'string' ? raw.packageName.trim() : undefined;
      if (!appName && !packageName) return null;
      return {
        type: 'open_app',
        ...(appName ? { appName } : {}),
        ...(packageName ? { packageName } : {}),
      };
    }
    case 'tap_search_and_type': {
      const query = String(raw.query ?? raw.text ?? '').trim();
      if (!query) return null;
      return {
        type: 'tap_search_and_type',
        query,
        submit: raw.submit !== false,
      };
    }
    case 'click_nth_result': {
      const num = Number(raw.index ?? 1);
      const index = Number.isFinite(num) ? Math.max(1, Math.min(20, Math.round(num))) : 1;
      return { type: 'click_nth_result', index };
    }
    case 'seek_video_seconds': {
      const num = Number(raw.seconds ?? 60);
      const seconds = Number.isFinite(num) ? Math.max(-600, Math.min(600, Math.round(num))) : 60;
      return { type: 'seek_video_seconds', seconds };
    }
    case 'click_text': {
      const text = String(raw.text ?? '').trim();
      if (!text) return null;
      return { type: 'click_text', text };
    }
    case 'type_text': {
      const text = String(raw.text ?? '').trim();
      if (!text) return null;
      return { type: 'type_text', text };
    }
    case 'scroll': {
      const dir = String(raw.direction ?? 'down').toLowerCase() === 'up' ? 'up' : 'down';
      return { type: 'scroll', direction: dir };
    }
    case 'wait_ms': {
      const num = Number(raw.ms ?? 1000);
      const ms = Number.isFinite(num) ? Math.max(100, Math.min(15000, Math.round(num))) : 1000;
      return { type: 'wait_ms', ms };
    }
    case 'prepare_delete_recent_file': {
      const catRaw = String(raw.category ?? 'any').toLowerCase();
      const category: 'video' | 'any' =
        catRaw.includes('video') || catRaw.includes('movie') ? 'video' : 'any';
      const folder = typeof raw.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : 'Download';
      return { type: 'prepare_delete_recent_file', category, folder };
    }
    case 'SET_SMART_REMINDER': {
      const reminderKind = String(raw.reminderKind ?? 'time').toLowerCase() === 'location' ? 'location' : 'time';
      const reminderTask = String(raw.reminderTask ?? raw.text ?? '').trim();
      if (!reminderTask) return null;
      return {
        type: 'SET_SMART_REMINDER',
        action: 'SET_SMART_REMINDER',
        reminderKind,
        reminderTask,
        ...(typeof raw.triggerAtMs === 'number' ? { triggerAtMs: raw.triggerAtMs } : {}),
        ...(typeof raw.placeQuery === 'string' && raw.placeQuery.trim()
          ? { placeQuery: raw.placeQuery.trim() }
          : {}),
        locationMode: String(raw.locationMode ?? 'arrive').toLowerCase() === 'leave' ? 'leave' : 'arrive',
      };
    }
    case 'BOOK_TRAVEL_OR_RIDE': {
      const modeRaw = String(raw.travelMode ?? 'bus').toLowerCase();
      const travelMode: 'bus' | 'train' | 'cab' | 'bike' =
        modeRaw === 'train' || modeRaw === 'cab' || modeRaw === 'bike' ? modeRaw : 'bus';
      const destination = String(raw.destination ?? raw.query ?? '').trim();
      if (!destination) return null;
      return {
        type: 'BOOK_TRAVEL_OR_RIDE',
        action: 'BOOK_TRAVEL_OR_RIDE',
        travelMode,
        origin: String(raw.origin ?? '').trim(),
        destination,
        travelDate: String(raw.travelDate ?? 'Today').trim(),
        ...(typeof raw.preferredPackage === 'string' && raw.preferredPackage.trim()
          ? { preferredPackage: raw.preferredPackage.trim() }
          : {}),
        ...(typeof raw.passengerJson === 'string' ? { passengerJson: raw.passengerJson } : {}),
      };
    }
    default:
      return null;
  }
}

/**
 * Sends a voice/multi-step user command to Gemini (or OpenRouter fallback)
 * to produce a structured JSON array of primitive Android actions.
 */
export async function planCommandWithAI(
  userCommand: string,
  settings: StoredSettings
): Promise<ActionPlan> {
  const clean = userCommand.trim();
  if (!clean) {
    return { isActionPlan: false, spokenSummary: '', steps: [] };
  }

  // Deterministic WhatsApp voice note, direct WhatsApp text chain, food/product order & call+message splits before consulting Gemini
  const parsedVoiceNote = parseWhatsAppVoiceNoteCommand(clean, settings.honorific);
  if (parsedVoiceNote) {
    return buildWhatsAppVoiceNotePlan(parsedVoiceNote, settings.honorific);
  }

  const parsedDirectWa = parseDirectWhatsAppChainCommand(clean);
  if (parsedDirectWa) {
    const label = formatHonorificLabel(settings.honorific);
    saveSessionEntities({ lastContactName: parsedDirectWa.contactName });
    return {
      isActionPlan: true,
      spokenSummary: `On it, ${label}. Opening WhatsApp to send "${parsedDirectWa.messageText}" to ${parsedDirectWa.contactName}.`,
      steps: [
        {
          type: 'SEND_WHATSAPP_DIRECT',
          action: 'SEND_WHATSAPP_DIRECT',
          contactName: parsedDirectWa.contactName,
          inputText: parsedDirectWa.messageText,
        },
      ],
    };
  }

  const parsedOrder = parseOrderCommand(clean);
  if (parsedOrder) {
    return buildOrderActionPlan(parsedOrder, settings.honorific);
  }

  const parsedTravel = parseTravelCommand(clean);
  if (parsedTravel) {
    return buildTravelBookingPlan(parsedTravel, settings.honorific);
  }

  const parsedRelay = parseCallAndRelayCommand(clean, settings.honorific);
  if (parsedRelay?.isRelay && parsedRelay.spokenMessage) {
    return buildCallRelayActionPlan(parsedRelay, settings.honorific);
  }

  const rawJson = await callJsonPlanner({
    settings,
    systemPrompt: buildPlannerSystemPrompt(settings.honorific),
    userPrompt: clean,
    responseSchema: ACTION_PLAN_SCHEMA,
  });

  const parsed = JSON.parse(stripCodeFences(rawJson)) as {
    isActionPlan?: boolean;
    spokenSummary?: string;
    steps?: Array<Record<string, unknown>>;
  };

  if (!parsed.isActionPlan || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    return { isActionPlan: false, spokenSummary: '', steps: [] };
  }

  const steps = parsed.steps
    .map((s) => (s && typeof s === 'object' ? normalizeStep(s) : null))
    .filter((s): s is ActionStep => s !== null);

  if (steps.length === 0) {
    return { isActionPlan: false, spokenSummary: '', steps: [] };
  }

  return {
    isActionPlan: true,
    spokenSummary: (parsed.spokenSummary ?? '').trim() || `Executing ${steps.length} steps now.`,
    steps,
  };
}

const OFFLINE_APP_PACKAGES: Record<string, { appName: string; packageName: string }> = {
  youtube: { appName: 'YouTube', packageName: 'com.google.android.youtube' },
  chrome: { appName: 'Chrome', packageName: 'com.android.chrome' },
  whatsapp: { appName: 'WhatsApp', packageName: 'com.whatsapp' },
  settings: { appName: 'Settings', packageName: 'com.android.settings' },
  maps: { appName: 'Maps', packageName: 'com.google.android.apps.maps' },
  'google maps': { appName: 'Google Maps', packageName: 'com.google.android.apps.maps' },
  spotify: { appName: 'Spotify', packageName: 'com.spotify.music' },
  instagram: { appName: 'Instagram', packageName: 'com.instagram.android' },
  telegram: { appName: 'Telegram', packageName: 'org.telegram.messenger' },
  gmail: { appName: 'Gmail', packageName: 'com.google.android.gm' },
  'play store': { appName: 'Play Store', packageName: 'com.android.vending' },
  files: { appName: 'Files', packageName: 'com.google.android.apps.nbu.files' },
  calculator: { appName: 'Calculator', packageName: 'com.google.android.calculator' },
  clock: { appName: 'Clock', packageName: 'com.google.android.deskclock' },
};

function parseOrdinalIndex(text: string): number | null {
  const lower = text.toLowerCase();
  const wordMap: Record<string, number> = {
    first: 1,
    '1st': 1,
    second: 2,
    '2nd': 2,
    third: 3,
    '3rd': 3,
    fourth: 4,
    '4th': 4,
    fifth: 5,
    '5th': 5,
    sixth: 6,
    '6th': 6,
  };
  const m = lower.match(/\b(first|second|third|fourth|fifth|sixth|1st|2nd|3rd|4th|5th|6th)\s+(?:video|result|song|item)\b/);
  if (m && wordMap[m[1]]) return wordMap[m[1]];
  const numM = lower.match(/\b(?:play|open|click)\s+(?:the\s+)?#?(\d+)\s*(?:st|nd|rd|th)?\s*(?:video|result|song|item)?\b/);
  if (numM) {
    const n = Number(numM[1]);
    if (Number.isFinite(n) && n >= 1 && n <= 20) return n;
  }
  return null;
}

function parseSeekSeconds(text: string): number | null {
  const lower = text.toLowerCase();
  const m = lower.match(/\b(skip|forward|fast forward|seek|rewind|go back)\s+(\d+(?:\.\d+)?)\s*(minute|minutes|min|mins|second|seconds|sec|secs)\b/);
  if (!m) return null;
  const dir = m[1] === 'rewind' || m[1] === 'go back' ? -1 : 1;
  const val = Number(m[2]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const mult = m[3].startsWith('min') ? 60 : 1;
  return Math.round(val * mult) * dir;
}

/**
 * On-device deterministic parser for common multi-step voice commands when offline
 * (e.g., "open YouTube, search Rathinamo song, play the third video, and skip 1 minute"
 * or "find the movie I recently downloaded and delete it").
 */
export function parseOfflineActionPlan(rawInput: string): ActionPlan | null {
  const input = rawInput.trim();
  const lower = input.toLowerCase();
  if (!input) return null;

  // 1. Offline recent downloaded movie/video/file deletion
  const deletePlan = parseLocalDownloadDeletePlan(input);
  if (deletePlan) return deletePlan;

  // 1a. WhatsApp Voice Note ("send a voice message to Mom saying ...", "tell Ravi on WhatsApp ...")
  const parsedVoiceNote = parseWhatsAppVoiceNoteCommand(input, getStoredHonorific());
  if (parsedVoiceNote) {
    return buildWhatsAppVoiceNotePlan(parsedVoiceNote, getStoredHonorific());
  }

  // 1a0. Zero-Cloud Direct WhatsApp Chain ("open whatsapp search jasikh open the chat type hello and sent")
  const parsedDirectWa = parseDirectWhatsAppChainCommand(input);
  if (parsedDirectWa) {
    const label = formatHonorificLabel(getStoredHonorific());
    saveSessionEntities({ lastContactName: parsedDirectWa.contactName });
    return {
      isActionPlan: true,
      spokenSummary: `On it, ${label}. Opening WhatsApp to send "${parsedDirectWa.messageText}" to ${parsedDirectWa.contactName}.`,
      steps: [
        {
          type: 'SEND_WHATSAPP_DIRECT',
          action: 'SEND_WHATSAPP_DIRECT',
          contactName: parsedDirectWa.contactName,
          inputText: parsedDirectWa.messageText,
        },
      ],
    };
  }

  // 1a1. Autonomous Food & Shopping Order ("order biryani", "buy wireless earbuds on Amazon")
  const parsedOrder = parseOrderCommand(input);
  if (parsedOrder) {
    return buildOrderActionPlan(parsedOrder, getStoredHonorific());
  }

  // 1a2. Universal Call & Speak Relay ("call Jasikh and tell him I'm busy", "call Mom inform her...")
  const parsedCall = parseCallAndRelayCommand(input, getStoredHonorific());
  if (parsedCall?.isRelay && parsedCall.spokenMessage) {
    return buildCallRelayActionPlan(parsedCall, getStoredHonorific());
  }

  // 1a3. Smart Time & Location Reminders ("Remind me at 8 PM to call Mom", "Remind me when I reach Ongur...")
  const parsedReminder = parseSmartReminderCommand(input);
  if (parsedReminder) {
    const label = formatHonorificLabel(getStoredHonorific());
    if (parsedReminder.kind === 'time') {
      return {
        isActionPlan: true,
        spokenSummary: `Reminder locked for ${parsedReminder.displayTime}, ${label}.`,
        steps: [
          {
            type: 'SET_SMART_REMINDER',
            action: 'SET_SMART_REMINDER',
            reminderKind: 'time',
            reminderTask: parsedReminder.task,
            triggerAtMs: parsedReminder.triggerAtMs,
          },
        ],
      };
    }
    return {
      isActionPlan: true,
      spokenSummary: `Reminder locked ${parsedReminder.locationMode === 'leave' ? `when you leave ${parsedReminder.placeQuery}` : `when you reach ${parsedReminder.placeQuery}`}, ${label}.`,
      steps: [
        {
          type: 'SET_SMART_REMINDER',
          action: 'SET_SMART_REMINDER',
          reminderKind: 'location',
          reminderTask: parsedReminder.task,
          placeQuery: parsedReminder.placeQuery,
          locationMode: parsedReminder.locationMode,
        },
      ],
    };
  }

  // 1a4. Travel & Ride Booking Agent (Bus / Train / Cab / Bike)
  const parsedTravel = parseTravelCommand(input);
  if (parsedTravel) {
    return buildTravelBookingPlan(parsedTravel, getStoredHonorific());
  }

  // 1b. Offline camera -> direct gallery capture (+ optional WhatsApp share)
  const cameraPlan = parseLocalCameraCapturePlan(input, getStoredHonorific());
  if (cameraPlan) return cameraPlan;

  // 2. Multi-step app open + search (+ optional N-th result + optional seek)
  const appSearchPlan = parseLocalAppSearchPlan(input);
  if (appSearchPlan) return appSearchPlan;

  // 3. Simple scroll
  if (lower === 'scroll down' || lower === 'scroll up') {
    const dir = lower.endsWith('up') ? 'up' : 'down';
    return {
      isActionPlan: true,
      spokenSummary: `Scrolling ${dir}.`,
      steps: [{ type: 'scroll', direction: dir }],
    };
  }

  return null;
}

/**
 * Lightweight hint check so typed messages only invoke the planner call when they look
 * like a device/app/media/file/call command (while all mic/voice commands always go through the planner).
 */
export function looksLikeActionCommand(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(open|launch|search|find|play|skip|forward|rewind|seek|scroll|click|tap|press|type|delete|remove|download|downloaded|movie|video|youtube|chrome|whatsapp|instagram|spotify|telegram|gmail|settings|maps|camera|selfie|photo|picture|pic|snap|capture|shutter|flip|send|voice|note|message|order|buy|purchase|swiggy|zomato|amazon|flipkart|book|bus|train|cab|taxi|uber|rapido|redbus|abhibus|ixigo|irctc|stop viewing|call|ring|dial|phone|inform|tell|gallery|back|home|screen|remind|reminder|catch me up|what did i miss)\b/.test(
      lower
    ) ||
    /\b(thedu|odura|podu|pannu|click pannu|delete pannu|play pannu|open pannu|photo edu|selfie edu|anuppu|call pannu|sollu)\b/.test(lower)
  );
}

export interface ActionExecutionOutcome {
  spokenReply: string;
  pendingConfirmation?: PendingConfirmation;
  awaitingVerbalDelete?: boolean;
}

function safeParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function buildDeleteConfirmationFromResult(res: PrepareDeleteResult): ActionExecutionOutcome {
  const missing = res.missingPermissions ?? [];

  if (res.needsPermission || missing.includes('All Files Storage Manager')) {
    const label = missing.length > 0 ? missing.join(' and ') : 'All Files Storage Manager';
    const reply =
      res.speak ||
      `Missing required permission: ${label}. Open settings to grant All Files Storage Manager permission so I can scan your Downloads folder.`;
    return {
      spokenReply: reply,
      awaitingVerbalDelete: false,
      pendingConfirmation: {
        id: `perm-${Date.now()}`,
        kind: 'open_permission_settings',
        title: 'Permission Required',
        description: `Missing: ${label}. Tap below to open Android settings.`,
        confirmLabel: 'OPEN STORAGE SETTINGS',
        payload: { target: 'all_files' },
      },
    };
  }

  if (res.ok && res.found && res.fileName) {
    const sizeLabel = res.size || 'unknown size';
    const exactMessage = `I found ${res.fileName} (${sizeLabel}). Deleting files requires All Files Storage permission and your verbal confirmation. Say 'Permission granted' to delete it.`;
    return {
      spokenReply: exactMessage,
      awaitingVerbalDelete: true,
      pendingConfirmation: {
        id: `del-pending-${Date.now()}`,
        kind: 'delete_pending_file',
        title: 'Confirm File Deletion',
        description: `Found ${res.fileName} (${sizeLabel}) in Downloads. Say "Permission granted" or tap Confirm to delete it.`,
        confirmLabel: 'PERMISSION GRANTED',
        payload: {
          fileName: res.fileName,
          size: sizeLabel,
          path: res.path ?? '',
        },
      },
    };
  }

  return {
    spokenReply: res.speak || res.message || 'No matching recent file was found in Downloads.',
    awaitingVerbalDelete: false,
  };
}

function serializeStepsForBridge(steps: ActionStep[]): Array<Record<string, unknown>> {
  return steps.map((step) => {
    if (ATOMIC_SEQUENCE_TYPES.has(step.type)) {
      const payload: Record<string, unknown> = { action: step.type };
      if (step.appName) payload.appName = step.appName;
      if (step.packageName) payload.packageName = step.packageName;
      if (step.lens) payload.lens = step.lens;
      if (step.saveToGallery !== undefined) payload.saveToGallery = step.saveToGallery;
      if (step.shareToWhatsAppContact) payload.shareToWhatsAppContact = step.shareToWhatsAppContact;
      if (step.contactName) payload.contactName = step.contactName;
      if (step.spokenMessage) payload.spokenMessage = step.spokenMessage;
      if (step.intent) payload.intent = step.intent;
      if (step.targetText) payload.targetText = step.targetText;
      if (step.inputText !== undefined) payload.inputText = step.inputText;
      if (step.direction) payload.direction = step.direction;
      if (step.goal) payload.goal = step.goal;
      if (step.contact) payload.contact = step.contact;
      return payload;
    }
    return { ...step, action: step.action ?? step.type };
  });
}

/**
 * Closed-loop iterative Screen Co-Pilot (up to 10 steps):
 * Inspects live Accessibility nodes via `AndroidBridge.getScreenNodesJson()`, asks Gemini
 * for the next atomic action, executes it via `AndroidBridge.performDynamicAction()`,
 * waits 2.0 seconds, re-captures live UI nodes, and ONLY announces "Task completed, [Sir/Ma'am]"
 * once the target destination state is visually confirmed on screen.
 */
export async function runDynamicScreenLoop(
  goal: string,
  settings: StoredSettings,
  onProgress?: (msg: string) => void
): Promise<string> {
  const bridge = window.AndroidBridge;
  if (!bridge?.getScreenNodesJson || !bridge?.performDynamicAction) {
    return 'Dynamic screen inspection requires the updated Android APK with Accessibility enabled.';
  }

  const label = formatHonorificLabel(settings.honorific);
  const history: string[] = [];

  for (let i = 0; i < MAX_AGENT_STEPS; i++) {
    const nodesJson = bridge.getScreenNodesJson();
    if (!nodesJson || nodesJson.includes('"ok":false')) {
      return 'Unable to read active screen elements. Confirm Accessibility Service is enabled.';
    }

    const userPrompt = JSON.stringify({
      goal,
      step: i + 1,
      maxSteps: MAX_AGENT_STEPS,
      sessionEntities: loadSessionEntities(),
      history,
      screenNodes: safeParse<unknown>(nodesJson, {}),
    });

    let rawDecision: string;
    try {
      rawDecision = await callJsonPlanner({
        settings,
        systemPrompt: DYNAMIC_DECIDE_SYSTEM_PROMPT,
        userPrompt,
        responseSchema: DYNAMIC_DECIDE_SCHEMA,
      });
    } catch (err) {
      if (isAllGeminiModelsBusyError(err)) {
        return history.length > 0
          ? `Executed ${history.length} screen step(s) cleanly, ${label}.`
          : `Stopped screen inspection because cloud AI models are temporarily busy, ${label}.`;
      }
      return err instanceof Error ? err.message : 'Screen co-pilot decision failed.';
    }

    const decision = safeParse<{
      done?: boolean;
      goalConfirmed?: boolean;
      summary?: string;
      discoveredShopName?: string;
      discoveredDistance?: string;
      nextAction?: {
        intent?: string;
        targetText?: string;
        inputText?: string;
        direction?: string;
      };
    }>(stripCodeFences(rawDecision), {
      done: false,
      goalConfirmed: false,
      summary: 'Could not parse next UI step.',
    });

    if (decision.discoveredShopName?.trim() || decision.discoveredDistance?.trim()) {
      saveSessionEntities({
        ...(decision.discoveredShopName?.trim()
          ? { lastRestaurantName: decision.discoveredShopName.trim() }
          : {}),
        ...(decision.discoveredDistance?.trim()
          ? { lastDistance: decision.discoveredDistance.trim() }
          : {}),
      });
    }

    if (decision.done && decision.goalConfirmed) {
      const detail = decision.summary?.trim();
      return detail ? `Task completed, ${label}. ${detail}` : `Task completed, ${label}.`;
    }

    if (!decision.nextAction?.intent) {
      if (decision.done) {
        return decision.summary?.trim() || `Stopped before confirming final screen state for: ${goal}.`;
      }
      // If model omitted nextAction on an unconfirmed screen, scroll down once to gather more nodes
      const fallbackExec = safeParse<{ ok?: boolean; message?: string }>(
        bridge.performDynamicAction(JSON.stringify({ intent: 'SCROLL', direction: 'down' })),
        { ok: false, message: 'Scroll failed.' }
      );
      history.push(`Step ${i + 1}: SCROLL down -> ${fallbackExec.ok ? 'OK' : fallbackExec.message}`);
      onProgress?.(`Step ${i + 1}/${MAX_AGENT_STEPS}: Scanning further down screen...`);
      await new Promise((resolve) => window.setTimeout(resolve, 2000));
      continue;
    }

    const actionJson = JSON.stringify(decision.nextAction);
    const execRes = safeParse<{ ok?: boolean; message?: string }>(
      bridge.performDynamicAction(actionJson),
      { ok: false, message: 'Dynamic action failed.' }
    );
    const desc = `${decision.nextAction.intent}${decision.nextAction.targetText ? ` "${decision.nextAction.targetText}"` : ''} -> ${execRes.ok ? 'OK' : execRes.message}`;
    history.push(desc);
    onProgress?.(execRes.message || `Step ${i + 1}/${MAX_AGENT_STEPS}: ${decision.nextAction.intent}`);

    // Wait 2.0 seconds after every action before re-capturing live UI nodes
    await new Promise((resolve) => window.setTimeout(resolve, 2000));
  }

  return `Reached ${MAX_AGENT_STEPS} steps without confirming the final destination on screen for: ${goal}.`;
}

/**
 * Executes a planned ActionPlan through window.AndroidBridge.executeAutonomousTask (with
 * fallback to executeSequence / executeActionPlan on older APKs).
 */
export function executeActionPlanWithBridge(plan: ActionPlan): ActionExecutionOutcome {
  const bridge = window.AndroidBridge;

  if (!bridge) {
    const previewSteps = plan.steps
      .map(
        (s, idx) =>
          `${idx + 1}. ${s.type}${s.contactName ? ` (${s.contactName})` : ''}${s.shareToWhatsAppContact ? ` -> WhatsApp:${s.shareToWhatsAppContact}` : ''}${s.lens ? ` [${s.lens}]` : ''}${s.contact ? ` (${s.contact})` : ''}${s.appName ? ` (${s.appName})` : ''}${s.goal ? ` ("${s.goal}")` : ''}${s.query ? ` ("${s.query}")` : ''}${s.index ? ` (#${s.index})` : ''}${s.seconds ? ` (${s.seconds}s)` : ''}`
      )
      .join(' · ');
    return {
      spokenReply: `${plan.spokenSummary} Install the Android APK with Accessibility enabled to run these steps automatically: ${previewSteps}`,
    };
  }

  // Handle single-step prepare_delete_recent_file directly for exact verbal confirmation gate
  if (plan.steps.length === 1 && plan.steps[0].type === 'prepare_delete_recent_file') {
    const category = plan.steps[0].category ?? 'any';
    if (bridge.prepareDeleteRecentFile) {
      const rawPrepare = bridge.prepareDeleteRecentFile(category);
      if (rawPrepare && rawPrepare.trim().startsWith('LOCKED:')) {
        return { spokenReply: rawPrepare.trim(), awaitingVerbalDelete: false };
      }
      const res = safeParse<PrepareDeleteResult>(rawPrepare, {
        ok: false,
        message: 'Could not scan Downloads folder.',
      });
      return buildDeleteConfirmationFromResult(res);
    }
  }

  // Handle single-step SEND_WHATSAPP_VOICE_NOTE directly via AndroidBridge.sendWhatsAppVoiceNote()
  if (plan.steps.length === 1 && plan.steps[0].type === 'SEND_WHATSAPP_VOICE_NOTE') {
    const step = plan.steps[0];
    if (bridge.sendWhatsAppVoiceNote && step.contactName && step.spokenMessage) {
      const rawNote = bridge.sendWhatsAppVoiceNote(step.contactName, step.spokenMessage);
      if (rawNote && rawNote.trim().startsWith('LOCKED:')) {
        return { spokenReply: rawNote.trim() };
      }
      const parsedNote = safeParse<{ ok?: boolean; message?: string }>(rawNote, { ok: true });
      if (parsedNote.ok === false) {
        return {
          spokenReply: parsedNote.message || `Could not synthesize voice message for ${step.contactName}.`,
        };
      }
      return {
        spokenReply:
          plan.spokenSummary ||
          `Synthesizing voice message for ${step.contactName}, ${formatHonorificLabel(getStoredHonorific())}.`,
      };
    }
  }

  // Handle single-step SEND_WHATSAPP_DIRECT directly via AndroidBridge.sendWhatsAppDirect()
  if (plan.steps.length === 1 && plan.steps[0].type === 'SEND_WHATSAPP_DIRECT') {
    const step = plan.steps[0];
    const msgText = (step.inputText ?? step.spokenMessage ?? step.text ?? '').trim();
    if (step.contactName && msgText) {
      const rawDirect = bridge.sendWhatsAppDirect
        ? bridge.sendWhatsAppDirect(step.contactName, msgText)
        : bridge.sendWhatsAppText?.(step.contactName, msgText);
      if (rawDirect && rawDirect.trim().startsWith('LOCKED:')) {
        return { spokenReply: rawDirect.trim() };
      }
      const parsedDirect = safeParse<{ ok?: boolean; message?: string }>(rawDirect, { ok: true });
      if (parsedDirect.ok === false) {
        return {
          spokenReply: parsedDirect.message || `Could not open WhatsApp for ${step.contactName}.`,
        };
      }
      return {
        spokenReply:
          plan.spokenSummary ||
          `On it, ${formatHonorificLabel(getStoredHonorific())}. Opening WhatsApp to send "${msgText}" to ${step.contactName}.`,
      };
    }
  }

  // Handle single-step EXECUTE_ROUTINE directly via native routine macro runner
  if (plan.steps.length === 1 && plan.steps[0].type === 'EXECUTE_ROUTINE') {
    const step = plan.steps[0];
    const mode = step.mode ?? 'normal';
    const res = executeRoutineMacro(mode, { honorific: getStoredHonorific() });
    return {
      spokenReply: res.reply,
    };
  }

  // Handle single-step SET_SMART_REMINDER directly via ReminderReceiver / LocationReminderService + localStorage
  if (plan.steps.length === 1 && plan.steps[0].type === 'SET_SMART_REMINDER') {
    const step = plan.steps[0];
    const task = (step.reminderTask ?? step.text ?? '').trim();
    if (task) {
      if (step.reminderKind === 'location') {
        const res = executeSmartReminder(
          {
            kind: 'location',
            task,
            placeQuery: step.placeQuery ?? 'current location',
            locationMode: step.locationMode === 'leave' ? 'leave' : 'arrive',
          },
          getStoredHonorific()
        );
        return { spokenReply: res.reply };
      }
      if (typeof step.triggerAtMs === 'number' && step.triggerAtMs > Date.now()) {
        const displayTime = new Date(step.triggerAtMs).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        });
        const res = executeSmartReminder(
          {
            kind: 'time',
            task,
            triggerAtMs: step.triggerAtMs,
            displayTime,
          },
          getStoredHonorific()
        );
        return { spokenReply: res.reply };
      }
    }
  }

  // Handle single-step ORDER_FOOD_OR_PRODUCT directly via AndroidBridge.startAutonomousOrder()
  if (plan.steps.length === 1 && plan.steps[0].type === 'ORDER_FOOD_OR_PRODUCT') {
    const step = plan.steps[0];
    if (bridge.startAutonomousOrder && step.itemQuery) {
      const targetPlatform = step.platform ?? 'swiggy';
      const rawOrder = bridge.startAutonomousOrder(targetPlatform, step.itemQuery);
      if (rawOrder && rawOrder.trim().startsWith('LOCKED:')) {
        return { spokenReply: rawOrder.trim() };
      }
      const parsedOrder = safeParse<{ ok?: boolean; message?: string }>(rawOrder, { ok: true });
      if (parsedOrder.ok === false) {
        return {
          spokenReply:
            parsedOrder.message || `Could not launch ${targetPlatform} to scan for ${step.itemQuery}.`,
        };
      }
      return {
        spokenReply:
          plan.spokenSummary ||
          `Launching ${targetPlatform} to scan nearby options for ${step.itemQuery}, ${formatHonorificLabel(getStoredHonorific())}.`,
      };
    }
  }

  // Handle single-step BOOK_TRAVEL_OR_RIDE directly via AndroidBridge.startTravelBooking()
  if (plan.steps.length === 1 && plan.steps[0].type === 'BOOK_TRAVEL_OR_RIDE') {
    const step = plan.steps[0];
    if (bridge.startTravelBooking && step.destination) {
      const mode = step.travelMode ?? 'bus';
      const rawTravel = bridge.startTravelBooking(
        mode,
        step.origin ?? '',
        step.destination,
        step.travelDate ?? 'Today',
        step.preferredPackage ?? '',
        step.passengerJson ?? '{}'
      );
      if (rawTravel && rawTravel.trim().startsWith('LOCKED:')) {
        return { spokenReply: rawTravel.trim() };
      }
      const parsedTravel = safeParse<{ ok?: boolean; message?: string }>(rawTravel, { ok: true });
      if (parsedTravel.ok === false) {
        return {
          spokenReply:
            parsedTravel.message || `Could not open the ${mode} booking app for ${step.destination}.`,
        };
      }
      return {
        spokenReply:
          plan.spokenSummary ||
          `Launching ${mode} booking for ${step.destination}, ${formatHonorificLabel(getStoredHonorific())}.`,
      };
    }
  }

  const executor = bridge.executeAutonomousTask ?? bridge.executeSequence ?? bridge.executeActionPlan;
  if (!executor) {
    return {
      spokenReply:
        'Update your Android APK wrapper to enable executeAutonomousTask for universal autonomous actions.',
    };
  }

  const serializedJson = JSON.stringify(serializeStepsForBridge(plan.steps));
  const raw = executor.call(bridge, serializedJson);
  if (raw && raw.trim().startsWith('LOCKED:')) {
    return { spokenReply: raw.trim(), awaitingVerbalDelete: false };
  }
  const res = safeParse<
    PrepareDeleteResult & {
      started?: boolean;
      stepCount?: number;
    }
  >(raw, { ok: false, message: 'Action execution failed.' });

  // If native fast-path executed prepare_delete_recent_file and returned file info / missing storage perm
  if (plan.steps.length === 1 && plan.steps[0].type === 'prepare_delete_recent_file') {
    return buildDeleteConfirmationFromResult(res);
  }

  if (!res.ok) {
    if (res.missingPermissions?.includes('Accessibility Service')) {
      return {
        spokenReply:
          res.speak ||
          res.message ||
          'Accessibility Service is not enabled. Enable Sachu AI in Accessibility settings first.',
        pendingConfirmation: {
          id: `perm-a11y-${Date.now()}`,
          kind: 'open_permission_settings',
          title: 'Accessibility Service Required',
          description: 'Enable Sachu AI in Android Accessibility settings to execute autonomous multi-step commands.',
          confirmLabel: 'OPEN ACCESSIBILITY',
          payload: { target: 'accessibility' },
        },
      };
    }
    return {
      spokenReply: res.speak || res.message || 'Could not start the autonomous task plan.',
    };
  }

  return {
    spokenReply: plan.spokenSummary || `Executing ${plan.steps.length} steps sequentially.`,
  };
}
