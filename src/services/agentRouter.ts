import { getStoredHonorific, getStoredVoiceLanguage } from '../config/branding';
import {
  buildCallRelayActionPlan,
  buildWhatsAppVoiceNotePlan,
  parseCallAndRelayCommand,
  parseWhatsAppVoiceNoteCommand,
} from './callParser';
import {
  buildOrderActionPlan,
  isStopViewingCommand,
  parseOrderCommand,
} from './orderParser';
import {
  buildTravelBookingPlan,
  parseTravelCommand,
} from './travelParser';
import {
  formatSessionEntitiesContext,
  loadSessionEntities,
  parseMapFollowUpCommand,
  resolvePlaceFromMemory,
  saveSessionEntities,
} from './sessionMemory';
import {
  addMemoryFact,
  buildMemoryForgetReply,
  buildMemoryLoggedReply,
  buildMemoryRecallReply,
  forgetMemoryTopic,
  parseMemoryVaultCommand,
  queryMemoryVault,
} from './memoryVault';
import {
  executeRoutineMacro,
  parseAlarmTimeFromText,
  parseRoutineCommand,
} from './routines';
import {
  buildOfflineCatchUpBriefing,
  executeSmartReminder,
  parseSmartReminderCommand,
  type CatchUpMessageGroup,
  type CatchUpSummaryPayload,
} from './reminders';
import { formatHonorificLabel } from '../config/branding';
import { loadStoredSettings, triageTodayEmails } from './aiClient';
import type {
  ActionPlan,
  BriefingData,
  CalendarEventItem,
  ContactCandidateItem,
  DeviceStatus,
  InstalledAppItem,
  NotificationItem,
  PendingConfirmation,
  RoutineMode,
  SmsMessage,
  PendingMessageApproval,
  SelectedUnreadTarget,
  TodayAllMessagesPayload,
  TodayAppUsagePayload,
  TodayEmailsPayload,
  UnreadAppGroup,
  UnwantedFileItem,
} from '../types/assistant';

export interface AgentRouteResult {
  handled: boolean;
  reply?: string;
  honorificChanged?: 'sir' | "ma'am";
  relayPlan?: ActionPlan;
  pendingConfirmation?: PendingConfirmation;
  /** Mandatory user approval card required before sending ANY text, reply, voice note, or SMS. */
  pendingMessageApproval?: PendingMessageApproval;
  /** True when the user asked Sachu AI to repeat its own previous response out loud. */
  repeatLastResponse?: boolean;
  /** True when waiting for verbal "Permission granted" / "Confirm delete" confirmation. */
  awaitingVerbalDelete?: boolean;
  /** True when a pending verbal deletion was resolved (confirmed or cancelled). */
  clearedVerbalDelete?: boolean;
  /** Routine mode activated by EXECUTE_ROUTINE (updates hologram visual state). */
  routineMode?: RoutineMode;
  /** True when Sleep Mode should trigger the 1.0s hologram wind-down after speaking. */
  triggerSleepWindDown?: boolean;
  /** True when waiting for the user to confirm or skip a morning alarm time during Sleep Mode. */
  awaitingSleepAlarmConfirm?: boolean;
  /** True when a pending sleep alarm prompt was resolved. */
  clearedSleepAlarmConfirm?: boolean;
  /** Question/goal to pass to Instant Screen Vision (ANALYZE_CURRENT_SCREEN). */
  analyzeScreenGoal?: string;
  /** Autonomous context-aware notification reply request to draft via AI and stage for approval. */
  autoReplyRequest?: {
    target: string;
    senderName: string;
    appLabel: string;
    messageText: string;
    notificationKey?: string;
    strictUnreadLock?: boolean;
  };
  /** Grouped missed call & notification catch-up payload for Gemini 15s priority summary. */
  catchUpRequest?: CatchUpSummaryPayload;
  /** Interactive app-grouped unread message cards rendered inside the assistant reply bubble. */
  unreadAppGroups?: UnreadAppGroup[];
  /** Structured Daily Briefing payload (today's messages, priority mails, today's app usage). */
  briefing?: BriefingData;
  /** Optional extra context to feed into the LLM if the user asked an open-ended question referencing device data. */
  deviceContext?: string;
}

export interface RouteCommandOptions {
  hasPendingVoiceDelete?: boolean;
  hasPendingSleepAlarm?: boolean;
  selectedUnreadTarget?: SelectedUnreadTarget | null;
}

export const OFFLINE_FALLBACK_MESSAGE =
  'You are currently offline. I can still tell the time, check storage, read your messages, open apps, or manage files.';

export function isDeviceOnline(): boolean {
  const navOnline = typeof navigator !== 'undefined' ? navigator.onLine === true : true;
  if (navOnline) return true;

  if (typeof window !== 'undefined' && typeof window.AndroidBridge?.isNetworkAvailable === 'function') {
    try {
      return window.AndroidBridge.isNetworkAvailable() === true;
    } catch {
      return false;
    }
  }
  return false;
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function parseActionStatus(raw: string | undefined, fallbackError: string): { ok: boolean; message: string } {
  if (raw && raw.trim().startsWith('LOCKED:')) {
    return { ok: false, message: raw.trim() };
  }
  const parsed = safeParseJson<{ ok?: boolean; message?: string; error?: string }>(raw, {});
  if (typeof parsed.ok === 'boolean') {
    return { ok: parsed.ok, message: parsed.message || parsed.error || (parsed.ok ? 'Done.' : fallbackError) };
  }
  return { ok: false, message: fallbackError };
}

interface UniversalReplyBridgeResult {
  ok?: boolean;
  senderName?: string;
  appLabel?: string;
  messageText?: string;
  mode?: string;
  message?: string;
  error?: string;
}

interface LastIncomingNotification {
  key?: string;
  packageName?: string;
  appLabel?: string;
  app?: string;
  senderName?: string;
  title?: string;
  messageText?: string;
  text?: string;
}

function cleanDictatedReplyText(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:that|saying|with)\s+/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
}

function stripPronounRecipientSuffix(raw: string): string {
  return raw
    .trim()
    .replace(/\s+to\s+(?:him|her|them)\s*$/i, '')
    .trim();
}

/**
 * Generates an immediate natural contextual reply when Gemini/OpenRouter is offline,
 * busy/timed-out, or during local-first "reply yourself" execution.
 */
export function generateOfflineContextualReply(
  messageText: string,
  _senderName?: string,
  appLabel?: string,
  routineMode?: RoutineMode
): string {
  if (routineMode === 'gaming' || routineMode === 'focus' || routineMode === 'sleep') {
    return 'In the middle of something right now, will ping you soon.';
  }

  const msg = (messageText || '').trim().toLowerCase();
  const app = (appLabel || '').trim().toLowerCase();

  if (
    /\b(photo|photos|image|images|pic|pics|picture|pictures|selfie|camera|sticker|gif|attachment|sent media|📷|🖼️)\b/i.test(
      msg
    ) ||
    /^\d+\s+photos?$/i.test(msg)
  ) {
    return 'Looks great, thanks for sharing!';
  }

  if (/\b(video|videos|reel|clip|🎥)\b/i.test(msg)) {
    return 'Looks great, thanks for sharing!';
  }

  if (/\b(dinner|lunch|breakfast|food|eat|eating|hungry|biryani|coffee|tea)\b/i.test(msg)) {
    return "I'll let you know shortly!";
  }

  if (
    /^(?:hi+|hello+|hey+|hlo+|yo+|sup+|good\s*(?:morning|afternoon|evening)|gm)\b[!.?]*$/i.test(
      msg
    ) ||
    /\b(?:hi|hello|hey)\s+there\b/i.test(msg)
  ) {
    return "Hey! What's up?";
  }

  if (/\b(how\s+are\s+you|how\s+r\s+u|hru|what'?s\s+up|wassup|how'?s\s+it\s+going)\b/i.test(msg)) {
    return "I'm doing great! How about you?";
  }

  if (/\b(call|free|talk|available|busy)\b/i.test(msg)) {
    return "Hey, I'm a bit tied up right now. I'll call you back soon.";
  }

  if (/\b(where|location|reach|coming|on\s+your\s+way)\b/i.test(msg)) {
    return "On my way, will reach shortly!";
  }

  if (/\b(thanks|thank\s*you|thx|ty)\b/i.test(msg)) {
    return "You're welcome!";
  }

  if (app.includes('gmail') || app.includes('mail') || app.includes('outlook')) {
    return 'Thank you for your email. I have received it and will respond shortly.';
  }

  return "Got your message! I'll get back to you shortly.";
}

function cleanWhatsAppContactCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:for|to|contact|chat|named)\s+/i, '')
    .replace(/\s+(?:chat|contact)$/i, '')
    .replace(/^["'“”]+|["'“”.,!?;:]+$/g, '')
    .trim();
}

function cleanWhatsAppMessageCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:that|saying|with|msg|message)\s+/i, '')
    .replace(/\s*(?:,|then|and)\s*(?:send|sent|submit|click\s+send|tap\s+send|hit\s+send)(?:\s+(?:it|the\s+message))?[.!?]*$/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
}

function isMediaOrVoicePlaceholder(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return /^(?:it|this|that|photo|picture|pic|selfie|image|video|voice\s*note|voice\s*message|audio(?:\s*note)?|the\s+(?:photo|picture|pic|selfie|image|video|voice\s*note|voice\s*message))$/.test(
    lower
  );
}

/**
 * Detects compound multi-step commands spanning >= 2 distinct device/app domains
 * so single-intent local regex shortcuts do not swallow them before Gemini's multi-step JSON planner.
 */
export function isCompoundMultiStepCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .trim();
  if (!cleaned) return false;

  const lower = cleaned.toLowerCase();

  let domainHits = 0;
  if (
    /\b(?:selfie|take\s+(?:a\s+)?(?:photo|picture|pic|snap)|capture\s+(?:a\s+)?(?:photo|picture|pic)|(?:front|rear|back)\s+camera|open\s+camera|photo\s+edu|selfie\s+edu)\b/.test(
      lower
    )
  ) {
    domainHits += 1;
  }
  if (/\byoutube\b/.test(lower)) {
    domainHits += 1;
  }
  if (
    /\b(?:open|launch)\s+(?:chrome|spotify|instagram|telegram|gmail|settings|maps|google\s+maps|files|calculator|clock|play\s+store|calendar)\b/.test(
      lower
    )
  ) {
    domainHits += 1;
  }
  if (
    /\b(?:flashlight|torch|light\s+(?:on|off|podu|aanaichidu)|dnd|do\s+not\s+disturb|brightness|volume|wifi|wi-fi|bluetooth|dark\s+theme|dark\s+mode)\b/.test(
      lower
    )
  ) {
    domainHits += 1;
  }
  if (
    /\b(?:set\s+(?:an?\s+)?(?:alarm|timer)|wake\s+me(?:\s+up)?\s+(?:in|at|after)|countdown)\b/.test(
      lower
    )
  ) {
    domainHits += 1;
  }
  if (/\bwhatsapp\b/.test(lower)) {
    domainHits += 1;
  }
  if (/\b(?:send\s+(?:an?\s+)?sms|\bsms\s+(?:to|saying)|text\s+[a-z0-9._-]+\s+(?:saying|that|with|:))\b/.test(lower)) {
    domainHits += 1;
  }
  if (/\b(?:send\s+(?:an?\s+)?(?:email|e-mail|mail)|compose\s+(?:an?\s+)?(?:email|mail))\b/.test(lower)) {
    domainHits += 1;
  }
  if (/\b(?:call|dial|ring)\s+(?!me\b)[a-z0-9._-]+\b/.test(lower)) {
    domainHits += 1;
  }
  if (/\b(?:go\s+home|home\s+screen|go\s+back|press\s+back|recent\s+apps)\b/.test(lower)) {
    domainHits += 1;
  }

  if (domainHits >= 2) return true;

  const hasCameraOrFile = /\b(?:selfie|photo|picture|pic|snap|file|document|pdf)\b/.test(lower);
  const hasSendTo =
    /\b(?:send|share|forward)\s+(?:it|this|that|the\s+(?:selfie|photo|picture|pic|file|document))?\s*(?:to|with)\s+[a-z0-9._-]+\b/.test(
      lower
    );
  return hasCameraOrFile && hasSendTo;
}

/**
 * Deterministic 100% on-device compiler for multi-step WhatsApp UI chains and direct text sends:
 * - "Open whatsapp search jasikh open the chat type hello and sent"
 * - "open whatsapp, search Mom, type I reached safely and send"
 * - "send hello to jasikh on whatsapp"
 * - "message jasikh hello"
 * Never triggers for WhatsApp voice notes or camera photo shares.
 */
