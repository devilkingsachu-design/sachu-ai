import { callJsonPlanner } from './aiClient';
import type {
  ActionPlan,
  ActionStep,
  ActionStepType,
  PendingConfirmation,
  PrepareDeleteResult,
  StoredSettings,
} from '../types/assistant';

const ALLOWED_STEP_TYPES = new Set<ActionStepType>([
  'open_app',
  'tap_search_and_type',
  'click_nth_result',
  'seek_video_seconds',
  'click_text',
  'type_text',
  'scroll',
  'wait_ms',
  'prepare_delete_recent_file',
]);

const ACTION_PLAN_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    isActionPlan: {
      type: 'BOOLEAN',
      description:
        'True if the user wants Sachu AI to operate the phone (open apps, search, play/skip videos, tap/type/scroll, or find/delete a downloaded file). False for normal conversation, study help, or general questions.',
    },
    spokenSummary: {
      type: 'STRING',
      description:
        'One short, natural sentence to speak aloud summarizing what will execute (no markdown or emojis). Empty string if isActionPlan is false.',
    },
    steps: {
      type: 'ARRAY',
      description: 'Ordered primitive steps to execute sequentially on Android.',
      items: {
        type: 'OBJECT',
        properties: {
          type: {
            type: 'STRING',
            enum: [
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
          appName: { type: 'STRING' },
          packageName: { type: 'STRING' },
          query: { type: 'STRING' },
          submit: { type: 'BOOLEAN' },
          index: { type: 'INTEGER' },
          seconds: { type: 'INTEGER' },
          text: { type: 'STRING' },
          direction: { type: 'STRING', enum: ['down', 'up'] },
          ms: { type: 'INTEGER' },
          category: { type: 'STRING', enum: ['video', 'any'] },
          folder: { type: 'STRING' },
        },
        required: ['type'],
      },
    },
  },
  required: ['isActionPlan', 'spokenSummary', 'steps'],
};