export function parseDirectWhatsAppChainCommand(
  rawInput: string
): { contactName: string; messageText: string } | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .trim();
  if (!cleaned) return null;

  // Exclude voice notes and photo/camera capture commands (handled by dedicated engines)
  if (
    /\b(voice\s+message|voice\s+note|audio\s+message|audio\s+note|selfie|take\s+a\s+photo|capture\s+a\s+photo|front\s+camera|back\s+camera)\b/i.test(
      cleaned
    )
  ) {
    return null;
  }

  // Pattern 1: Chained UI command:
  // "open whatsapp search [Contact] open (the) chat type [Message] and send/sent"
  const fullChainMatch = cleaned.match(
    /^(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+)(?:search(?:\s+for)?|find)\s+(.+?)(?:\s*(?:,|then|and)\s*|\s+)(?:(?:open|click|tap|select)(?:\s+the)?\s+(?:chat|contact|conversation|first\s+(?:chat|result))(?:\s*(?:,|then|and)\s*|\s+))?(?:type|write|enter|say|send)\s+(.+?)(?:\s*(?:,|then|and)\s*(?:send|sent|submit|click\s+send|tap\s+send)(?:\s+it)?)?[.!?]*$/i
  );
  if (fullChainMatch) {
    const contactName = cleanWhatsAppContactCandidate(fullChainMatch[1]);
    const messageText = cleanWhatsAppMessageCandidate(fullChainMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  // Pattern 2: "open whatsapp send [Message] to [Contact]" or "open whatsapp message [Contact] [Message]"
  const openSendToMatch = cleaned.match(
    /^(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+)send\s+(?:(?:a\s+)?(?:message|text|msg)\s+)?(.+?)\s+to\s+([a-zA-Z0-9+._\s-]{1,40}?)[.!?]*$/i
  );
  if (openSendToMatch) {
    const messageText = cleanWhatsAppMessageCandidate(openSendToMatch[1]);
    const contactName = cleanWhatsAppContactCandidate(openSendToMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  const openMsgMatch = cleaned.match(
    /^(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+)(?:message|msg|text)\s+([a-zA-Z0-9+._-]+(?:\s+[a-zA-Z0-9+._-]+)?)\s+(?:saying|that|with|:)?\s*(.+?)[.!?]*$/i
  );
  if (openMsgMatch) {
    const contactName = cleanWhatsAppContactCandidate(openMsgMatch[1]);
    const messageText = cleanWhatsAppMessageCandidate(openMsgMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  // Pattern 3: "send [Message] to [Contact] on/via/in whatsapp"
  const sendToOnWaMatch = cleaned.match(
    /^send\s+(?:(?:a\s+)?(?:whatsapp\s+)?(?:message|text|msg)\s+)?(.+?)\s+to\s+([a-zA-Z0-9+._\s-]{1,40}?)\s+(?:on|via|in)\s+whatsapp[.!?]*$/i
  );
  if (sendToOnWaMatch) {
    const messageText = cleanWhatsAppMessageCandidate(sendToOnWaMatch[1]);
    const contactName = cleanWhatsAppContactCandidate(sendToOnWaMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  // Pattern 4: "on/via whatsapp send [Message] to [Contact]"
  const onWaSendMatch = cleaned.match(
    /^(?:on|via|in)\s+whatsapp\s+send\s+(.+?)\s+to\s+([a-zA-Z0-9+._\s-]{1,40}?)[.!?]*$/i
  );
  if (onWaSendMatch) {
    const messageText = cleanWhatsAppMessageCandidate(onWaSendMatch[1]);
    const contactName = cleanWhatsAppContactCandidate(onWaSendMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  // Pattern 5: "send (a) whatsapp message to [Contact] saying/that [Message]"
  const sendWaSayingMatch = cleaned.match(
    /^send\s+(?:a\s+)?whatsapp(?:\s+(?:message|text|msg))?\s+to\s+([a-zA-Z0-9+._\s-]{1,40}?)\s+(?:saying|that|with|:)\s+(.+?)[.!?]*$/i
  );
  if (sendWaSayingMatch) {
    const contactName = cleanWhatsAppContactCandidate(sendWaSayingMatch[1]);
    const messageText = cleanWhatsAppMessageCandidate(sendWaSayingMatch[2]);
    if (contactName && messageText && !isMediaOrVoicePlaceholder(messageText)) {
      return { contactName, messageText };
    }
  }

  // Pattern 6: Direct shorthand "whatsapp [Contact] [Message]" or "message [Contact] [Message]"
  const directWhatsappMatch = cleaned.match(
    /^(?:whatsapp|message)\s+([a-zA-Z0-9+._-]+)\s+(?:saying|that|with|:)?\s*(.+?)[.!?]*$/i
  );
  if (directWhatsappMatch) {
    const contactName = cleanWhatsAppContactCandidate(directWhatsappMatch[1]);
    const messageText = cleanWhatsAppMessageCandidate(directWhatsappMatch[2]);
    if (
      contactName &&
      messageText &&
      !/^(?:him|her|them|me|back|history|inbox|thread|list)$/i.test(contactName) &&
      !isMediaOrVoicePlaceholder(messageText)
    ) {
      return { contactName, messageText };
    }
  }

  // Pattern 7: Plain "send [Message] to [Contact]" (defaults to WhatsApp when not SMS, email, voice note, or media)
  if (!/\b(?:sms|text\s+message|email|e-mail|gmail|mail)\b/i.test(cleaned)) {
    const sendPlainMatch = cleaned.match(
      /^send\s+(?:(?:a\s+)?(?:message|text|msg)\s+)?(.+?)\s+to\s+([a-zA-Z0-9+._\s-]{1,40}?)[.!?]*$/i
    );
    if (sendPlainMatch) {
      const messageText = cleanWhatsAppMessageCandidate(sendPlainMatch[1]);
      const contactName = cleanWhatsAppContactCandidate(sendPlainMatch[2]);
      if (
        contactName &&
        messageText &&
        !/^(?:me|us|everyone|everybody|him|her|them)$/i.test(contactName) &&
        !isMediaOrVoicePlaceholder(messageText)
      ) {
        return { contactName, messageText };
      }
    }
  }

  return null;
}

const LOCAL_APP_PACKAGES: Record<string, { appName: string; packageName: string }> = {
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

function parseLocalOrdinalIndex(text: string): number | null {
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

function parseLocalSeekSeconds(text: string): number | null {
  const lower = text.toLowerCase();
  const m = lower.match(/\b(skip|forward|fast forward|seek|rewind|go back)\s+(\d+(?:\.\d+)?)\s*(minute|minutes|min|mins|second|seconds|sec|secs)\b/);
  if (!m) return null;
  const dir = m[1] === 'rewind' || m[1] === 'go back' ? -1 : 1;
  const val = Number(m[2]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const mult = m[3].startsWith('min') ? 60 : 1;
  return Math.round(val * mult) * dir;
}

export function parseLocalCameraCapturePlan(
  rawInput: string,
  honorific = getStoredHonorific()
): ActionPlan | null {
  const input = rawInput.trim();
  const lower = input.toLowerCase();
  const label = formatHonorificLabel(honorific);

  const mentionsCamera = /\b(camera|selfie|front camera|back camera|rear camera|photo|picture|pic|snap)\b/.test(lower);
  const mentionsSelfie = /\b(selfie|front camera|flip(?:\s+camera)?|switch(?:\s+to)?\s+(?:front|selfie))\b/.test(lower);
  const mentionsCapture = /\b(take|capture|snap|click|shoot|edu)\s+(?:a\s+)?(?:selfie|photo|picture|pic|shot)\b/.test(lower) || /\b(?:selfie|photo)\s+edu\b/.test(lower);
  const waSendMatch =
    input.match(/(?:send|share)\s+(?:it|this|the\s+(?:photo|picture|pic|selfie|image))?\s*(?:to|with)\s+([a-zA-Z0-9\s.'_-]+?)\s+(?:on|via|in)\s+whatsapp\b/i) ||
    input.match(/(?:on|via)\s+whatsapp\s+(?:send|share)\s+(?:it|this|the\s+(?:photo|picture|pic|selfie|image))?\s*(?:to|with)\s+([a-zA-Z0-9\s.'_-]+?)$/i) ||
    input.match(/\b(?:take|capture|snap)\s+(?:a\s+)?(?:selfie|photo|picture|pic)\s+(?:and|,)\s*(?:send|share)\s+(?:it\s+)?(?:to|with)\s+([a-zA-Z0-9\s.'_-]+?)[.!?]*$/i);

  if (!mentionsCamera || (!mentionsSelfie && !mentionsCapture && !waSendMatch && !/\bopen\s+camera\b/.test(lower))) {
    return null;
  }

  const lens: 'front' | 'back' = mentionsSelfie ? 'front' : 'back';
  const contact = waSendMatch?.[1]?.replace(/[.,!?]+$/, '').trim();
  return {
    isActionPlan: true,
    spokenSummary: contact
      ? `Understood, ${label}. Capturing a ${lens} photo to your gallery and sending it to ${contact} on WhatsApp.`
      : `Understood, ${label}. Capturing a ${lens} photo directly to your gallery.`,
    steps: [
      {
        type: 'CAPTURE_GALLERY_PHOTO',
        action: 'CAPTURE_GALLERY_PHOTO',
        lens,
        saveToGallery: true,
        ...(contact ? { shareToWhatsAppContact: contact } : {}),
      },
    ],
  };
}

export function parseLocalDownloadDeletePlan(rawInput: string): ActionPlan | null {
  const lower = rawInput.trim().toLowerCase();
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
  return null;
}

export function parseLocalAppSearchPlan(rawInput: string): ActionPlan | null {
  const input = rawInput.trim();
  const openSearchMatch = input.match(
    /(?:open|launch)\s+([a-zA-Z0-9\s]+?)\s*(?:,|and|then)\s*(?:search(?:\s+for)?|find)\s+(.+?)(?:\s*(?:,|and|then)\s*(?:play|open|click|skip|forward|rewind|seek).*|$)/i
  );
  if (!openSearchMatch) return null;

  const rawApp = openSearchMatch[1].trim();
  const rawQuery = openSearchMatch[2].replace(/^(?:for|about)\s+/i, '').replace(/[,.\s]+$/, '').trim();
  if (!rawApp || !rawQuery) return null;

  const known = LOCAL_APP_PACKAGES[rawApp.toLowerCase()];
  const steps: ActionPlan['steps'] = [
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
  const nth = parseLocalOrdinalIndex(input);
  if (nth !== null) {
    steps.push({ type: 'click_nth_result', index: nth });
  }
  const seekSec = parseLocalSeekSeconds(input);
  if (seekSec !== null) {
    steps.push({ type: 'seek_video_seconds', seconds: seekSec });
  }
  return {
    isActionPlan: true,
    spokenSummary: `Opening ${known?.appName ?? rawApp} and searching for ${rawQuery}.`,
    steps,
  };
}

export function buildLocalScreenSummary(
  nodesJson: string,
  honorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  const parsed = safeParseJson<{
    ok?: boolean;
    package?: string;
    nodes?: Array<{ text?: string; desc?: string }>;
    error?: string;
  }>(nodesJson, {});

  if (!parsed.ok || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    return `No visible on-screen text is available right now, ${label}. Ensure Accessibility Service is enabled for Sachu AI.`;
  }

  const seen = new Set<string>();
  const snippets: string[] = [];
  for (const node of parsed.nodes) {
    const raw = (node.text || node.desc || '').replace(/\s+/g, ' ').trim();
    if (raw.length < 2) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    snippets.push(raw);
    if (snippets.length >= 10) break;
  }

  if (snippets.length === 0) {
    return `The active screen has no readable text elements right now, ${label}.`;
  }

  const pkg = parsed.package ? parsed.package.split('.').pop() || parsed.package : 'current screen';
  return `Visible on ${pkg}, ${label}: ${snippets.join(', ')}.`;
}

/**
 * Matches autonomous AI auto-reply commands such as:
 * "Reply yourself", "You reply", "Handle it", "Reply for me",
 * "Auto reply", "Reply to Instagram yourself", "Handle Mom".
 */
export function parseAutonomousAutoReplyCommand(rawInput: string): { target: string } | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?]+$/g, '')
    .trim();
  if (!cleaned) return null;

  if (
    /^(?:you\s+reply(?:\s+to\s+(?:him|her|them|it|this))?|reply\s+(?:it\s+)?(?:to\s+(?:him|her|them)\s+)?yourself(?:\s+to\s+(?:him|her|them))?|reply\s+(?:to\s+(?:him|her|them)\s+)?for\s+me|auto[\s-]*reply(?:\s+to\s+(?:him|her|them))?|handle\s+(?:it|this|that)|you\s+handle\s+(?:it|this|that)|respond\s+(?:to\s+(?:him|her|them)\s+)?yourself|answer\s+(?:it\s+)?(?:to\s+(?:him|her|them)\s+)?yourself|you\s+respond|take\s+care\s+of\s+(?:it|this))$/i.test(
      cleaned
    )
  ) {
    return { target: '' };
  }

  const targeted =
    cleaned.match(/^(?:reply|respond)\s+to\s+(.+?)\s+(?:yourself|for\s+me)$/i) ||
    cleaned.match(/^(?:handle|auto[\s-]*reply\s+to)\s+(?:the\s+)?(.+?)(?:\s+(?:message|email|mail|chat|dm|notification))?$/i);
  if (targeted) {
    const target = targeted[1].trim();
    if (target && !/^(?:it|this|that|him|her|them)$/i.test(target)) {
      return { target };
    }
    return { target: '' };
  }

  return null;
}

/**
 * Matches natural dictated replies to recent notifications / active WhatsApp contact:
 * "Tell him I will come after 10 minutes", "Reply to Instagram that I'm busy",
 * "Reply that I'm busy", "Reply okay", "Say hi", "Say thanks to him".
 * Keeps the text strictly natural first-person (never adds "Sachu AI speaking").
 * Excludes phone calls, SMS commands, WhatsApp voice notes, and questions like "tell me".
 */
/**
 * Detects repeat / clarification phrases ("say it again", "say that again",
 * "repeat", "repeat that", "pardon", etc.) so Sachu AI re-speaks its own last
 * response and NEVER routes them into message-reply regexes.
 */
export function isRepeatLastResponseCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you|would\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return false;
  return /^(?:say\s+(?:it|that|this|again|once\s+more|one\s+more\s+time)(?:\s+again|\s+please|\s+one\s+more\s+time|\s+once\s+more)?|repeat(?:\s+(?:it|that|this|yourself|your\s+(?:last|previous)\s+(?:message|reply|response|answer)|again|once\s+more|one\s+more\s+time|please))?|pardon(?:\s+me)?|come\s+again|what\s+did\s+you\s+say|tell\s+(?:it|that)\s+again|speak\s+(?:it|that)\s+again|one\s+more\s+time|once\s+more)$/.test(
    cleaned
  );
}

/**
 * Heuristic check to avoid auto-replying to group chats unless the user explicitly names the group.
 */
export function isLikelyGroupChatName(senderOrTitle: string): boolean {
  const s = (senderOrTitle || '').trim();
  if (!s) return false;
  return (
    /\b(?:group|grp|batch|class|squad|team|club|family|friends|community|channel|committee|official|students|mates|boys|girls|gang|section|department|dept|hostel|roommates|alumni|updates|notice|notices|announcements)\b/i.test(
      s
    ) ||
    /\(\d+\s*messages?\)/i.test(s) ||
    /:\s+.+/.test(s)
  );
}

export function formatMessageApprovalPrompt(
  app: string,
  recipient: string,
  message: string,
  honorific: 'sir' | "ma'am" = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  return `${label}, permission to send '${message}' to ${recipient} on ${app}?`;
}

export function isMessageApprovalGrantCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:yes\s+)?(?:granted|grant|grant\s+(?:and\s+)?send|confirm|confirmed|confirm\s+send|approve|approve\s+send|send\s+it|send|permission\s+granted)$/.test(
    cleaned
  );
}

export function isMessageApprovalCancelCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:cancel|cancel\s+send|don'?t\s+send|do\s+not\s+send|reject|abort|stop|stop\s+send|no(?:\s+don'?t\s+send)?|no\s+thanks|never\s+mind|venda)$/.test(
    cleaned
  );
}

export function executePendingMessageApproval(approval: PendingMessageApproval): string {
  const bridge = window.AndroidBridge;
  const label = formatHonorificLabel(getStoredHonorific());
  if (!bridge) {
    return `Sending messages runs natively inside the Android APK (queued '${approval.message}' to ${approval.recipient} on ${approval.app}), ${label}.`;
  }

  if (approval.type === 'sms') {
    if (!bridge.sendSms) {
      return `Sending SMS requires the Android APK with SMS permission, ${label}.`;
    }
    const res = parseActionStatus(
      bridge.sendSms(approval.recipient, approval.message),
      `Failed to send SMS to ${approval.recipient}.`
    );
    return res.ok
      ? `SMS sent to ${approval.recipient}, ${label}.`
      : res.message;
  }

  if (approval.type === 'voice_note') {
    if (!bridge.sendWhatsAppVoiceNote) {
      return `WhatsApp voice notes require the Android APK wrapper, ${label}.`;
    }
    const rawNote = bridge.sendWhatsAppVoiceNote(approval.recipient, approval.message);
    if (rawNote && rawNote.trim().startsWith('LOCKED:')) return rawNote.trim();
    const res = parseActionStatus(
      rawNote,
      `Could not synthesize voice message for ${approval.recipient}.`
    );
    return res.ok
      ? `Synthesizing and sending voice message to ${approval.recipient} on WhatsApp, ${label}.`
      : res.message;
  }

  if (approval.type === 'text') {
    const rawDirect = bridge.sendWhatsAppDirect
      ? bridge.sendWhatsAppDirect(approval.recipient, approval.message)
      : bridge.sendWhatsAppText?.(approval.recipient, approval.message);
    if (rawDirect && rawDirect.trim().startsWith('LOCKED:')) return rawDirect.trim();
    const res = parseActionStatus(
      rawDirect,
      `Could not send WhatsApp message to ${approval.recipient}.`
    );
    if (res.ok) {
      saveSessionEntities({ lastContactName: approval.recipient });
      return `Sent '${approval.message}' to ${approval.recipient} on ${approval.app}, ${label}.`;
    }
    return res.message;
  }

  // type === 'reply'
  if (approval.notificationKey && bridge.replyToSpecificNotification) {
    const rawSpecific = bridge.replyToSpecificNotification(
      approval.notificationKey,
      approval.recipient,
      approval.message
    );
    const parsedSpecific = safeParseJson<UniversalReplyBridgeResult>(rawSpecific, {});
    if (parsedSpecific.ok === true) {
      const sender = (parsedSpecific.senderName || approval.recipient).trim();
      const app = (parsedSpecific.appLabel || approval.app).trim();
      saveSessionEntities({ lastContactName: sender });
      return `Replied '${approval.message}' to ${sender} on ${app}, ${label}.`;
    }
    if (approval.strictUnreadLock) {
      if (approval.app.toLowerCase().includes('whatsapp') && bridge.sendWhatsAppText) {
        const waRaw = bridge.sendWhatsAppText(approval.recipient, approval.message);
        const waStatus = parseActionStatus(
          waRaw,
          `Unable to send WhatsApp reply to ${approval.recipient}.`
        );
        if (waStatus.ok) {
          saveSessionEntities({ lastContactName: approval.recipient });
          return `Sent '${approval.message}' to ${approval.recipient} on WhatsApp, ${label}.`;
        }
        return waStatus.message;
      }
      return (
        parsedSpecific.message ||
        `Unable to send reply directly to ${approval.recipient} on ${approval.app}, ${label}.`
      );
    }
  }

  if (approval.notificationKey && bridge.replyToNotification) {
    const res = parseActionStatus(
      bridge.replyToNotification(approval.notificationKey, approval.message),
      `Failed to reply to ${approval.recipient} on ${approval.app}.`
    );
    if (res.ok) {
      saveSessionEntities({ lastContactName: approval.recipient });
      return `Replied '${approval.message}' to ${approval.recipient} on ${approval.app}, ${label}.`;
    }
    if (approval.strictUnreadLock) {
      return res.message;
    }
  }

  if (!approval.strictUnreadLock && bridge.replyToUniversalNotification) {
    const rawRes = bridge.replyToUniversalNotification(
      approval.replyTarget ?? approval.recipient,
      approval.message
    );
    const parsed = safeParseJson<UniversalReplyBridgeResult>(rawRes, {});
    if (parsed.ok === true) {
      const sender = (parsed.senderName || approval.recipient).trim();
      const app = (parsed.appLabel || approval.app).trim();
      saveSessionEntities({ lastContactName: sender });
      return `Replied '${approval.message}' to ${sender} on ${app}, ${label}.`;
    }
  }

  if (approval.app.toLowerCase().includes('whatsapp') && bridge.sendWhatsAppText) {
    const waRaw = bridge.sendWhatsAppText(approval.recipient, approval.message);
    const waStatus = parseActionStatus(
      waRaw,
      `Unable to send WhatsApp reply to ${approval.recipient}.`
    );
    if (waStatus.ok) {
      saveSessionEntities({ lastContactName: approval.recipient });
      return `Sent '${approval.message}' to ${approval.recipient} on WhatsApp, ${label}.`;
    }
    return waStatus.message;
  }

  return `Unable to send reply to ${approval.recipient} on ${approval.app}, ${label}.`;
}

export function parseDictatedReplyCommand(
  rawInput: string
): { target: string; replyText: string } | null {
  if (isRepeatLastResponseCommand(rawInput)) {
    return null;
  }

  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .trim();
  if (!cleaned) return null;

  // Never hijack phone call commands or SMS commands
  if (/^(?:call|dial|phone|ring|send\s+sms|sms|text)\b/i.test(cleaned)) {
    return null;
  }

  // Never hijack "tell me ...", "tell a joke/story", "say it/that again", or "say what/how/why/something"
  if (
    /^(?:tell\s+me\b|tell\s+(?:a|an)\s+(?:joke|story|fact|quote)\b|say\s+(?:what|how|why|when|where|who|it\s+again|that\s+again|this\s+again|again|once\s+more|one\s+more\s+time|something\s+about|hello\s+to\s+yourself|hi\s+to\s+yourself)\b)/i.test(
      cleaned
    )
  ) {
    return null;
  }

  // "Reply to (him|her|them) [that|saying|with|:] [message]"
  const replyPronounMatch = cleaned.match(
    /^reply(?:\s+back)?\s+to\s+(?:him|her|them)(?:\s+(?:that|saying|with)|:)?\s+(.+)$/i
  );
  if (replyPronounMatch) {
    const replyText = cleanDictatedReplyText(replyPronounMatch[1]);
    if (replyText && !/^(?:yourself|for\s+me)$/i.test(replyText)) {
      return { target: '', replyText };
    }
  }

  // "Reply to [App/Sender] (and say|say|that|saying|with|:) [message]"
  const replyToMatch = cleaned.match(
    /^reply(?:\s+back)?\s+to\s+(.+?)\s+(?:and\s+say|say|that|saying|with|:)\s+(.+)$/i
  );
  if (replyToMatch) {
    const target = replyToMatch[1].trim();
    const replyText = cleanDictatedReplyText(replyToMatch[2]);
    if (target && replyText && !/^(?:yourself|for\s+me)$/i.test(replyText)) {
      return {
        target: /^(?:him|her|them)$/i.test(target) ? '' : target,
        replyText,
      };
    }
  }

  // "Tell (him|her|them) [that] [message]"
  const tellPronounMatch = cleaned.match(/^tell\s+(?:him|her|them)(?:\s+that)?\s+(.+)$/i);
  if (tellPronounMatch) {
    const replyText = cleanDictatedReplyText(tellPronounMatch[1]);
    if (replyText) return { target: '', replyText };
  }

  // "Tell [Contact] on [App] [that/saying/say]? [message]"
  const tellOnAppMatch = cleaned.match(
    /^tell\s+(.+?)\s+(?:on|via|in)\s+(?:whatsapp|discord|gmail|instagram|snapchat|telegram|sms|slack|teams|signal|messenger|messages)\s+(?:that\s+|saying\s+|say\s+)?(.+)$/i
  );
  if (tellOnAppMatch) {
    const target = tellOnAppMatch[1].trim();
    const replyText = cleanDictatedReplyText(tellOnAppMatch[2]);
    if (target && replyText && !/^(?:me|us)$/i.test(target)) {
      return { target, replyText };
    }
  }

  // "Tell [Target] that [message]" (when not WhatsApp voice note, which is handled earlier in 0a2)
  const tellNamedMatch = cleaned.match(/^tell\s+([a-zA-Z0-9._\s]{1,28}?)\s+that\s+(.+)$/i);
  if (tellNamedMatch) {
    const target = tellNamedMatch[1].trim();
    const replyText = cleanDictatedReplyText(tellNamedMatch[2]);
    if (
      target &&
      replyText &&
      !/^(?:me|us|everyone|everybody|a\s+joke|a\s+story|the\s+time)$/i.test(target)
    ) {
      return { target, replyText };
    }
  }

  // "Reply (back)? (that|saying|with|:)? [message]" (including short "reply ok", "reply hi", "reply thanks")
  const genericReplyMatch = cleaned.match(
    /^reply(?:\s+back)?(?:\s+(?:that|saying|with)|:)?\s+(.+)$/i
  );
  if (genericReplyMatch) {
    const rawCandidate = stripPronounRecipientSuffix(genericReplyMatch[1]);
    const replyText = cleanDictatedReplyText(rawCandidate);
    if (
      replyText &&
      !/^(?:yourself|for\s+me|to\s+(?:him|her|them|it|this))$/i.test(replyText) &&
      !/\byourself$/i.test(replyText)
    ) {
      return { target: '', replyText };
    }
  }

  // "Say [short/natural reply] to (him|her|them)" -> target: '', replyText: msg
  const sayPronounMatch = cleaned.match(/^say\s+(.+?)\s+to\s+(?:him|her|them)[.!?]*$/i);
  if (sayPronounMatch) {
    const replyText = cleanDictatedReplyText(sayPronounMatch[1]);
    if (replyText) return { target: '', replyText };
  }

  // "Say [msg] to [Contact/App]" -> target: Contact, replyText: msg
  const sayToNamedMatch = cleaned.match(/^say\s+(.+?)\s+to\s+([a-zA-Z0-9._\s]{1,30}?)[.!?]*$/i);
  if (sayToNamedMatch) {
    const replyText = cleanDictatedReplyText(sayToNamedMatch[1]);
    const target = sayToNamedMatch[2].trim();
    if (
      replyText &&
      target &&
      !/^(?:yourself|me|us|everyone|everybody)$/i.test(target)
    ) {
      return { target, replyText };
    }
  }

  // "Say [short/natural reply]" -> target: '', replyText: msg
  const sayMatch = cleaned.match(/^say\s+(.+)$/i);
  if (sayMatch) {
    const replyText = cleanDictatedReplyText(stripPronounRecipientSuffix(sayMatch[1]));
    if (replyText) return { target: '', replyText };
  }

  return null;
}

export interface ParsedAlarmOrTimerCommand {
  kind: 'timer' | 'countdown' | 'alarm';
  secondsFromNow: number;
  hour: number;
  minute: number;
  label: string;
  displayTarget: string;
}

function formatDurationParts(totalSeconds: number): string {
  const clamped = Math.max(1, Math.round(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const parts: string[] = [];
  if (hrs > 0) parts.push(`${hrs} ${hrs === 1 ? 'hour' : 'hours'}`);
  if (mins > 0) parts.push(`${mins} ${mins === 1 ? 'minute' : 'minutes'}`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs} ${secs === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

function cleanAlarmLabel(rawTail: string | undefined, fallback: string): string {
  if (!rawTail) return fallback;
  const cleaned = rawTail
    .trim()
    .replace(/^(?:from\s+now|please|now)[,.\s]*/i, '')
    .replace(/^(?:to|for|called|named|labeled|labelled|saying)\s+/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  if (!cleaned || /^(?:am|pm|now|please|sachu)$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function parseAlarmOrTimerCommand(rawInput: string): ParsedAlarmOrTimerCommand | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/\ba\.?\s*m\.?\b/gi, 'am')
    .replace(/\bp\.?\s*m\.?\b/gi, 'pm')
    .trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  if (/\b(remind|reminder|volume|cancel|delete|remove|stop|disable|turn\s+off)\b/.test(lower)) {
    return null;
  }

  const isTimerWord = /\b(timer|countdown)\b/.test(lower);
  const isAlarmOrWake =
    /\balarm\b/.test(lower) || /^\s*wake\s+me(?:\s+up)?\s+(?:in|after|at)\b/i.test(cleaned);
  if (!isTimerWord && !isAlarmOrWake) {
    return null;
  }

  // 1. Relative countdown / timer ("set alarm after 15 seconds", "set timer for 5 minutes", "wake me up in 10 minutes")
  const normalizedDurationText = cleaned
    .replace(/\bhalf\s+an?\s+hour\b/gi, '30 minutes')
    .replace(/\ban\s+hour\b/gi, '1 hour')
    .replace(/\ba\s+minute\b/gi, '1 minute')
    .replace(/\ba\s+second\b/gi, '1 second');

  const durationRegex =
    /(?:(?:after|in|for)\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|hr|minutes?|mins?|min|seconds?|secs?|sec|[hms]\b)(?:\s*(?:and|,)?\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|min|seconds?|secs?|sec|[ms]\b))?(?:\s*(?:and|,)?\s*(\d+(?:\.\d+)?)\s*(seconds?|secs?|sec|s\b))?/i;
  const durMatch = normalizedDurationText.match(durationRegex);

  if (durMatch) {
    const unitSeconds = (valStr: string | undefined, unitStr: string | undefined): number => {
      if (!valStr || !unitStr) return 0;
      const n = Number(valStr);
      if (!Number.isFinite(n) || n <= 0) return 0;
      const u = unitStr.toLowerCase();
      if (u.startsWith('h')) return n * 3600;
      if (u.startsWith('m')) return n * 60;
      if (u.startsWith('s')) return n;
      return 0;
    };

    const totalSec = Math.round(
      unitSeconds(durMatch[1], durMatch[2]) +
        unitSeconds(durMatch[3], durMatch[4]) +
        unitSeconds(durMatch[5], durMatch[6])
    );

    // Avoid misinterpreting clock expressions like "6:30 am" or "for 7 am"
    const fullMatched = durMatch[0];
    const matchedEndIdx = (durMatch.index ?? 0) + fullMatched.length;
    const afterMatch = normalizedDurationText.slice(matchedEndIdx).trim();
    const looksLikeClockMeridiem = /^(am|pm)\b/i.test(afterMatch);

    if (totalSec > 0 && !looksLikeClockMeridiem && !normalizedDurationText.includes(':')) {
      const kind: 'timer' | 'countdown' = isTimerWord ? 'timer' : 'countdown';
      const defaultLabel = kind === 'timer' ? 'Sachu Timer' : 'Sachu Alarm';
      return {
        kind,
        secondsFromNow: totalSec,
        hour: 0,
        minute: 0,
        label: cleanAlarmLabel(afterMatch.replace(/^(?:timer|alarm)\b/i, ''), defaultLabel),
        displayTarget: formatDurationParts(totalSec),
      };
    }
  }

  // 2. Specific clock time ("set alarm for 6:30 AM", "set alarm for 7 am", "wake me up at 6:30", "alarm 19:30")
  const clockMatch =
    cleaned.match(/(?:alarm(?:\s+for|\s+at)?|wake\s+me(?:\s+up)?\s+at|\bfor|\bat)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(.*)$/i) ??
    cleaned.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b(.*)$/i);

  if (clockMatch) {
    const rawHour = Number(clockMatch[1]);
    const minute = clockMatch[2] ? Number(clockMatch[2]) : 0;
    const meridiem = (clockMatch[3] ?? '').toLowerCase();
    const tail = clockMatch[4];

    if (Number.isNaN(rawHour) || Number.isNaN(minute) || minute < 0 || minute > 59) {
      return null;
    }

    let hour = rawHour;
    if (meridiem === 'pm') {
      if (hour < 1 || hour > 12) return null;
      if (hour < 12) hour += 12;
    } else if (meridiem === 'am') {
      if (hour < 1 || hour > 12) return null;
      if (hour === 12) hour = 0;
    } else if (hour < 0 || hour > 23) {
      return null;
    }

    const mm = String(minute).padStart(2, '0');
    const displayTarget = meridiem
      ? `${rawHour}:${mm} ${meridiem.toUpperCase()}`
      : `${String(hour).padStart(2, '0')}:${mm}`;

    return {
      kind: 'alarm',
      secondsFromNow: 0,
      hour,
      minute,
      label: cleanAlarmLabel(tail, 'Sachu Alarm'),
      displayTarget,
    };
  }

  return null;
}

export function executeAlarmOrTimerCommand(
  cmd: ParsedAlarmOrTimerCommand,
  honorific = getStoredHonorific()
): { ok: boolean; reply: string } {
  const label = formatHonorificLabel(honorific);
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;
  const noun = cmd.kind === 'timer' ? 'Timer' : 'Alarm';

  if (!bridge?.setAlarmOrTimer) {
    return {
      ok: false,
      reply: `Unable to set ${noun.toLowerCase()} for ${cmd.displayTarget}, ${label}: real alarms and timers require the native Android APK bridge.`,
    };
  }

  const started = bridge.setAlarmOrTimer(
    cmd.kind,
    cmd.secondsFromNow,
    cmd.hour,
    cmd.minute,
    cmd.label
  );

  if (started === true) {
    return {
      ok: true,
      reply: `${noun} set for ${cmd.displayTarget}, ${label}.`,
    };
  }

  const errDetail = bridge.getLastAlarmError?.()?.trim();
  return {
    ok: false,
    reply: errDetail
      ? `Could not set ${noun.toLowerCase()} for ${cmd.displayTarget}: ${errDetail}`
      : `Could not set ${noun.toLowerCase()} for ${cmd.displayTarget}. Grant Exact Alarm (Alarms & Reminders) permission and ensure a Clock app is installed, ${label}.`,
  };
}

/**
 * Matches missed-call & notification catch-up queries such as:
 * "what did I miss", "catch me up", "summarize notifications", "missed calls and messages".
 */
export function parseCatchUpCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .toLowerCase();
  if (!cleaned) return false;
  return /\b(what\s+did\s+i\s+miss|anything\s+i\s+missed|catch\s+me\s+up|catch\s+up(?:\s+summary|\s+briefing)?|summari[sz]e\s+(?:my\s+)?notifications?|summary\s+of\s+(?:my\s+)?notifications?|missed\s+calls?\s+and\s+messages?)\b/i.test(
    cleaned
  );
}

function buildFallbackCatchUpFromNotifications(items: NotificationItem[]): CatchUpSummaryPayload {
  const map = new Map<string, CatchUpMessageGroup>();
  for (const item of items) {
    const sender = (item.title || item.app || 'Unknown').trim();
    const app = (item.app || item.packageName || 'App').trim();
    const key = `${app.toLowerCase()}:${sender.toLowerCase()}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        sender,
        app,
        packageName: item.packageName,
        category: item.category,
        count: 1,
        latestText: (item.text || '').slice(0, 140),
        timestamp: item.timestamp || Date.now(),
        canReply: item.canReply,
      });
    } else {
      existing.count += 1;
      if ((item.timestamp || 0) > existing.timestamp) {
        existing.timestamp = item.timestamp || Date.now();
        if (item.text) existing.latestText = item.text.slice(0, 140);
      }
    }
  }
  const groupedMessages = Array.from(map.values()).slice(0, 15);
  return {
    ok: true,
    missedCallCount: 0,
    unreadMessageCount: groupedMessages.reduce((acc, g) => acc + g.count, 0),
    missedCalls: [],
    groupedMessages,
  };
}

async function getBrowserBatterySummary(): Promise<string> {
  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    if (!nav.getBattery) return '';
    const battery = await nav.getBattery();
    const pct = Math.round(battery.level * 100);
    return `Battery is at ${pct}%${battery.charging ? ' (charging)' : ''}.`;
  } catch {
    return '';
  }
}

function weatherCodeToText(code: number): string {
  if (code === 0) return 'clear skies';
  if (code <= 2) return 'partly cloudy';
  if (code === 3) return 'overcast';
  if (code <= 49) return 'hazy mist';
  if (code <= 59) return 'light drizzle';
  if (code <= 69) return 'rain';
  if (code <= 79) return 'showers';
  if (code <= 84) return 'passing rain showers';
  if (code >= 95) return 'thunderstorm activity';
  return 'variable skies';
}

interface LiveWeatherSummary {
  locationLabel: string;
  tempC?: number;
  condition?: string;
  humidityPct?: number;
  spokenSummary: string;
}

export interface FreshGpsLocationResult {
  ok: boolean;
  lat?: number;
  lng?: number;
  area: string;
  error?: string;
}

/**
 * Queries window.AndroidBridge?.getLiveLocationJson() fresh at this exact moment
 * (no cached/hardcoded home city fallback). Falls back to fresh browser geolocation (maximumAge: 0)
 * when running outside the native Android APK.
 */
export async function resolveFreshLiveGpsLocation(): Promise<FreshGpsLocationResult> {
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;
  if (bridge?.getLiveLocationJson) {
    try {
      const rawJson = bridge.getLiveLocationJson();
      const parsed = safeParseJson<{
        ok?: boolean;
        lat?: number;
        lng?: number;
        area?: string;
        locality?: string;
        error?: string;
      }>(rawJson, {});
      const area = String(parsed.area || parsed.locality || '').trim();
      const lat =
        typeof parsed.lat === 'number' && Number.isFinite(parsed.lat) && parsed.lat !== 0
          ? parsed.lat
          : undefined;
      const lng =
        typeof parsed.lng === 'number' && Number.isFinite(parsed.lng) && parsed.lng !== 0
          ? parsed.lng
          : undefined;

      if (lat !== undefined && lng !== undefined) {
        return {
          ok: true,
          lat,
          lng,
          area: area || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        };
      }
      if (parsed.error) {
        return {
          ok: false,
          area: '',
          error: parsed.error,
        };
      }
    } catch {
      // fall through to browser geolocation
    }
  }

  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 4000,
          maximumAge: 0,
        });
      });
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      return {
        ok: true,
        lat,
        lng,
        area: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      };
    } catch {
      // ignore geolocation error
    }
  }

  return {
    ok: false,
    area: '',
    error: 'Live GPS fix unavailable. Please turn on Location/GPS and try again.',
  };
}

async function resolveCurrentGpsCoords(): Promise<{ lat: number; lng: number; area: string } | null> {
  const fresh = await resolveFreshLiveGpsLocation();
  if (fresh.ok && fresh.lat !== undefined && fresh.lng !== undefined) {
    return {
      lat: fresh.lat,
      lng: fresh.lng,
      area: fresh.area || 'your current location',
    };
  }
  return null;
}

async function fetchLiveWeatherSummary(): Promise<LiveWeatherSummary | null> {
  if (!isDeviceOnline()) return null;
  try {
    const coords = await resolveCurrentGpsCoords();
    if (!coords) return null;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!response.ok) return null;
    const data = (await response.json()) as {
      current?: {
        temperature_2m?: number;
        relative_humidity_2m?: number;
        weather_code?: number;
      };
    };
    const temp = data.current?.temperature_2m;
    const humidity = data.current?.relative_humidity_2m;
    const code = data.current?.weather_code;
    if (typeof temp !== 'number') return null;
    const cond = typeof code === 'number' ? weatherCodeToText(code) : 'steady conditions';
    const humText = typeof humidity === 'number' ? `, humidity ${Math.round(humidity)} percent` : '';
    return {
      locationLabel: coords.area,
      tempC: Math.round(temp),
      condition: cond,
      humidityPct: typeof humidity === 'number' ? Math.round(humidity) : undefined,
      spokenSummary: `In ${coords.area}: ${Math.round(temp)} degrees Celsius, ${cond}${humText}.`,
    };
  } catch {
    return null;
  }
}

/**
 * Builds both the crisp J.A.R.V.I.S. spoken briefing AND structured cards for:
 * 1) All Today's Messages (Read + Unread) grouped by app
 * 2) AI-triaged Priority Mails (non-spam / non-OTP)
 * 3) Today's App Usage screen time
 */
export async function buildRichDailyBriefing(): Promise<{ summary: string; briefing: BriefingData }> {
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;
  const now = new Date();
  const hour = now.getHours();
  const label = formatHonorificLabel(getStoredHonorific());
  const isTanglish = getStoredVoiceLanguage() === 'ta';
  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dateStr = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const opening = isTanglish
    ? `${label}, உங்க Daily Briefing ready-ஆ இருக்கு.`
    : hour < 12
      ? `Morning status, ${label}.`
      : hour < 18
        ? `Status report, ${label}.`
        : `Evening briefing, ${label}.`;

  const parts: string[] = [
    isTanglish ? `${opening} Time இப்போ ${timeStr}, ${dateStr}.` : `${opening} It is ${timeStr}, ${dateStr}.`,
  ];

  const weatherPromise = fetchLiveWeatherSummary();

  // 1. Battery, charging & network telemetry
  let batteryPct = -1;
  let charging = false;
  if (bridge?.getDeviceStatusJson) {
    const status = safeParseJson<DeviceStatus>(bridge.getDeviceStatusJson(), {
      batteryPct: -1,
      charging: false,
    });
    batteryPct = status.batteryPct;
    charging = Boolean(status.charging);
    const telemetryBits: string[] = [];
    if (status.batteryPct >= 0) {
      telemetryBits.push(
        isTanglish
          ? `Battery ${status.batteryPct} percent இருக்கு${status.charging ? ', இப்போ charge ஆகுது' : ''}`
          : `Battery at ${status.batteryPct} percent${status.charging ? ', charging' : ''}`
      );
    }
    if (status.networkType) {
      telemetryBits.push(
        isTanglish ? `Network ${status.networkType}-ல இருக்கு` : `network on ${status.networkType}`
      );
    }
    if (telemetryBits.length > 0) {
      parts.push(`${telemetryBits.join(', ')}.`);
    }
  } else {
    const webBattery = await getBrowserBatterySummary();
    if (webBattery) {
      parts.push(webBattery);
    } else {
      parts.push(
        isTanglish
          ? `Network ${isDeviceOnline() ? 'online-ஆ' : 'offline-ஆ'} இருக்கு.`
          : `Network ${isDeviceOnline() ? 'online' : 'offline'}.`
      );
    }
  }

  // 2. Live GPS weather
  const weather = await weatherPromise;
  if (weather?.spokenSummary) {
    parts.push(weather.spokenSummary);
  }

  // 3. All Today's Messages (Read & Unread)
  const messagesPayload: TodayAllMessagesPayload = bridge?.getTodayAllMessagesJson
    ? safeParseJson<TodayAllMessagesPayload>(bridge.getTodayAllMessagesJson(), {
        totalReceivedToday: 0,
        unreadNow: 0,
        byApp: [],
      })
    : { totalReceivedToday: 0, unreadNow: 0, byApp: [] };

  if (messagesPayload.totalReceivedToday > 0 && messagesPayload.byApp.length > 0) {
    const topApp = messagesPayload.byApp[0];
    const latestSenders = messagesPayload.byApp
      .slice(0, 2)
      .flatMap((g) => g.messages.slice(0, 2).map((m) => `${m.sender} on ${g.appLabel}`));
    const uniqueSenders = Array.from(new Set(latestSenders)).slice(0, 3);
    const appWord = messagesPayload.byApp.length === 1 ? 'app' : 'apps';
    const msgWord = messagesPayload.totalReceivedToday === 1 ? 'message' : 'messages';
    const senderClause = uniqueSenders.length > 0 ? `, including ${uniqueSenders.join(', ')}` : '';
    parts.push(
      isTanglish
        ? `Today messages: மொத்தம் ${messagesPayload.totalReceivedToday} ${msgWord} ${messagesPayload.byApp.length} ${appWord}-ல வந்துருக்கு${senderClause}. Top app: ${topApp.appLabel}.`
        : `Today's messages: ${messagesPayload.totalReceivedToday} total ${msgWord} across ${messagesPayload.byApp.length} ${appWord}${senderClause}${topApp ? ` (top app: ${topApp.appLabel})` : ''}.`
    );
  } else if (bridge?.getRecentNotifications) {
    const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
    const chatCount = items.filter((n) => (n.category || '').toLowerCase() === 'msg').length;
    parts.push(
      isTanglish
        ? chatCount > 0
          ? `Today messages: ${chatCount} chat notification active-ஆ இருக்கு.`
          : 'Today messages: இன்னும் புது message எதுவும் வரல.'
        : chatCount > 0
          ? `Today's messages: ${chatCount} recent chat notification${chatCount === 1 ? '' : 's'} active.`
          : 'Today’s messages: no new chat messages logged yet today.'
    );
  }

  // 4. Today's Emails + AI Priority Triage (non-spam / non-OTP)
  const emailsPayload: TodayEmailsPayload = bridge?.getTodayEmailsSummaryJson
    ? safeParseJson<TodayEmailsPayload>(bridge.getTodayEmailsSummaryJson(), {
        totalToday: 0,
        emails: [],
      })
    : { totalToday: 0, emails: [] };

  const currentSettings = loadStoredSettings();
  const priorityEmails =
    emailsPayload.emails.length > 0
      ? await triageTodayEmails(currentSettings, emailsPayload.emails)
      : [];

  if (emailsPayload.totalToday > 0) {
    if (priorityEmails.length > 0) {
      const topMail = priorityEmails[0];
      parts.push(
        isTanglish
          ? `Priority mails: இன்னைக்கு வந்த ${emailsPayload.totalToday} mail-ல ${priorityEmails.length} important mail இருக்கு — main-ஆ ${topMail.sender} கிட்ட இருந்து "${topMail.subject}".`
          : `Priority mails: ${priorityEmails.length} important out of ${emailsPayload.totalToday} email${emailsPayload.totalToday === 1 ? '' : 's'} today — highlight from ${topMail.sender}: "${topMail.subject}".`
      );
    } else {
      parts.push(
        isTanglish
          ? `Priority mails: இன்னைக்கு ${emailsPayload.totalToday} mail வந்துச்சு, ஆனா important mail எதுவும் இல்ல (ellame promo/alert தான்).`
          : `Priority mails: 0 important out of ${emailsPayload.totalToday} email${emailsPayload.totalToday === 1 ? '' : 's'} today (only promotional or automated alerts filtered out).`
      );
    }
  } else {
    parts.push(isTanglish ? 'Priority mails: இன்னைக்கு இன்னும் mail எதுவும் வரல.' : 'Priority mails: no emails logged today.');
  }

  // 5. Today's App Usage screen time
  const appUsagePayload: TodayAppUsagePayload = bridge?.getTodayAppUsageJson
    ? safeParseJson<TodayAppUsagePayload>(bridge.getTodayAppUsageJson(), {
        permissionRequired: false,
        totalMinutes: 0,
        apps: [],
      })
    : { permissionRequired: false, totalMinutes: 0, apps: [] };

  if (appUsagePayload.permissionRequired) {
    parts.push(
      isTanglish
        ? 'App usage பாக்க Usage Access permission தேவைப்படுது.'
        : 'App usage: Usage Access permission is needed to read today’s screen time.'
    );
  } else if (appUsagePayload.apps.length > 0) {
    const topApp = appUsagePayload.apps[0];
    parts.push(
      isTanglish
        ? `Top app usage: இன்னைக்கு மொத்த screen time ${appUsagePayload.totalFormatted || `${appUsagePayload.totalMinutes}m`}, அதிகமா ${topApp.appLabel} (${topApp.formatted}) use பண்ணிருக்கீங்க.`
        : `Today's screen time totals ${appUsagePayload.totalFormatted || `${appUsagePayload.totalMinutes}m`}, led by ${topApp.appLabel} at ${topApp.formatted}.`
    );
  }

  // 6. Next calendar event
  if (bridge?.getUpcomingEventsJson) {
    const events = safeParseJson<CalendarEventItem[]>(bridge.getUpcomingEventsJson(1), []);
    if (events.length > 0) {
      const ev = events[0];
      const evTime = new Date(ev.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      parts.push(
        isTanglish
          ? `அடுத்து calendar-ல: ${ev.title} (${evTime}).`
          : `Next up on calendar: ${ev.title} at ${evTime}.`
      );
    }
  }

  parts.push(isTanglish ? 'எல்லா systems-உம் ready-ஆ இருக்கு.' : 'All systems nominal.');

  const briefing: BriefingData = {
    batteryPct: batteryPct >= 0 ? batteryPct : undefined,
    charging: batteryPct >= 0 ? charging : undefined,
    locationArea: weather?.locationLabel,
    weatherSummary: weather?.spokenSummary,
    messages: messagesPayload,
    priorityEmails,
    totalEmailsToday: emailsPayload.totalToday,
    usage: appUsagePayload,
  };

  return {
    summary: parts.join(' '),
    briefing,
  };
}

/**
 * Generates a sharp Ultron/J.A.R.V.I.S. spoken status & morning briefing.
 */
export async function buildDailyBriefing(): Promise<string> {
  const { summary } = await buildRichDailyBriefing();
  return summary;
}

/**
 * Executes an explicitly confirmed pending action triggered by the user from the HUD confirmation card.
 */
export function executeConfirmedAction(confirmation: PendingConfirmation): string {
  const bridge = window.AndroidBridge;
  if (!bridge) {
    return 'This action executes natively inside the Android APK wrapper.';
  }

  switch (confirmation.kind) {
    case 'send_sms': {
      const res = parseActionStatus(
        bridge.sendSms?.(confirmation.payload.target, confirmation.payload.body),
        'Failed to send SMS.'
      );
      return res.message;
    }
    case 'reply_notification': {
      const res = parseActionStatus(
        bridge.replyToNotification?.(confirmation.payload.key, confirmation.payload.body),
        'Failed to send reply.'
      );
      return res.message;
    }
    case 'delete_files': {
      const paths = confirmation.selectedPaths ?? [];
      if (paths.length === 0) return 'No files selected for deletion.';
      const res = safeParseJson<{ ok?: boolean; deletedCount?: number; failedCount?: number; message?: string }>(
        bridge.deleteFiles?.(JSON.stringify(paths)),
        {}
      );
      if (typeof res.deletedCount === 'number') {
        return `Deleted ${res.deletedCount} file${res.deletedCount === 1 ? '' : 's'}${res.failedCount ? ` (${res.failedCount} skipped)` : ''}.`;
      }
      return res.message || 'Unable to delete selected files.';
    }
    case 'delete_pending_file': {
      const res = parseActionStatus(
        bridge.confirmDeletePendingFile?.(),
        'Could not delete the pending file.'
      );
      return res.message;
    }
    case 'open_permission_settings': {
      if (confirmation.payload.target === 'accessibility') {
        bridge.openAccessibilitySettings?.();
        return 'Opened Android Accessibility settings.';
      }
      bridge.openAllFilesAccessSettings?.();
      return 'Opened All Files Storage Manager settings.';
    }
    case 'call_contact': {
      const res = parseActionStatus(
        bridge.callContact?.(confirmation.payload.target),
        'Unable to place call.'
      );
      if (res.ok && confirmation.payload.contactName && confirmation.payload.formattedNumber) {
        return `Calling ${confirmation.payload.contactName} (${confirmation.payload.formattedNumber})...`;
      }
      return res.message;
    }
    case 'schedule_call': {
      const contactName = confirmation.payload.contactName || 'Contact';
      const phoneNumber = confirmation.payload.phoneNumber || '';
      const delayMs = Number(confirmation.payload.delayMs) || 60_000;
      if (!bridge.scheduleNativeCall) {
        return 'Scheduling calls requires the Android APK.';
      }
      const raw = bridge.scheduleNativeCall(contactName, phoneNumber, delayMs);
      const parsed = safeParseJson<{
        ok?: boolean;
        exact?: boolean;
        needsExactAlarmPermission?: boolean;
        message?: string;
      }>(raw, { ok: false, message: 'Unable to schedule call.' });
      return parsed.message || (parsed.ok ? `Call to ${contactName} scheduled.` : 'Unable to schedule call.');
    }
    case 'uninstall_app': {
      const ok = bridge.uninstallApp?.(confirmation.payload.packageName) ?? false;
      return ok
        ? `Opened Android uninstall confirmation for ${confirmation.payload.name}.`
        : `Unable to uninstall ${confirmation.payload.name}.`;
    }
    default:
      return 'Action cancelled.';
  }
}

/**
 * Routes natural-language autonomous device commands before and alongside Gemini/OpenRouter.
 */
export async function routeAutonomousCommand(
  rawInput: string,
  options: RouteCommandOptions = {}
): Promise<AgentRouteResult> {
  const input = rawInput.trim();
  const lower = input.toLowerCase();
  const bridge = window.AndroidBridge;

  if (!input) return { handled: false };

  // -1. Intercept "say it again" / "repeat" / "pardon" BEFORE any "say ..." message-reply regex
  if (isRepeatLastResponseCommand(input)) {
    return { handled: true, repeatLastResponse: true };
  }

  // -0.5. Never hijack universal 60fps HTML5 Canvas animation or simulation requests with local device handlers
  if (
    /\b(?:animate|generate\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|create\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|make\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|build\s+(?:an?\s+|me\s+an?\s+)?(?:60\s*fps\s+|interactive\s+)?animation|show\s+(?:me\s+)?(?:an?\s+)?animation|with\s+animation|interactive\s+animation|canvas\s+animation|simulate|simulation\s+(?:of|for))\b/i.test(
      input
    )
  ) {
    return { handled: false };
  }

  // 0. Automatic Honorific & Linked ElevenLabs Voice Switch ("Sir" <-> "Ma'am")
  const normalizedConfirm = lower.replace(/[.,!?]/g, '').trim();
  if (
    /\b(call me sir|switch to sir|address me as sir|use male voice|switch to male voice|male voice)\b/.test(
      normalizedConfirm
    )
  ) {
    return {
      handled: true,
      honorificChanged: 'sir',
      reply: 'Understood, Sir. Switching to my male voice profile.',
    };
  }
  if (
    /\b(call me ma'?am|call me madam|switch to ma'?am|switch to madam|address me as ma'?am|address me as madam|use female voice|switch to female voice|female voice)\b/.test(
      normalizedConfirm
    )
  ) {
    return {
      handled: true,
      honorificChanged: "ma'am",
      reply: "Understood, Ma'am. Switching to my female voice profile.",
    };
  }

  // 0a0. Sleep Mode morning alarm follow-up confirmation
  if (options.hasPendingSleepAlarm) {
    const label = formatHonorificLabel(getStoredHonorific());
    if (/^(no|no alarm|skip|cancel|none|not needed|nah)\b/i.test(normalizedConfirm)) {
      return {
        handled: true,
        clearedSleepAlarmConfirm: true,
        routineMode: 'sleep',
        triggerSleepWindDown: true,
        reply: `Understood, ${label}. No morning alarm set. Initiating wind-down.`,
      };
    }
    const alarm = parseAlarmTimeFromText(input) ?? parseAlarmTimeFromText(`alarm ${input}`);
    if (alarm) {
      let alarmOk = false;
      let alarmErr = '';
      if (bridge?.setAlarmOrTimer) {
        alarmOk = bridge.setAlarmOrTimer('alarm', 0, alarm.hour, alarm.minute, 'Sachu Morning Alarm');
        if (!alarmOk) {
          alarmErr = bridge.getLastAlarmError?.()?.trim() || 'Exact Alarm permission or Clock app required.';
        }
      } else if (bridge?.setMorningAlarm) {
        const res = parseActionStatus(
          bridge.setMorningAlarm(alarm.hour, alarm.minute, 'Sachu Morning Alarm'),
          'Unable to set morning alarm.'
        );
        alarmOk = res.ok;
        alarmErr = res.message;
      } else {
        alarmErr = 'Native Android APK bridge is required to set alarms.';
      }
      return {
        handled: true,
        clearedSleepAlarmConfirm: true,
        routineMode: 'sleep',
        triggerSleepWindDown: true,
        reply: alarmOk
          ? `Alarm set for ${alarm.formatted}, ${label}. Initiating sleep wind-down.`
          : `Could not set morning alarm for ${alarm.formatted} (${alarmErr}), ${label}. Initiating sleep wind-down.`,
      };
    }
  }

  // 0a1. Persistent Long-Term Memory Vault ("remember ...", "what do you remember about ...", "forget ...")
  const memoryCmd = parseMemoryVaultCommand(input);
  if (memoryCmd) {
    const honorific = getStoredHonorific();
    if (memoryCmd.kind === 'remember') {
      addMemoryFact(memoryCmd.fact);
      return {
        handled: true,
        reply: buildMemoryLoggedReply(honorific, memoryCmd.fact),
      };
    }
    if (memoryCmd.kind === 'recall') {
      const matches = queryMemoryVault(memoryCmd.topic);
      return {
        handled: true,
        reply: buildMemoryRecallReply(memoryCmd.topic, matches, honorific),
      };
    }
    if (memoryCmd.kind === 'forget') {
      const { removed } = forgetMemoryTopic(memoryCmd.topic);
      return {
        handled: true,
        reply: buildMemoryForgetReply(memoryCmd.topic, removed.length, honorific),
      };
    }
  }

  // 0a1b. Smart One-Command Routine Macros (Gaming / Sleep / Work-Focus / Normal)
  const routineCmd = parseRoutineCommand(input);
  if (routineCmd) {
    const outcome = executeRoutineMacro(routineCmd.mode, {
      alarmTime: routineCmd.alarmTime,
      honorific: getStoredHonorific(),
    });
    return {
      handled: true,
      reply: outcome.reply,
      routineMode: outcome.mode,
      triggerSleepWindDown: outcome.triggerSleepWindDown,
      awaitingSleepAlarmConfirm: outcome.awaitingSleepAlarmConfirm,
    };
  }

  // 0a1c. Instant Screen Read / Vision (READ_SCREEN_LOCAL or ANALYZE_CURRENT_SCREEN)
  if (
    /\b(read my screen|what'?s on my screen|what is on my screen|scan my screen)\b/i.test(input)
  ) {
    const honorific = getStoredHonorific();
    if (!bridge?.getScreenNodesJson) {
      return {
        handled: true,
        reply: `On-screen reading runs natively inside the Android APK with Accessibility enabled, ${formatHonorificLabel(honorific)}.`,
      };
    }
    return {
      handled: true,
      reply: buildLocalScreenSummary(bridge.getScreenNodesJson(), honorific),
    };
  }
  if (
    /\b(analyze my screen|analyse my screen|summarize this|summarise this|summarize my screen|help me reply to this|draft a reply to this)\b/i.test(
      input
    )
  ) {
    return {
      handled: false,
      analyzeScreenGoal: input,
    };
  }

  // 0a. Verbal Permission & Confirmation Gate for pending recent file deletion
  const isVerbalConfirmDelete =
    normalizedConfirm === 'permission granted' ||
    normalizedConfirm === 'confirm delete' ||
    normalizedConfirm === 'confirm deletion' ||
    normalizedConfirm === 'approve delete' ||
    normalizedConfirm === 'permission koduthen' ||
    (options.hasPendingVoiceDelete &&
      (normalizedConfirm === 'yes' ||
        normalizedConfirm === 'yes delete it' ||
        normalizedConfirm === 'delete it' ||
        normalizedConfirm === 'go ahead' ||
        normalizedConfirm === 'delete pannu'));

  if (isVerbalConfirmDelete) {
    if (!bridge?.confirmDeletePendingFile) {
      return {
        handled: true,
        clearedVerbalDelete: true,
        reply: 'File deletion executes natively inside the Android APK wrapper.',
      };
    }
    const res = parseActionStatus(
      bridge.confirmDeletePendingFile(),
      'No pending file was available to delete.'
    );
    return {
      handled: true,
      clearedVerbalDelete: true,
      reply: res.message,
    };
  }

  // 0a1b2. Resolve pending native headphone voice reply approval ("granted" / "cancel")
  if (bridge?.getPendingVoiceApprovalJson && bridge?.resolvePendingVoiceApproval) {
    const pendingNative = safeParseJson<{ senderName?: string; draftedReply?: string }>(
      bridge.getPendingVoiceApprovalJson(),
      {}
    );
    if (pendingNative.senderName && pendingNative.draftedReply) {
      if (isMessageApprovalCancelCommand(input)) {
        const res = parseActionStatus(
          bridge.resolvePendingVoiceApproval(false),
          `Reply canceled, ${formatHonorificLabel(getStoredHonorific())}.`
        );
        return { handled: true, reply: res.message };
      }
      if (isMessageApprovalGrantCommand(input)) {
        const res = parseActionStatus(
          bridge.resolvePendingVoiceApproval(true),
          `Could not send reply to ${pendingNative.senderName}.`
        );
        return { handled: true, reply: res.message };
      }
    }
  }

  const isVerbalCancelDelete =
    options.hasPendingVoiceDelete &&
    (normalizedConfirm === 'cancel' ||
      normalizedConfirm === 'cancel delete' ||
      normalizedConfirm === 'dont delete' ||
      normalizedConfirm === "don't delete" ||
      normalizedConfirm === 'do not delete' ||
      normalizedConfirm === 'stop delete' ||
      normalizedConfirm === 'no' ||
      normalizedConfirm === 'venda');

  if (isVerbalCancelDelete) {
    const msg = bridge?.cancelDeletePendingFile
      ? parseActionStatus(bridge.cancelDeletePendingFile(), 'Pending deletion cancelled.').message
      : 'Pending deletion cancelled.';
    return {
      handled: true,
      clearedVerbalDelete: true,
      reply: msg,
    };
  }

  // Bypass single-intent local shortcuts when online + compound multi-step cross-app command
  // so Gemini's multi-step JSON planner decomposes the full up-to-15-step sequence cleanly.
  if (isDeviceOnline() && isCompoundMultiStepCommand(input)) {
    return { handled: false };
  }

  // 0a1d. Local Camera & Gallery Capture (+ optional WhatsApp photo dispatch)
  const localCameraPlan = parseLocalCameraCapturePlan(input, getStoredHonorific());
  if (localCameraPlan) {
    return {
      handled: true,
      relayPlan: localCameraPlan,
    };
  }

  // 0a1e. Local Recent Download / Movie File Deletion Prep
  const localDeletePlan = parseLocalDownloadDeletePlan(input);
  if (localDeletePlan) {
    return {
      handled: true,
      relayPlan: localDeletePlan,
    };
  }

  // 0a2. Synthesized WhatsApp Voice Note ("send a voice message to [Contact] saying ...", "tell [Contact] on WhatsApp ...")
  // ALWAYS staged for explicit Grant & Send confirmation first.
  const parsedVoiceNote = parseWhatsAppVoiceNoteCommand(input, getStoredHonorific());
  if (parsedVoiceNote) {
    const honorific = getStoredHonorific();
    saveSessionEntities({ lastContactName: parsedVoiceNote.contactName });
    return {
      handled: true,
      pendingMessageApproval: {
        id: `msg-${Date.now()}`,
        app: 'WhatsApp',
        recipient: parsedVoiceNote.contactName,
        message: parsedVoiceNote.spokenMessage,
        type: 'voice_note',
      },
      reply: formatMessageApprovalPrompt(
        'WhatsApp',
        parsedVoiceNote.contactName,
        parsedVoiceNote.spokenMessage,
        honorific
      ),
    };
  }

  // 0a2a. Zero-Cloud Direct WhatsApp & Chained UI Compiler — ALWAYS staged for Grant & Send approval
  const parsedDirectWa = parseDirectWhatsAppChainCommand(input);
  if (parsedDirectWa) {
    const honorific = getStoredHonorific();
    saveSessionEntities({ lastContactName: parsedDirectWa.contactName });
    return {
      handled: true,
      pendingMessageApproval: {
        id: `msg-${Date.now()}`,
        app: 'WhatsApp',
        recipient: parsedDirectWa.contactName,
        message: parsedDirectWa.messageText,
        type: 'text',
      },
      reply: formatMessageApprovalPrompt(
        'WhatsApp',
        parsedDirectWa.contactName,
        parsedDirectWa.messageText,
        honorific
      ),
    };
  }

  // 0a2b. Autonomous AI Auto-Reply ("Reply yourself", "You reply", "Handle it")
  // NEVER auto-reply to group chats unless the user explicitly names that group.
  const autoReplyCmd = parseAutonomousAutoReplyCommand(input);
  if (autoReplyCmd) {
    const honorific = getStoredHonorific();
    const label = formatHonorificLabel(honorific);
    const lockedUnread = options.selectedUnreadTarget;
    const targetLower = autoReplyCmd.target.trim().toLowerCase();

    // If user tapped a specific unread message card, ALWAYS lock to that contact/thread
    // (ignoring any newer incoming notifications).
    if (lockedUnread && !targetLower) {
      if (!bridge?.replyToSpecificNotification && !bridge?.replyToUniversalNotification && !bridge?.sendWhatsAppText) {
        return {
          handled: true,
          reply: `Universal auto-reply runs natively inside the Android APK with Notification Listener enabled, ${label}.`,
        };
      }
      saveSessionEntities({ lastContactName: lockedUnread.sender });
      return {
        handled: false,
        autoReplyRequest: {
          target: lockedUnread.sender,
          senderName: lockedUnread.sender,
          appLabel: lockedUnread.appLabel || 'WhatsApp',
          messageText: lockedUnread.text,
          notificationKey: lockedUnread.id,
          strictUnreadLock: true,
        },
      };
    }

    let latest: LastIncomingNotification = {};
    if (bridge?.getLastIncomingNotificationJson) {
      latest = safeParseJson<LastIncomingNotification>(bridge.getLastIncomingNotificationJson(), {});
    }
    if ((!latest.senderName && !latest.appLabel && !latest.messageText) && bridge?.getRecentNotifications) {
      const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
      const hit = targetLower
        ? items.find(
            (n) =>
              (n.title || '').toLowerCase().includes(targetLower) ||
              (n.app || '').toLowerCase().includes(targetLower)
          )
        : items.find((n) => !isLikelyGroupChatName(n.title || ''));
      if (hit) {
        latest = {
          key: hit.key,
          packageName: hit.packageName,
          appLabel: hit.app,
          senderName: hit.title,
          messageText: hit.text,
        };
      }
    }

    const sessionContact = loadSessionEntities().lastContactName?.trim() || '';
    const resolvedTarget = autoReplyCmd.target.trim() || (!latest.senderName ? sessionContact : '');
    const senderName = (latest.senderName || latest.title || resolvedTarget || '').trim();
    const appLabel = (latest.appLabel || latest.app || (senderName ? 'WhatsApp' : '')).trim();
    const messageText = (latest.messageText || latest.text || '').trim();

    if (!bridge?.replyToSpecificNotification && !bridge?.replyToUniversalNotification && !bridge?.sendWhatsAppText) {
      return {
        handled: true,
        reply: `Universal auto-reply runs natively inside the Android APK with Notification Listener enabled, ${label}.`,
      };
    }

    if (!senderName && !appLabel && !messageText) {
      return {
        handled: true,
        reply: `No incoming notification or active contact is queued to reply to right now, ${label}.`,
      };
    }

    // Refuse implicit auto-reply to group chats unless explicitly named by the user
    if (!targetLower && isLikelyGroupChatName(senderName)) {
      return {
        handled: true,
        reply: `Skipped auto-reply to group chat "${senderName}", ${label}. Name the group explicitly if you want me to draft a message for it.`,
      };
    }

    if (senderName && !isLikelyGroupChatName(senderName)) {
      saveSessionEntities({ lastContactName: senderName });
    }

    return {
      handled: false,
      autoReplyRequest: {
        target: autoReplyCmd.target || (latest.senderName ? '' : sessionContact),
        senderName: senderName || 'Unknown sender',
        appLabel: appLabel || 'WhatsApp',
        messageText,
        notificationKey: latest.key,
      },
    };
  }

  // 0a2c. Natural Dictated Reply ("Say hi", "Say thanks to him", "Tell him I will come after 10 minutes", "Reply okay")
  // ALWAYS staged for explicit Grant & Send approval; NEVER auto-targets group chats unless explicitly named.
  const dictatedReply = parseDictatedReplyCommand(input);
  if (dictatedReply) {
    const honorific = getStoredHonorific();
    const label = formatHonorificLabel(honorific);
    const explicitTarget = dictatedReply.target.trim();
    const lockedUnread = options.selectedUnreadTarget;

    // If user tapped a specific unread sender card and didn't name a different contact,
    // strictly target that unread sender & notification id.
    if (lockedUnread && !explicitTarget) {
      saveSessionEntities({ lastContactName: lockedUnread.sender });
      return {
        handled: true,
        pendingMessageApproval: {
          id: `msg-${Date.now()}`,
          app: lockedUnread.appLabel || 'WhatsApp',
          recipient: lockedUnread.sender,
          message: dictatedReply.replyText,
          type: lockedUnread.appLabel.toLowerCase().includes('sms') ? 'sms' : 'reply',
          notificationKey: lockedUnread.id,
          replyTarget: lockedUnread.sender,
          strictUnreadLock: true,
        },
        reply: formatMessageApprovalPrompt(
          lockedUnread.appLabel || 'WhatsApp',
          lockedUnread.sender,
          dictatedReply.replyText,
          honorific
        ),
      };
    }

    let latest: LastIncomingNotification = {};
    if (bridge?.getLastIncomingNotificationJson) {
      latest = safeParseJson<LastIncomingNotification>(bridge.getLastIncomingNotificationJson(), {});
    }
    const sessionContact = loadSessionEntities().lastContactName?.trim() || '';
    const hasActiveTarget = Boolean(
      explicitTarget ||
        latest.senderName ||
        latest.title ||
        latest.appLabel ||
        sessionContact
    );

    if (!hasActiveTarget) {
      return {
        handled: true,
        reply: `No incoming notification or active contact is available to reply to right now, ${label}.`,
      };
    }

    const rawRecipient =
      explicitTarget ||
      (latest.senderName || latest.title || '').trim() ||
      sessionContact;

    // NEVER auto-reply to group chats unless the user explicitly named that group
    if (!explicitTarget && isLikelyGroupChatName(rawRecipient)) {
      return {
        handled: true,
        reply: `Skipped replying to group chat "${rawRecipient}", ${label}. Please name the group explicitly if you want to send "${dictatedReply.replyText}".`,
      };
    }

    const tellOnAppExplicit = input.match(
      /\btell\s+.+?\s+(?:on|via|in)\s+(whatsapp|discord|gmail|instagram|snapchat|telegram|sms|slack|teams|signal|messenger|messages)\b/i
    );
    const explicitAppLabel = tellOnAppExplicit
      ? (() => {
          const a = tellOnAppExplicit[1].toLowerCase();
          if (a === 'sms' || a === 'messages') return 'SMS';
          if (a === 'whatsapp') return 'WhatsApp';
          return a.charAt(0).toUpperCase() + a.slice(1);
        })()
      : '';
    let matchedNotif: NotificationItem | undefined;
    if (explicitTarget && bridge?.getRecentNotifications) {
      const targetLower = explicitTarget.toLowerCase();
      const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
      matchedNotif = items.find((n) => {
        const titleMatch = (n.title || '').toLowerCase().includes(targetLower);
        const appMatch = !explicitAppLabel || (n.app || '').toLowerCase().includes(explicitAppLabel.toLowerCase());
        return titleMatch && appMatch;
      });
    }
    const resolvedRecipient = matchedNotif?.title?.trim() || rawRecipient || 'Recent Sender';
    const resolvedApp =
      explicitAppLabel || matchedNotif?.app?.trim() || (latest.appLabel || latest.app || 'WhatsApp').trim() || 'WhatsApp';
    const effectiveTarget =
      explicitTarget || (latest.senderName || latest.title ? '' : sessionContact);

    if (resolvedRecipient && !isLikelyGroupChatName(resolvedRecipient)) {
      saveSessionEntities({ lastContactName: resolvedRecipient });
    }

    return {
      handled: true,
      pendingMessageApproval: {
        id: `msg-${Date.now()}`,
        app: resolvedApp,
        recipient: resolvedRecipient,
        message: dictatedReply.replyText,
        type: explicitAppLabel === 'SMS' ? 'sms' : 'reply',
        notificationKey: matchedNotif?.hasRemoteInput ? matchedNotif.key : undefined,
        replyTarget: effectiveTarget,
      },
      reply: formatMessageApprovalPrompt(
        resolvedApp,
        resolvedRecipient,
        dictatedReply.replyText,
        honorific
      ),
    };
  }

  // 0a2d. Smart Time & Location Reminders (`SET_SMART_REMINDER`)
  const parsedReminder = parseSmartReminderCommand(input);
  if (parsedReminder) {
    const res = executeSmartReminder(parsedReminder, getStoredHonorific());
    return {
      handled: true,
      reply: res.reply,
    };
  }

  // 0a2d2. Real Android Alarms & Countdown Timers (with honest execution verification)
  const parsedAlarmOrTimer = parseAlarmOrTimerCommand(input);
  if (parsedAlarmOrTimer) {
    const outcome = executeAlarmOrTimerCommand(parsedAlarmOrTimer, getStoredHonorific());
    return {
      handled: true,
      reply: outcome.reply,
    };
  }

  // 0a2e. Grouped Call & Notification Catch-Up Summary — 100% Local Execution
  if (parseCatchUpCommand(input)) {
    const honorific = getStoredHonorific();
    const label = formatHonorificLabel(honorific);
    let payload: CatchUpSummaryPayload | null = null;
    if (bridge?.getCatchUpSummaryJson) {
      payload = safeParseJson<CatchUpSummaryPayload | null>(bridge.getCatchUpSummaryJson(), null);
    } else if (bridge?.getRecentNotifications) {
      const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
      payload = buildFallbackCatchUpFromNotifications(items);
    }

    if (!payload) {
      return {
        handled: true,
        reply: `Call log and notification catch-up summaries run natively inside the Android APK, ${label}.`,
      };
    }

    if ((payload.missedCallCount ?? 0) === 0 && (payload.unreadMessageCount ?? 0) === 0) {
      return {
        handled: true,
        reply: `You have zero missed calls and zero unread alerts right now, ${label}.`,
      };
    }

    return {
      handled: true,
      reply: buildOfflineCatchUpBriefing(payload, honorific),
    };
  }

  // 0a3. Dismiss translucent floating hologram overlay ("Sachu, stop viewing")
  if (isStopViewingCommand(input)) {
    const label = getStoredHonorific() === "ma'am" ? "Ma'am" : 'Sir';
    if (bridge?.stopViewingHologram) {
      bridge.stopViewingHologram();
    }
    return {
      handled: true,
      reply: `Standing down, ${label}. Hologram overlay dismissed.`,
    };
  }

  // 0a4. Autonomous Shopping Order Agent (Amazon, Flipkart — food uses in-app discovery cards)
  const parsedOrder = parseOrderCommand(input);
  if (parsedOrder && parsedOrder.resolvedPlatform !== 'swiggy' && parsedOrder.resolvedPlatform !== 'zomato') {
    saveSessionEntities({ lastItemQuery: parsedOrder.itemQuery });
    return {
      handled: true,
      relayPlan: buildOrderActionPlan(parsedOrder, getStoredHonorific()),
    };
  }

  // 0a4b. Cab/Bike Booking Agent (`BOOK_TRAVEL_OR_RIDE` — bus/train use in-app discovery cards)
  const parsedTravel = parseTravelCommand(input);
  if (parsedTravel && parsedTravel.mode !== 'bus' && parsedTravel.mode !== 'train') {
    return {
      handled: true,
      relayPlan: buildTravelBookingPlan(parsedTravel, getStoredHonorific()),
    };
  }

  // 0a5. Session-memory Google Maps follow-up ("Can you open the shop name in Google map")
  const mapFollowUp = parseMapFollowUpCommand(input);
  if (mapFollowUp) {
    const label = getStoredHonorific() === "ma'am" ? "Ma'am" : 'Sir';
    if (!mapFollowUp.destination) {
      return {
        handled: true,
        reply: `${label}, I don't have a recent shop or restaurant name saved in this session yet. Please tell me the name to open in Google Maps.`,
      };
    }
    saveSessionEntities({ lastRestaurantName: mapFollowUp.destination });
    if (bridge?.navigateTo) {
      const res = parseActionStatus(
        bridge.navigateTo(mapFollowUp.destination),
        `Unable to open ${mapFollowUp.destination} in Google Maps.`
      );
      return {
        handled: true,
        reply: mapFollowUp.usedMemory
          ? `Opening ${mapFollowUp.destination} in Google Maps, ${label}.`
          : res.message,
      };
    }
    return {
      handled: true,
      reply: `Opening ${mapFollowUp.destination} in Google Maps, ${label}.`,
    };
  }

  // 0b. Quick voice shortcuts to open missing permission settings
  if (
    lower.includes('open storage settings') ||
    lower.includes('open all files settings') ||
    lower.includes('grant storage permission') ||
    lower.includes('open file permission')
  ) {
    if (bridge?.openAllFilesAccessSettings) {
      bridge.openAllFilesAccessSettings();
      return { handled: true, reply: 'Opening All Files Storage Manager settings.' };
    }
    return { handled: true, reply: 'All Files Storage Manager settings open inside the Android APK.' };
  }

  if (
    lower.includes('open accessibility settings') ||
    lower.includes('grant accessibility')
  ) {
    if (bridge?.openAccessibilitySettings) {
      bridge.openAccessibilitySettings();
      return { handled: true, reply: 'Opening Android Accessibility settings.' };
    }
    return { handled: true, reply: 'Accessibility settings open inside the Android APK.' };
  }

  // 0c. Offline-first Time & Date (zero internet needed)
  const asksTime =
    /\b(what is the time|what's the time|time now|current time|what time is it|tell me the time|time enna)\b/.test(
      lower
    ) || normalizedConfirm === 'time';
  const asksDate =
    /\b(today's date|todays date|what is the date|what is today's date|what date is it|current date|date today|today date|date enna)\b/.test(
      lower
    ) || normalizedConfirm === 'date';

  if (asksTime || asksDate) {
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const dateStr = now.toLocaleDateString([], {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
    if (asksTime && asksDate) {
      return { handled: true, reply: `It is ${timeStr} on ${dateStr}.` };
    }
    if (asksTime) {
      return { handled: true, reply: `The current time is ${timeStr}.` };
    }
    return { handled: true, reply: `Today is ${dateStr}.` };
  }

  // 0d. Offline-first Device Storage check (StatFs via AndroidBridge.getDeviceStorage)
  if (
    lower.includes('device storage') ||
    lower.includes('storage left') ||
    lower.includes('free space') ||
    lower.includes('how much storage') ||
    lower.includes('check my storage') ||
    lower.includes('storage status') ||
    lower.includes('how much space') ||
    lower.includes('available storage') ||
    lower.includes('storage evlo')
  ) {
    if (bridge?.getDeviceStorage) {
      const st = safeParseJson<{
        ok?: boolean;
        freeGb?: number;
        usedGb?: number;
        totalGb?: number;
        message?: string;
      }>(bridge.getDeviceStorage(), {});
      if (st.ok && typeof st.freeGb === 'number' && typeof st.totalGb === 'number') {
        const usedText = typeof st.usedGb === 'number' ? `, with ${st.usedGb} GB used` : '';
        return {
          handled: true,
          reply: `You have ${st.freeGb} GB free out of ${st.totalGb} GB total storage${usedText}.`,
        };
      }
      if (st.message) {
        return { handled: true, reply: st.message };
      }
    }
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (est.quota && est.usage !== undefined) {
          const freeGb = ((est.quota - est.usage) / (1024 ** 3)).toFixed(1);
          const totalGb = (est.quota / (1024 ** 3)).toFixed(1);
          return {
            handled: true,
            reply: `Browser storage estimate: ${freeGb} GB free out of ${totalGb} GB available. Install the Android APK for exact phone storage.`,
          };
        }
      } catch {
        // fall through
      }
    }
    return {
      handled: true,
      reply: 'Checking exact device storage runs natively inside the Android APK.',
    };
  }

  // 1. Daily / Morning Briefing & Status Report (English + Tamil/Tanglish)
  if (
    lower.includes('daily briefing') ||
    lower.includes('morning briefing') ||
    lower.includes('status report') ||
    lower === 'brief me' ||
    lower === 'briefing' ||
    lower.includes('give me my daily briefing') ||
    lower.includes('briefing sollunga') ||
    lower.includes('briefing sollu')
  ) {
    const { summary, briefing } = await buildRichDailyBriefing();
    return { handled: true, reply: summary, briefing };
  }

  // 1b. Battery level & device status query (English + Tamil/Tanglish)
  const isTanglishBattery =
    lower.includes('evlo') ||
    lower.includes('irukku') ||
    lower.includes('sollu') ||
    lower.includes('pannu');
  if (
    lower.includes('battery evlo') ||
    lower.includes('charge evlo') ||
    lower.includes('battery level') ||
    lower.includes('battery percentage') ||
    lower.includes('battery status') ||
    lower.includes('charge level') ||
    lower.includes('how much battery') ||
    lower.includes('device status') ||
    (lower.includes('battery') && isTanglishBattery)
  ) {
    if (bridge?.getDeviceStatusJson) {
      const st = safeParseJson<DeviceStatus>(bridge.getDeviceStatusJson(), {
        batteryPct: -1,
        charging: false,
      });
      if (st.batteryPct >= 0) {
        const storagePart =
          lower.includes('device status') && typeof st.freeStorageGb === 'number'
            ? ` Free storage is ${st.freeStorageGb} GB.`
            : '';
        const netPart =
          lower.includes('device status') && st.networkType
            ? ` Network is ${st.networkType}.`
            : '';
        return {
          handled: true,
          reply: isTanglishBattery
            ? `Battery ${st.batteryPct}% irukku, ${getStoredHonorific()}.${st.charging ? ' Charge aagitu irukku.' : ''}`
            : `Battery is at ${st.batteryPct}%${st.charging ? ' and charging' : ''}.${storagePart}${netPart}`,
        };
      }
    }
    const webBattery = await getBrowserBatterySummary();
    return {
      handled: true,
      reply:
        webBattery ||
        (isTanglishBattery
          ? `Battery status ippo kidaikala, ${getStoredHonorific()}.`
          : 'Battery telemetry is unavailable on this browser.'),
    };
  }

  // 2. Clipboard read (works in browser HTTPS or APK)
  if (lower.includes('clipboard')) {
    if (bridge?.getClipboardText) {
      const text = bridge.getClipboardText().trim();
      return {
        handled: true,
        reply: text ? `Your clipboard contains: "${text.slice(0, 260)}".` : 'Your clipboard is empty.',
      };
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      return {
        handled: true,
        reply: text ? `Your clipboard contains: "${text.slice(0, 260)}".` : 'Your clipboard is empty.',
      };
    } catch {
      return {
        handled: true,
        reply: 'Clipboard access is blocked in this browser view. Grant permission or run inside the Android APK.',
      };
    }
  }

  // 3. Google Maps navigation (English + Tanglish + session entity resolution)
  const navMatch =
    input.match(/^(?:navigate to|directions to|take me to|route to)\s+(.+)$/i) ||
    input.match(/^(.+?)\s+ku\s+(?:vazhi kaattu|route podu|navigate pannu)$/i);
  if (navMatch) {
    const rawDest = navMatch[1].trim();
    const resolvedDest = resolvePlaceFromMemory(rawDest);
    const label = getStoredHonorific() === "ma'am" ? "Ma'am" : 'Sir';
    if (!resolvedDest) {
      return {
        handled: true,
        reply: `${label}, please tell me the exact shop or destination name to open in Google Maps.`,
      };
    }
    saveSessionEntities({ lastRestaurantName: resolvedDest });
    if (bridge?.navigateTo) {
      const res = parseActionStatus(bridge.navigateTo(resolvedDest), `Unable to navigate to ${resolvedDest}.`);
      return { handled: true, reply: res.message };
    }
    return {
      handled: true,
      reply: `Google Maps navigation to "${resolvedDest}" is ready in the Android APK wrapper.`,
    };
  }

  // 4. Reply to recent notification (WhatsApp / Discord / Gmail / Telegram / SMS)
  const replyMatch = input.match(/^reply to\s+(.+?)\s+(?:and\s+say|say|saying|that|with|:)\s+(.+)$/i);
  if (replyMatch) {
    const targetName = replyMatch[1].trim();
    const replyBody = replyMatch[2].trim();
    if (!bridge?.getRecentNotifications || !bridge.replyToNotification) {
      return { handled: true, reply: 'Notification replies require the Android APK with Notification Listener enabled.' };
    }
    const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
    const found = items.find(
      (n) =>
        n.canReply &&
        (n.title.toLowerCase().includes(targetName.toLowerCase()) ||
          n.app.toLowerCase().includes(targetName.toLowerCase()))
    );
    const recipient = found?.title || targetName;
    const appLabel = found?.app || 'WhatsApp';
    return {
      handled: true,
      reply: formatMessageApprovalPrompt(appLabel, recipient, replyBody, getStoredHonorific()),
      pendingMessageApproval: {
        id: `reply-${Date.now()}`,
        app: appLabel,
        recipient,
        message: replyBody,
        type: 'reply',
        notificationKey: found?.key,
        replyTarget: targetName,
      },
    };
  }

  // 4b. Interactive App-by-App Unread Message Hub ("check unread messages", "any new messages", "show unread")
  const isUnreadHubQuery =
    /\b(?:check\s+unread(?:\s+messages?)?|show\s+unread(?:\s+messages?)?|any\s+new\s+messages?|any\s+unread(?:\s+messages?)?|unread\s+messages|what\s+are\s+my\s+unread(?:\s+messages?)?|unread\s+notifications?)\b/i.test(
      lower
    );
  if (isUnreadHubQuery) {
    const label = formatHonorificLabel(getStoredHonorific());
    if (!bridge?.getUnreadMessagesByAppJson) {
      return {
        handled: true,
        reply: `Live app-by-app unread messages require the Android APK with Notification Listener enabled, ${label}.`,
      };
    }
    const rawGroups = safeParseJson<UnreadAppGroup[]>(bridge.getUnreadMessagesByAppJson(), []);
    const groups = rawGroups.filter((g) => g && g.unreadCount > 0 && Array.isArray(g.messages));
    if (groups.length === 0) {
      return {
        handled: true,
        reply: `You have no unread messages right now, ${label}.`,
      };
    }
    return {
      handled: true,
      unreadAppGroups: groups,
      reply: `${label}, you have unread messages across ${groups.length} app${groups.length === 1 ? '' : 's'}.`,
    };
  }

  // 5. Read latest messages / notifications / WhatsApp / Gmail / Telegram (English + Tamil/Tanglish)
  if (
    lower.includes('read my message') ||
    lower.includes('read my messages') ||
    lower.includes('read message') ||
    lower.includes('any messages') ||
    lower.includes('any new message') ||
    lower.includes('latest messages') ||
    lower.includes('check messages') ||
    lower.includes('read notifications') ||
    lower.includes('check notifications') ||
    lower.includes('notification read pannu') ||
    lower.includes('notifications read pannu') ||
    lower.includes('messages read pannu') ||
    lower.includes('message read pannu') ||
    lower.includes('check whatsapp') ||
    lower.includes('whatsapp check pannu') ||
    lower.includes('whatsapp read pannu') ||
    lower.includes('check gmail') ||
    lower.includes('gmail check pannu') ||
    lower.includes('check email') ||
    lower.includes('mail read pannu') ||
    lower.includes('check telegram') ||
    lower.includes('telegram check pannu') ||
    lower.includes('unread messages')
  ) {
    const filter = lower.includes('whatsapp')
      ? 'whatsapp'
      : lower.includes('gmail') || lower.includes('email')
        ? 'gmail'
        : lower.includes('telegram')
          ? 'telegram'
          : '';

    // Prefer unified native readLatestMessages() (NotificationListener + SMS inbox) when no single-app filter
    if (!filter && bridge?.readLatestMessages) {
      const parsed = safeParseJson<{
        ok?: boolean;
        count?: number;
        summary?: string;
      }>(bridge.readLatestMessages(), {});
      if (parsed.summary) {
        return { handled: true, reply: parsed.summary };
      }
    }

    if (!bridge?.getRecentNotifications) {
      return {
        handled: true,
        reply: lower.includes('pannu')
          ? `Notifications read panna Android APK la Notification Listener on pannunga, ${getStoredHonorific()}.`
          : 'Notification & message reading runs natively inside the Android APK.',
      };
    }
    const all = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
    const filtered = filter
      ? all.filter((n) => n.app.toLowerCase().includes(filter) || n.packageName.toLowerCase().includes(filter))
      : all;
    if (filtered.length === 0) {
      return { handled: true, reply: filter ? `No recent ${filter} notifications found.` : 'No recent notifications found.' };
    }
    const summary = filtered
      .slice(0, 5)
      .map((n) => `${n.app} (${n.title || 'Alert'}): ${n.text.slice(0, 80)}`)
      .join(' | ');
    return {
      handled: true,
      reply: `Found ${filtered.length} notification${filtered.length === 1 ? '' : 's'}. ${summary}`,
    };
  }

  // 6. Send SMS (confirmation required)
  const smsMatch = input.match(/^(?:send sms to|sms|text)\s+(.+?)\s+(?:saying|with|:)\s+(.+)$/i);
  if (smsMatch) {
    const target = smsMatch[1].trim();
    const body = smsMatch[2].trim();
    if (!bridge?.sendSms) {
      return { handled: true, reply: 'Sending SMS requires the Android APK with SMS permission.' };
    }
    return {
      handled: true,
      reply: formatMessageApprovalPrompt('SMS', target, body, getStoredHonorific()),
      pendingMessageApproval: {
        id: `sms-${Date.now()}`,
        app: 'SMS',
        recipient: target,
        message: body,
        type: 'sms',
      },
    };
  }

  // 7. Read SMS inbox (English + Tamil/Tanglish)
  if (
    lower.includes('read sms') ||
    lower.includes('check sms') ||
    lower.includes('sms read pannu') ||
    lower.includes('check texts') ||
    lower.includes('read texts')
  ) {
    if (!bridge?.getRecentSms) {
      return {
        handled: true,
        reply: lower.includes('pannu')
          ? `SMS inbox read panna Android APK use pannunga, ${getStoredHonorific()}.`
          : 'Reading your SMS inbox runs natively inside the Android APK.',
      };
    }
    const sms = safeParseJson<SmsMessage[]>(bridge.getRecentSms(5), []);
    if (sms.length === 0) return { handled: true, reply: 'No recent SMS messages found (check READ_SMS permission).' };
    const summary = sms.map((m) => `${m.sender}: ${m.body.slice(0, 70)}`).join(' | ');
    return { handled: true, reply: `Latest SMS messages: ${summary}` };
  }

  // 8. Phone calls (answer/reject direct, outgoing call requires confirmation)
  if (lower === 'answer call' || lower === 'accept call' || lower === 'pick up call') {
    if (!bridge?.controlCall) return { handled: true, reply: 'Call control requires the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.controlCall('answer'), 'Could not answer call.').message };
  }
  if (lower === 'reject call' || lower === 'end call' || lower === 'hang up') {
    if (!bridge?.controlCall) return { handled: true, reply: 'Call control requires the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.controlCall('reject'), 'Could not end call.').message };
  }
  // 8b. Delayed / Scheduled phone calls ("call [Name] after [N] minutes" / "call [Name] in [N] mins")
  const delayedCallMatch = input.match(
    /^(?:please\s+|hey\s+sachu[\s,]+|sachu[\s,]+)?(?:call|dial|ring)\s+(?:to\s+)?(.+?)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|min)\s*[.!?]*$/i
  );
  if (delayedCallMatch) {
    const contactQuery = delayedCallMatch[1].trim().replace(/^["']|["']$/g, '');
    const delayMinutes = Number(delayedCallMatch[2]);
    if (contactQuery && Number.isFinite(delayMinutes) && delayMinutes > 0) {
      const delayMs = Math.max(1000, Math.round(delayMinutes * 60_000));
      const scheduledAt = new Date(Date.now() + delayMs);
      const scheduledTimeLabel = scheduledAt.toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
      const minuteText = delayMinutes === 1 ? '1 minute' : `${delayMinutes} minutes`;

      if (!bridge?.resolveContactByName || !bridge?.scheduleNativeCall) {
        return {
          handled: true,
          reply: `Scheduling a call to ${contactQuery} in ${minuteText} requires the Android APK with CALL_PHONE and READ_CONTACTS permissions.`,
        };
      }

      const resolved = safeParseJson<{
        ok?: boolean;
        ambiguous?: boolean;
        message?: string;
        match?: ContactCandidateItem;
        candidates?: ContactCandidateItem[];
      }>(bridge.resolveContactByName(contactQuery), {
        ok: false,
        message: `Could not resolve contact "${contactQuery}".`,
      });

      if (!resolved.ok || !resolved.candidates || resolved.candidates.length === 0) {
        return {
          handled: true,
          reply: resolved.message || `Could not find a matching contact for "${contactQuery}".`,
        };
      }

      if (resolved.ambiguous && resolved.candidates.length > 1) {
        const namesList = resolved.candidates.map((c) => c.name).join(' or ');
        return {
          handled: true,
          reply: `Multiple contacts matched "${contactQuery}". Please pick who to call in ${minuteText}: ${namesList}.`,
          pendingConfirmation: {
            id: `call-disambig-${Date.now()}`,
            kind: 'call_disambiguation',
            title: 'Select Contact to Schedule',
            description: `Multiple contacts matched "${contactQuery}". Choose one to schedule in ${minuteText} (at ${scheduledTimeLabel}).`,
            confirmLabel: 'SELECT',
            candidates: resolved.candidates,
            payload: {
              isDelayed: 'true',
              delayMinutes: String(delayMinutes),
              delayMs: String(delayMs),
              scheduledTimeLabel,
              minuteText,
            },
          },
        };
      }

      const match = resolved.match ?? resolved.candidates[0];
      saveSessionEntities({ lastContactName: match.name });
      return {
        handled: true,
        reply: `Schedule a call to ${match.name} (${match.formattedNumber}) in ${minuteText}, at ${scheduledTimeLabel}? Tap Grant & Schedule or say granted.`,
        pendingConfirmation: {
          id: `sched-call-${Date.now()}`,
          kind: 'schedule_call',
          title: 'Grant & Schedule Call',
          description: `Contact: ${match.name} (${match.formattedNumber}) · In ${minuteText} (at ${scheduledTimeLabel})`,
          confirmLabel: 'Grant & Schedule',
          payload: {
            contactName: match.name,
            phoneNumber: match.number,
            formattedNumber: match.formattedNumber,
            delayMinutes: String(delayMinutes),
            delayMs: String(delayMs),
            minuteText,
            scheduledTimeLabel,
          },
        },
      };
    }
  }

  const parsedCall = parseCallAndRelayCommand(input, getStoredHonorific());
  if (parsedCall) {
    saveSessionEntities({ lastContactName: parsedCall.contactName });
    if (parsedCall.isRelay && parsedCall.spokenMessage) {
      return {
        handled: true,
        relayPlan: buildCallRelayActionPlan(parsedCall, getStoredHonorific()),
      };
    }
    const target = parsedCall.contactName;
    if (!bridge?.callContact) {
      return { handled: true, reply: `Calling ${target} requires the Android APK with CALL_PHONE permission.` };
    }

    const isDirectDigits = /\d/.test(target) && !/[a-zA-Z\u0B80-\u0BFF]/.test(target);
    if (!isDirectDigits && bridge.resolveContactByName) {
      const resolved = safeParseJson<{
        ok?: boolean;
        ambiguous?: boolean;
        message?: string;
        match?: ContactCandidateItem;
        candidates?: ContactCandidateItem[];
      }>(bridge.resolveContactByName(target), { ok: false });

      if (!resolved.ok || !resolved.candidates || resolved.candidates.length === 0) {
        return {
          handled: true,
          reply: resolved.message || `Could not find a matching contact for "${target}".`,
        };
      }

      if (resolved.ambiguous && resolved.candidates.length > 1) {
        const namesList = resolved.candidates.map((c) => c.name).join(' or ');
        return {
          handled: true,
          reply: `Multiple contacts matched "${target}". Choose one: ${namesList}.`,
          pendingConfirmation: {
            id: `call-disambig-${Date.now()}`,
            kind: 'call_disambiguation',
            title: 'Which Contact Should I Call?',
            description: `Multiple contacts matched "${target}". Tap the right person to dial.`,
            confirmLabel: 'CALL NOW',
            candidates: resolved.candidates,
            payload: { isDelayed: 'false' },
          },
        };
      }

      const match = resolved.match ?? resolved.candidates[0];
      saveSessionEntities({ lastContactName: match.name });
      return {
        handled: true,
        reply: `Confirm outgoing call to ${match.name} (${match.formattedNumber}).`,
        pendingConfirmation: {
          id: `call-${Date.now()}`,
          kind: 'call_contact',
          title: 'Confirm Phone Call',
          description: `Call ${match.name} (${match.formattedNumber})?`,
          confirmLabel: 'CALL NOW',
          payload: {
            target: match.number,
            contactName: match.name,
            formattedNumber: match.formattedNumber,
          },
        },
      };
    }

    return {
      handled: true,
      reply: `Confirm outgoing call to ${target}.`,
      pendingConfirmation: {
        id: `call-${Date.now()}`,
        kind: 'call_contact',
        title: 'Confirm Phone Call',
        description: `Place a call to ${target}?`,
        confirmLabel: 'CALL NOW',
        payload: { target },
      },
    };
  }

  // 9. Storage scan & junk/duplicate/APK cleanup (English + Tamil/Tanglish)
  if (
    lower.includes('scan storage') ||
    lower.includes('storage scan pannu') ||
    lower.includes('scan junk') ||
    lower.includes('junk clean pannu') ||
    lower.includes('find junk') ||
    lower.includes('clean junk') ||
    lower.includes('old apk') ||
    lower.includes('duplicate files') ||
    lower.includes('large files')
  ) {
    if (!bridge?.scanUnwantedFiles) {
      return { handled: true, reply: 'Storage scanning for junk, duplicates, APKs, and large files runs inside the Android APK.' };
    }
    const files = safeParseJson<UnwantedFileItem[]>(bridge.scanUnwantedFiles(), []);
    if (files.length === 0) {
      return { handled: true, reply: 'No junk, duplicate, old APK, or large files (>50 MB) were found.' };
    }
    const totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
    const defaultSelected = files.filter((f) => f.category !== 'large').map((f) => f.path);
    return {
      handled: true,
      reply: `Found ${files.length} candidate file${files.length === 1 ? '' : 's'} totaling ${formatBytes(totalBytes)}. Review and confirm which items to delete.`,
      pendingConfirmation: {
        id: `del-${Date.now()}`,
        kind: 'delete_files',
        title: 'Confirm File Deletion',
        description: 'Select the files you want removed permanently from device storage.',
        confirmLabel: 'DELETE SELECTED',
        files: files.slice(0, 12),
        selectedPaths: defaultSelected.slice(0, 12),
        payload: {},
      },
    };
  }

  // 10. Installed apps list / launch / uninstall
  if (lower.includes('list apps') || lower.includes('installed apps')) {
    if (!bridge?.getInstalledApps) return { handled: true, reply: 'App management runs natively inside the Android APK.' };
    const apps = safeParseJson<InstalledAppItem[]>(bridge.getInstalledApps(), []);
    const userApps = apps.filter((a) => !a.isSystem);
    const sample = (userApps.length > 0 ? userApps : apps).slice(0, 12).map((a) => a.name).join(', ');
    return {
      handled: true,
      reply: `Found ${apps.length} launchable apps (${userApps.length} user-installed). Examples: ${sample}.`,
    };
  }

  const uninstallMatch = input.match(/^uninstall\s+(.+)$/i);
  if (uninstallMatch) {
    const query = uninstallMatch[1].trim().toLowerCase();
    if (!bridge?.getInstalledApps || !bridge.uninstallApp) {
      return { handled: true, reply: 'App uninstallation runs natively inside the Android APK.' };
    }
    const apps = safeParseJson<InstalledAppItem[]>(bridge.getInstalledApps(), []);
    const match = apps.find((a) => a.name.toLowerCase().includes(query) || a.packageName.toLowerCase() === query);
    if (!match) return { handled: true, reply: `Could not find an installed app matching "${uninstallMatch[1].trim()}".` };
    return {
      handled: true,
      reply: `Confirm uninstalling ${match.name}.`,
      pendingConfirmation: {
        id: `uninst-${Date.now()}`,
        kind: 'uninstall_app',
        title: 'Confirm App Uninstall',
        description: `Launch Android uninstall prompt for ${match.name} (${match.packageName})?`,
        confirmLabel: 'UNINSTALL',
        payload: { name: match.name, packageName: match.packageName },
      },
    };
  }

  const isMultiStepOpen =
    input.includes(',') ||
    /\b(and|then|search|find|play|skip|forward|rewind|seek|scroll|click|tap|type|delete|remove|camera|selfie|photo|picture|pic|snap|capture|shutter|flip|send|voice|audio|say|saying|tell|speak)\b/i.test(
      input
    );
  const openMatch = !isMultiStepOpen ? input.match(/^(?:open|launch)\s+(.+)$/i) : null;
  if (openMatch && !lower.includes('notifications') && !lower.includes('wifi') && !lower.includes('bluetooth')) {
    const query = openMatch[1].trim().toLowerCase();
    const knownPkg = LOCAL_APP_PACKAGES[query];
    if (bridge?.launchApp) {
      if (bridge.isDeviceLocked?.()) {
        return { handled: true, reply: 'LOCKED: Please unlock your device first.' };
      }
      if (bridge.getInstalledApps) {
        const apps = safeParseJson<InstalledAppItem[]>(bridge.getInstalledApps(), []);
        const match = apps.find((a) => a.name.toLowerCase().includes(query));
        if (match) {
          const ok = bridge.launchApp(match.packageName);
          return { handled: true, reply: ok ? `Opening ${match.name}.` : `Unable to open ${match.name}.` };
        }
      }
      if (knownPkg) {
        const ok = bridge.launchApp(knownPkg.packageName);
        return { handled: true, reply: ok ? `Opening ${knownPkg.appName}.` : `Unable to open ${knownPkg.appName}.` };
      }
    } else if (knownPkg) {
      return { handled: true, reply: `Opening ${knownPkg.appName} runs natively inside the Android APK.` };
    }
  }

  // 11. Hardware & System Controls (English + Tamil/Tanglish)
  const brightnessMatch =
    lower.match(/brightness\s+(?:to\s+)?(\d{1,3})/) ||
    lower.match(/brightness\s+(\d{1,3})\s*(?:vai|set pannu)?/);
  if (brightnessMatch) {
    const val = Math.min(100, Math.max(0, Number(brightnessMatch[1])));
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Brightness control runs inside the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.setSystemSetting('brightness', String(val)), 'Brightness update failed.').message };
  }

  const volMatch = lower.match(/(ring|alarm|media)?\s*volume\s+(?:to\s+)?(\d{1,3})/);
  if (volMatch) {
    const kind = volMatch[1] === 'ring' ? 'volume_ring' : volMatch[1] === 'alarm' ? 'volume_alarm' : 'volume_media';
    const val = Math.min(100, Math.max(0, Number(volMatch[2])));
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Volume slider control runs inside the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.setSystemSetting(kind, String(val)), 'Volume update failed.').message };
  }

  if (lower.includes('dnd') || lower.includes('do not disturb')) {
    const enable = !lower.includes('off') && !lower.includes('disable') && !lower.includes('stop');
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Do Not Disturb control runs inside the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.setSystemSetting('dnd', enable ? 'on' : 'off'), 'DND toggle failed.').message };
  }

  if (
    lower.includes('flashlight') ||
    lower.includes('torch') ||
    lower.includes('light podu') ||
    lower.includes('light off pannu') ||
    lower.includes('light on pannu')
  ) {
    const enable = !lower.includes('off') && !lower.includes('disable') && !lower.includes('aanaichidu');
    if (!bridge?.setSystemSetting) {
      return {
        handled: true,
        reply: lower.includes('pannu') || lower.includes('podu')
          ? `Flashlight ${enable ? 'on' : 'off'} panna Android APK la run pannunga, ${getStoredHonorific()}.`
          : 'Flashlight control runs inside the Android APK.',
      };
    }
    const res = parseActionStatus(bridge.setSystemSetting('flashlight', enable ? 'on' : 'off'), 'Flashlight toggle failed.');
    if (res.ok && (lower.includes('pannu') || lower.includes('podu'))) {
      return { handled: true, reply: `Flashlight ${enable ? 'on' : 'off'} panniten, ${getStoredHonorific()}.` };
    }
    return { handled: true, reply: res.message };
  }

  if (lower.includes('wi-fi') || lower.includes('wifi')) {
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Opening the Wi-Fi panel runs inside the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.setSystemSetting('wifi_panel', 'open'), 'Unable to open Wi-Fi panel.').message };
  }

  if (lower.includes('bluetooth')) {
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Opening Bluetooth settings runs inside the Android APK.' };
    return { handled: true, reply: parseActionStatus(bridge.setSystemSetting('bluetooth_panel', 'open'), 'Unable to open Bluetooth settings.').message };
  }

  // 12. Accessibility Global Navigation & Scroll Pilot
  const globalActions: Array<[RegExp, string, string]> = [
    [/^(?:go home|home screen)$/, 'home', 'Navigating home.'],
    [/^(?:go back|press back)$/, 'back', 'Going back.'],
    [/^(?:recents|recent apps)$/, 'recents', 'Opening recent apps.'],
    [/^(?:open notifications|pull down notifications)$/, 'notifications', 'Opening notifications shade.'],
    [/^(?:quick settings|open quick settings)$/, 'quick_settings', 'Opening quick settings.'],
  ];
  for (const [pattern, action, msg] of globalActions) {
    if (pattern.test(lower)) {
      if (!bridge?.performSystemAction) {
        return { handled: true, reply: 'Global navigation actions require the Android APK Accessibility service.' };
      }
      const ok = bridge.performSystemAction(action);
      return { handled: true, reply: ok ? msg : 'Enable Sachu AI in Accessibility settings first.' };
    }
  }

  if (lower === 'scroll down' || lower === 'scroll up') {
    if (!bridge?.runPilotAction) {
      return { handled: true, reply: 'UI scrolling automation requires the Android APK Accessibility pilot.' };
    }
    const dir = lower.endsWith('up') ? 'up' : 'down';
    const raw = bridge.runPilotAction(JSON.stringify({ type: 'scroll', direction: dir }));
    const parsed = safeParseJson<{ ok?: boolean; error?: string; results?: Array<{ message?: string }> }>(raw, {});
    return {
      handled: true,
      reply: parsed.results?.[0]?.message || parsed.error || (parsed.ok ? `Scrolled ${dir}.` : `Unable to scroll ${dir}.`),
    };
  }

  // 12b. Multi-step App Open + Search + Click Nth + Seek (100% local deterministic execution)
  const localAppSearchPlan = parseLocalAppSearchPlan(input);
  if (localAppSearchPlan) {
    return {
      handled: true,
      relayPlan: localAppSearchPlan,
    };
  }

  // 13. Not a direct local command — pass to Gemini/OpenRouter with session entity memory + optional live device telemetry
  const snippets: string[] = [formatSessionEntitiesContext()];
  const memory = loadSessionEntities();
  if (memory.lastRestaurantName && lower.includes('distance')) {
    snippets.push(`Remember to explicitly state "${memory.lastRestaurantName}" along with the distance.`);
  }
  if (bridge && (lower.includes('calendar') || lower.includes('schedule') || lower.includes('battery'))) {
    if (bridge.getDeviceStatusJson) {
      snippets.push(`DeviceStatus=${bridge.getDeviceStatusJson()}`);
    }
    if (bridge.getUpcomingEventsJson) {
      snippets.push(`UpcomingEvents=${bridge.getUpcomingEventsJson(3)}`);
    }
  }
  const deviceContext = snippets.join('\n');

  return { handled: false, deviceContext };
}

/**
 * Detects voice commands requesting Live Camera Vision or Notes Scanner.
 * Returns 'notes' for note-scanning commands and 'explain' for general look/scan commands.
 */
export function parseVisionScanVoiceCommand(rawInput: string): 'explain' | 'notes' | null {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  if (
    /^(?:scan\s+(?:my\s+|the\s+|these\s+)?notes?|scan\s+handwritten\s+notes?|scan\s+this\s+page|read\s+(?:my\s+|these\s+)?notes?|turn\s+(?:these\s+)?notes?\s+into\s+(?:a\s+)?(?:pdf|study\s+guide)|notes?\s+scanner)$/.test(
      cleaned
    ) ||
    /\b(?:scan\s+(?:my\s+|these\s+)?notes?|notes?\s+scanner)\b/.test(cleaned)
  ) {
    return 'notes';
  }

  if (
    /^(?:scan\s+this|look\s+at\s+this|open\s+(?:the\s+)?camera\s+scanner|camera\s+scanner|open\s+vision\s+scan(?:ner)?|vision\s+scan|what\s+is\s+in\s+front\s+of\s+(?:me|the\s+camera)|identify\s+this|explain\s+what\s+i'?m\s+looking\s+at)$/.test(
      cleaned
    ) ||
    /\b(?:open\s+camera\s+scanner|vision\s+scan(?:ner)?)\b/.test(cleaned)
  ) {
    return 'explain';
  }

  return null;
}

/**
 * Detects voice commands to launch Instant Interactive Quiz Mode.
 * Returns `{ topic }` when a specific topic is named, or `{}` when quizzing on the last explanation/notes.
 */
export function parseQuizVoiceCommand(rawInput: string): { topic?: string } | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  if (
    /^(?:quiz\s+me|test\s+me|start\s+(?:a\s+)?quiz|give\s+me\s+(?:a\s+)?quiz|take\s+(?:a\s+)?quiz|quiz\s+me\s+on\s+(?:this|that|it|these\s+notes?|my\s+notes?|the\s+last\s+(?:answer|topic|explanation))|test\s+me\s+on\s+(?:this|that|it|these\s+notes?|my\s+notes?|the\s+last\s+(?:answer|topic|explanation)))$/.test(
      lower
    )
  ) {
    return {};
  }

  const topicMatch = cleaned.match(
    /^(?:quiz\s+me|test\s+me|start\s+(?:a\s+)?quiz|give\s+me\s+(?:a\s+)?quiz|make\s+(?:a\s+)?quiz)\s+(?:on|about|for)\s+(.+)$/i
  );
  if (topicMatch?.[1]) {
    const topic = topicMatch[1].trim();
    if (/^(?:this|that|it|these\s+notes?|my\s+notes?)$/i.test(topic)) {
      return {};
    }
    return { topic: topic.slice(0, 90) };
  }

  return null;
}

export function isQuizStopCommand(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:stop|end|exit|quit|cancel|close)\s+(?:the\s+)?quiz$/.test(cleaned);
}

/**
 * Matches a spoken quiz answer ("Option A", "B", "answer C", "second", or the option text itself)
 * to option index 0..3.
 */
export function parseSpokenQuizAnswer(
  rawInput: string,
  options: readonly string[]
): number | null {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:it'?s|i\s+think|my\s+answer\s+is|the\s+answer\s+is|answer\s+is|choose|pick|select|go\s+with)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  const letterMatch = cleaned.match(/^(?:option|choice|letter|answer)?\s*([abcd])$/);
  if (letterMatch) {
    return letterMatch[1].charCodeAt(0) - 'a'.charCodeAt(0);
  }

  // Common STT homophones for standalone letters
  const homophones: Record<string, number> = {
    ay: 0,
    eh: 0,
    alpha: 0,
    first: 0,
    '1': 0,
    one: 0,
    'option 1': 0,
    'option one': 0,
    'number 1': 0,
    'number one': 0,
    bee: 1,
    be: 1,
    bravo: 1,
    second: 1,
    '2': 1,
    two: 1,
    'option 2': 1,
    'option two': 1,
    'number 2': 1,
    'number two': 1,
    see: 2,
    sea: 2,
    charlie: 2,
    third: 2,
    '3': 2,
    three: 2,
    'option 3': 2,
    'option three': 2,
    'number 3': 2,
    'number three': 2,
    dee: 3,
    delta: 3,
    fourth: 3,
    '4': 3,
    four: 3,
    'option 4': 3,
    'option four': 3,
    'number 4': 3,
    'number four': 3,
  };
  if (cleaned in homophones) {
    return homophones[cleaned];
  }

  // Fallback: match spoken option text directly (exact / substring / token overlap)
  const spokenTokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  let bestIdx: number | null = null;
  let bestScore = 0;

  options.forEach((opt, idx) => {
    const normOpt = opt.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    const normSpoken = cleaned.replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    if (!normOpt || !normSpoken) return;
    if (normSpoken === normOpt) {
      bestIdx = idx;
      bestScore = 10;
      return;
    }
    if (normSpoken.length >= 3 && (normOpt.includes(normSpoken) || normSpoken.includes(normOpt))) {
      const score = 3 + Math.min(normSpoken.length, normOpt.length) / Math.max(normOpt.length, 1);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
      return;
    }
    const optTokens = new Set(normOpt.split(/\s+/).filter((t) => t.length >= 2));
    if (optTokens.size === 0 || spokenTokens.length === 0) return;
    const overlap = spokenTokens.filter((t) => optTokens.has(t)).length;
    const ratio = overlap / optTokens.size;
    if (overlap >= 1 && ratio >= 0.5 && ratio > bestScore) {
      bestScore = ratio;
      bestIdx = idx;
    }
  });

  return bestScore >= 0.5 ? bestIdx : null;
}

function cleanStopName(raw: string): string {
  return raw
    .trim()
    .replace(/\b(?:find|search|show|get|book|by|in|on|via)?\s*(?:bus|train)s?\b.*$/i, '')
    .replace(/\b(?:today|tomorrow|now|please|right now|asap|any)\b.*$/i, '')
    .replace(/[,:;.\s!?-]+$/, '')
    .trim();
}

export function parseFoodDiscoveryIntent(rawInput: string): string | null {
  const cleaned = rawInput
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  if (/\b(?:recipe|how\s+to\s+cook|how\s+to\s+make|ingredients|calories|nutrition)\b/i.test(cleaned)) {
    return null;
  }

  if (
    /^(?:i'?m\s+hungry|im\s+hungry|hungry|food\s+near\s+me|find\s+food(?:\s+nearby)?|restaurants?\s+near\s+me|where\s+to\s+eat)$/.test(
      cleaned
    )
  ) {
    return 'biryani / meals / popular food';
  }

  // Matches "order biryani", "order some pizza", "find biryani nearby", "buy food"
  const orderFoodMatch = cleaned.match(
    /^(?:order|buy|get|find|search|show)\s+(?:me\s+)?(?:some\s+|good\s+)?(.+?)(?:\s+(?:from|on|via)\s+(?:swiggy|zomato))?(?:\s+(?:nearby|near\s+me|around\s+here|close\s+by))?$/i
  );
  if (orderFoodMatch?.[1]) {
    const item = orderFoodMatch[1].trim();
    if (
      /\b(biryani|briyani|pizza|burger|dosa|idli|vada|food|meal|meals|lunch|dinner|breakfast|noodles|rice|chicken|mutton|paneer|curry|thali|sandwich|shawarma|tandoori|snack|cake|coffee|tea)\b/i.test(
        item
      )
    ) {
      return item;
    }
  }

  const match = cleaned.match(
    /^(?:find|search|show|get)\s+(?:me\s+)?(?:some\s+|good\s+)?(.+?)\s+(?:nearby|near\s+me|around\s+here|close\s+by)$/i
  );
  if (match?.[1]) {
    return match[1].trim();
  }

  const match2 = cleaned.match(
    /^(?:find|search|show|get)\s+(?:me\s+)?(.+?)\s+(?:restaurants?|food|eating\s+spot|hotel)s?\b/i
  );
  if (match2?.[1]) {
    return match2[1].trim();
  }

  if (/\b(?:hungry|food|biryani|restaurant|cafe|tiffin|meals|pizza|burger)\b/.test(cleaned)) {
    return cleaned;
  }

  return null;
}

export function parseBusDiscoveryIntent(rawInput: string): { origin: string; destination: string } | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // Pattern 1: "I want to go [from] X to Y [find] bus" / "going [from] X to Y by bus"
  const travelPattern = cleaned.match(
    /\b(?:want\s+to\s+go|going|travel|reach|traveling)\s+(?:from\s+)?(.+?)\s+to\s+(.+?)(?:\s+(?:find|by|in|on|via)?\s*bus\b.*|\s+bus\b.*|$)/i
  );
  if (travelPattern?.[1] && travelPattern?.[2]) {
    const origin = cleanStopName(travelPattern[1]);
    const destination = cleanStopName(travelPattern[2]);
    if (origin && destination) {
      return { origin, destination };
    }
  }

  // Pattern 2: "find/search/show/get/book bus [from] X to Y"
  const match = cleaned.match(
    /^(?:find|search|show|get|book|check|view)\s+(?:me\s+)?(?:a\s+)?bus(?:es)?\s+(?:from\s+)?(.+?)\s+to\s+(.+)$/i
  );
  if (match?.[1] && match?.[2]) {
    const origin = cleanStopName(match[1]);
    const destination = cleanStopName(match[2]);
    if (origin && destination) {
      return { origin, destination };
    }
  }

  // Pattern 3: "bus [from] X to Y"
  const matchShort = cleaned.match(/^bus(?:es)?\s+(?:from\s+)?(.+?)\s+to\s+(.+)$/i);
  if (matchShort?.[1] && matchShort?.[2]) {
    const origin = cleanStopName(matchShort[1]);
    const destination = cleanStopName(matchShort[2]);
    if (origin && destination) {
      return { origin, destination };
    }
  }

  // Pattern 4: "X to Y bus" / "find X to Y bus"
  const matchTrailing = cleaned.match(
    /^(?:find|search|show|get|book)?\s*(.+?)\s+to\s+(.+?)\s+bus(?:es)?\b.*$/i
  );
  if (matchTrailing?.[1] && matchTrailing?.[2]) {
    const origin = cleanStopName(matchTrailing[1]);
    const destination = cleanStopName(matchTrailing[2]);
    if (origin && destination) {
      return { origin, destination };
    }
  }

  // Pattern 5: Destination-only "find bus to Y" / "bus to Y"
  const matchToOnly = cleaned.match(
    /^(?:find|search|show|get|book|check|view|need|want)?\s*(?:me\s+)?(?:a\s+)?bus(?:es)?\s+(?:to|for)\s+(.+)$/i
  );
  if (matchToOnly?.[1]) {
    const destination = cleanStopName(matchToOnly[1]);
    if (destination) {
      return { origin: '', destination };
    }
  }

  // Pattern 6: Generic "find bus" / "book bus" / "bus"
  if (
    /^(?:find|search|show|get|book|check|view|need|want)\s+(?:me\s+)?(?:a\s+)?bus(?:es)?$/i.test(cleaned) ||
    /^bus(?:es)?$/i.test(cleaned)
  ) {
    return { origin: '', destination: '' };
  }

  return null;
}

export function parseTrainDiscoveryIntent(rawInput: string): { originStation: string; destinationStation: string } | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // Pattern 1: "I want to go [from] X to Y [find] train" / "going [from] X to Y by train"
  const travelPattern = cleaned.match(
    /\b(?:want\s+to\s+go|going|travel|reach|traveling)\s+(?:from\s+)?(.+?)\s+to\s+(.+?)(?:\s+(?:find|by|in|on|via)?\s*train\b.*|\s+train\b.*|$)/i
  );
  if (travelPattern?.[1] && travelPattern?.[2]) {
    const originStation = cleanStopName(travelPattern[1]);
    const destinationStation = cleanStopName(travelPattern[2]);
    if (originStation && destinationStation) {
      return { originStation, destinationStation };
    }
  }

  // Pattern 2: "find/search/show/get/book train [from] X to Y"
  const match = cleaned.match(
    /^(?:find|search|show|get|book|check|view)\s+(?:me\s+)?(?:a\s+)?train(?:s)?\s+(?:from\s+)?(.+?)\s+to\s+(.+)$/i
  );
  if (match?.[1] && match?.[2]) {
    const originStation = cleanStopName(match[1]);
    const destinationStation = cleanStopName(match[2]);
    if (originStation && destinationStation) {
      return { originStation, destinationStation };
    }
  }

  // Pattern 3: "train [from] X to Y"
  const matchShort = cleaned.match(/^train(?:s)?\s+(?:from\s+)?(.+?)\s+to\s+(.+)$/i);
  if (matchShort?.[1] && matchShort?.[2]) {
    const originStation = cleanStopName(matchShort[1]);
    const destinationStation = cleanStopName(matchShort[2]);
    if (originStation && destinationStation) {
      return { originStation, destinationStation };
    }
  }

  // Pattern 4: "X to Y train"
  const matchTrailing = cleaned.match(
    /^(?:find|search|show|get|book)?\s*(.+?)\s+to\s+(.+?)\s+train(?:s)?\b.*$/i
  );
  if (matchTrailing?.[1] && matchTrailing?.[2]) {
    const originStation = cleanStopName(matchTrailing[1]);
    const destinationStation = cleanStopName(matchTrailing[2]);
    if (originStation && destinationStation) {
      return { originStation, destinationStation };
    }
  }

  return null;
}