const PLANNER_SYSTEM_PROMPT = `You are the Autonomous Multi-Step Voice Action Planner for SACHU AI on Android.
You understand English, Tamil, and Tanglish (Romanized Tamil mixed with English).

Decide if the user's request asks to control the Android phone or execute one or more UI/file actions.
If it is a normal question, tutoring query, explanation, greeting, or conversation, return:
{ "isActionPlan": false, "spokenSummary": "", "steps": [] }

If it IS a device/app/file action request (including arbitrarily long multi-step commands), break it into an ordered "steps" array using ONLY these primitive actions:
1. open_app — { type: "open_app", appName: "YouTube", packageName: "com.google.android.youtube" }
   Known packages: YouTube=com.google.android.youtube, Chrome=com.android.chrome, WhatsApp=com.whatsapp, Settings=com.android.settings, Maps=com.google.android.apps.maps, Spotify=com.spotify.music, Instagram=com.instagram.android, Telegram=org.telegram.messenger, Gmail=com.google.android.gm, Play Store=com.android.vending.
2. tap_search_and_type — { type: "tap_search_and_type", query: "...", submit: true }
3. click_nth_result — { type: "click_nth_result", index: 3 } (1-based index! "first"=1, "second"=2, "third"=3, etc.)
4. seek_video_seconds — { type: "seek_video_seconds", seconds: 60 } (1 minute=60, 2 minutes=120, 30 seconds=30, rewind 10s=-10)
5. click_text — { type: "click_text", text: "exact visible button or label" }
6. type_text — { type: "type_text", text: "text to type into focused input" }
7. scroll — { type: "scroll", direction: "down" | "up" }
8. wait_ms — { type: "wait_ms", ms: 1500 }
9. prepare_delete_recent_file — { type: "prepare_delete_recent_file", category: "video" | "any", folder: "Download" }
   ALWAYS use prepare_delete_recent_file (never a blind click) whenever the user asks to find/delete a recently downloaded movie, video, or file!

Examples:
User: "open YouTube, search rathinamo song, play the third video, and skip 1 minute"
-> {
  "isActionPlan": true,
  "spokenSummary": "Opening YouTube, searching rathinamo song, playing the third video, and skipping 1 minute.",
  "steps": [
    { "type": "open_app", "appName": "YouTube", "packageName": "com.google.android.youtube" },
    { "type": "tap_search_and_type", "query": "rathinamo song", "submit": true },
    { "type": "click_nth_result", "index": 3 },
    { "type": "seek_video_seconds", "seconds": 60 }
  ]
}

User: "find the movie I recently downloaded and delete it"
-> {
  "isActionPlan": true,
  "spokenSummary": "Checking your Downloads folder for the most recent video before asking for confirmation.",
  "steps": [
    { "type": "prepare_delete_recent_file", "category": "video", "folder": "Download" }
  ]
}

User: "What is Newton's second law?"
-> { "isActionPlan": false, "spokenSummary": "", "steps": [] }

Always return valid JSON matching the exact schema.`;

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
  const rawType = String(raw.type ?? raw.action ?? '').trim().toLowerCase() as ActionStepType;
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

  const rawJson = await callJsonPlanner({
    settings,
    systemPrompt: PLANNER_SYSTEM_PROMPT,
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
  if (
    /\b(delete|remove)\b/.test(lower) &&
    /\b(download|downloaded|recent|recently|latest|last)\b/.test(lower)
  ) {
    const isVideo = /\b(movie|video|mp4|mkv|film|clip)\b/.test(lower);
    return {
      isActionPlan: true,
      spokenSummary: `Checking your Downloads folder for the most recent ${isVideo ? 'video' : 'file'}.`,
      steps: [
        {
          type: 'prepare_delete_recent_file',
          category: isVideo ? 'video' : 'any',
          folder: 'Download',
        },
      ],
    };
  }

  // 2. Multi-step app open + search (+ optional N-th result + optional seek)
  const openSearchMatch = input.match(
    /(?:open|launch)\s+([a-zA-Z0-9\s]+?)\s*(?:,|and|then)\s*(?:search(?:\s+for)?|find)\s+(.+?)(?:\s*(?:,|and|then)\s*(?:play|open|click|skip|forward|rewind|seek).*|$)/i
  );
  if (openSearchMatch) {
    const rawApp = openSearchMatch[1].trim();
    const rawQuery = openSearchMatch[2].replace(/^(?:for|about)\s+/i, '').replace(/[,.\s]+$/, '').trim();
    if (rawApp && rawQuery) {
      const known = OFFLINE_APP_PACKAGES[rawApp.toLowerCase()];
      const steps: ActionStep[] = [
        {
          type: 'open_app',
          appName: known?.appName ?? rawApp,
          ...(known?.packageName ? { packageName: known.packageName } : {}),
        },
        {
          type: 'tap_search_and_type',
          query: rawQuery,
          submit: true,
        },
      ];
      const nth = parseOrdinalIndex(input);
      if (nth !== null) {
        steps.push({ type: 'click_nth_result', index: nth });
      }
      const seekSec = parseSeekSeconds(input);
      if (seekSec !== null) {
        steps.push({ type: 'seek_video_seconds', seconds: seekSec });
      }
      return {
        isActionPlan: true,
        spokenSummary: `Opening ${known?.appName ?? rawApp} and searching for ${rawQuery}.`,
        steps,
      };
    }
  }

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
 * like a device/app/media/file command (while all mic/voice commands always go through the planner).
 */
export function looksLikeActionCommand(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(open|launch|search|find|play|skip|forward|rewind|seek|scroll|click|tap|press|type|delete|remove|download|downloaded|movie|video|youtube|chrome|whatsapp|instagram|spotify|telegram|gmail|settings|maps)\b/.test(
      lower
    ) ||
    /\b(thedu|odura|podu|pannu|click pannu|delete pannu|play pannu|open pannu)\b/.test(lower)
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

/**
 * Executes a planned ActionPlan through window.AndroidBridge.executeActionPlan (or
 * prepareDeleteRecentFile for single-step file deletion confirmation gates).
 */
export function executeActionPlanWithBridge(plan: ActionPlan): ActionExecutionOutcome {
  const bridge = window.AndroidBridge;

  if (!bridge) {
    const previewSteps = plan.steps
      .map((s, idx) => `${idx + 1}. ${s.type}${s.appName ? ` (${s.appName})` : ''}${s.query ? ` ("${s.query}")` : ''}${s.index ? ` (#${s.index})` : ''}${s.seconds ? ` (${s.seconds}s)` : ''}`)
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

  if (!bridge.executeActionPlan) {
    return {
      spokenReply:
        'Update your Android APK wrapper to enable executeActionPlan for multi-step autonomous voice actions.',
    };
  }

  const raw = bridge.executeActionPlan(JSON.stringify(plan.steps));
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
          res.message ||
          'Accessibility Service is not enabled. Enable Sachu AI in Accessibility settings first.',
        pendingConfirmation: {
          id: `perm-a11y-${Date.now()}`,
          kind: 'open_permission_settings',
          title: 'Accessibility Service Required',
          description: 'Enable Sachu AI in Android Accessibility settings to execute multi-step commands.',
          confirmLabel: 'OPEN ACCESSIBILITY',
          payload: { target: 'accessibility' },
        },
      };
    }
    return {
      spokenReply: res.message || 'Could not start the autonomous action plan.',
    };
  }

  return {
    spokenReply: plan.spokenSummary || `Executing ${plan.steps.length} steps sequentially.`,
  };
}
