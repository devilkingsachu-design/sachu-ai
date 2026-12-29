import { getStoredHonorific } from '../config/branding';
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
import { formatHonorificLabel } from '../config/branding';
import type {
  ActionPlan,
  CalendarEventItem,
  DeviceStatus,
  InstalledAppItem,
  NotificationItem,
  PendingConfirmation,
  RoutineMode,
  SmsMessage,
  UnwantedFileItem,
} from '../types/assistant';

export interface AgentRouteResult {
  handled: boolean;
  reply?: string;
  honorificChanged?: 'sir' | "ma'am";
  relayPlan?: ActionPlan;
  pendingConfirmation?: PendingConfirmation;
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
  /** Optional extra context to feed into the LLM if the user asked an open-ended question referencing device data. */
  deviceContext?: string;
}

export interface RouteCommandOptions {
  hasPendingVoiceDelete?: boolean;
  hasPendingSleepAlarm?: boolean;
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

const ONGUR_COORDS = {
  lat: 12.226,
  lon: 79.882,
  label: 'Ongur, Tamil Nadu',
};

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

async function fetchOngurWeatherSummary(): Promise<string> {
  if (!isDeviceOnline()) return '';
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${ONGUR_COORDS.lat}&longitude=${ONGUR_COORDS.lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!response.ok) return '';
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
    if (typeof temp !== 'number') return '';
    const cond = typeof code === 'number' ? weatherCodeToText(code) : 'steady conditions';
    const humText = typeof humidity === 'number' ? `, humidity ${Math.round(humidity)} percent` : '';
    return `In ${ONGUR_COORDS.label}: ${Math.round(temp)} degrees Celsius, ${cond}${humText}.`;
  } catch {
    return '';
  }
}

/**
 * Generates a sharp ~15-second Ultron-style spoken status & morning briefing combining
 * current time/date, battery, charging, Wi-Fi/5G network telemetry, unread priority
 * notifications, and live weather for Ongur, Tamil Nadu.
 */
export async function buildDailyBriefing(): Promise<string> {
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;
  const now = new Date();
  const hour = now.getHours();
  const label = formatHonorificLabel(getStoredHonorific());
  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dateStr = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const opening =
    hour < 12
      ? `Morning status, ${label}.`
      : hour < 18
        ? `Status report, ${label}.`
        : `Evening briefing, ${label}.`;

  const parts: string[] = [`${opening} It is ${timeStr}, ${dateStr}.`];

  const weatherPromise = fetchOngurWeatherSummary();

  // Battery, charging & network telemetry
  let priorityCountFromStatus = -1;
  if (bridge?.getDeviceStatusJson) {
    const status = safeParseJson<DeviceStatus>(bridge.getDeviceStatusJson(), {
      batteryPct: -1,
      charging: false,
    });
    if (typeof status.unreadPriorityCount === 'number') {
      priorityCountFromStatus = status.unreadPriorityCount;
    }
    const telemetryBits: string[] = [];
    if (status.batteryPct >= 0) {
      telemetryBits.push(`Power at ${status.batteryPct} percent${status.charging ? ', charging' : ''}`);
    }
    if (status.networkType) {
      telemetryBits.push(`network on ${status.networkType}`);
    }
    if (telemetryBits.length > 0) {
      parts.push(`${telemetryBits.join(', ')}.`);
    }
  } else {
    const webBattery = await getBrowserBatterySummary();
    if (webBattery) {
      parts.push(webBattery);
    } else {
      parts.push(`Network ${isDeviceOnline() ? 'online' : 'offline'}.`);
    }
  }

  // Live weather in Ongur, Tamil Nadu
  const weather = await weatherPromise;
  if (weather) {
    parts.push(weather);
  }

  // Unread priority notifications
  if (bridge?.getRecentNotifications) {
    const items = safeParseJson<NotificationItem[]>(bridge.getRecentNotifications(), []);
    const priorityItems = items.filter((n) => {
      const cat = (n.category || '').toLowerCase();
      const pkg = (n.packageName || '').toLowerCase();
      return (
        cat === 'msg' ||
        cat === 'email' ||
        cat === 'call' ||
        pkg.includes('whatsapp') ||
        pkg.includes('telegram') ||
        pkg.includes('gm') ||
        pkg.includes('messaging')
      );
    });
    const count =
      priorityCountFromStatus >= 0
        ? priorityCountFromStatus
        : priorityItems.length;
    if (count > 0 && priorityItems.length > 0) {
      const top = priorityItems[0];
      parts.push(
        `${count} priority alert${count === 1 ? '' : 's'} waiting; latest from ${top.title || top.app} on ${top.app}.`
      );
    } else if (items.length > 0) {
      parts.push(`${items.length} notification${items.length === 1 ? '' : 's'} queued, none critical.`);
    } else {
      parts.push('Zero priority alerts.');
    }
  }

  // Next calendar event (kept ultra-brief for 15-second pacing)
  if (bridge?.getUpcomingEventsJson) {
    const events = safeParseJson<CalendarEventItem[]>(bridge.getUpcomingEventsJson(1), []);
    if (events.length > 0) {
      const ev = events[0];
      const evTime = new Date(ev.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      parts.push(`Next up: ${ev.title} at ${evTime}.`);
    }
  }

  parts.push('All systems nominal.');
  return parts.join(' ');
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
      return res.message;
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
      if (bridge?.setMorningAlarm) {
        bridge.setMorningAlarm(alarm.hour, alarm.minute, 'Sachu Morning Alarm');
      } else if (bridge?.setSystemSetting) {
        bridge.setSystemSetting('alarm', alarm.formatted);
      }
      return {
        handled: true,
        clearedSleepAlarmConfirm: true,
        routineMode: 'sleep',
        triggerSleepWindDown: true,
        reply: `Alarm queued for ${alarm.formatted}, ${label}. Initiating sleep wind-down.`,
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
        reply: buildMemoryLoggedReply(honorific),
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

  // 0a1c. Instant Screen Vision (ANALYZE_CURRENT_SCREEN)
  if (
    /\b(analyze my screen|analyse my screen|what'?s on my screen|what is on my screen|read my screen|scan my screen|summarize this|summarise this|summarize my screen|help me reply to this|draft a reply to this)\b/i.test(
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

  // 0a2. Synthesized WhatsApp Voice Note ("send a voice message to [Contact] saying ...", "tell [Contact] on WhatsApp ...")
  const parsedVoiceNote = parseWhatsAppVoiceNoteCommand(input, getStoredHonorific());
  if (parsedVoiceNote) {
    saveSessionEntities({ lastContactName: parsedVoiceNote.contactName });
    return {
      handled: true,
      relayPlan: buildWhatsAppVoiceNotePlan(parsedVoiceNote, getStoredHonorific()),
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

  // 0a4. Autonomous Food & Shopping Order Agent (Swiggy, Zomato, Amazon, Flipkart)
  const parsedOrder = parseOrderCommand(input);
  if (parsedOrder) {
    saveSessionEntities({ lastItemQuery: parsedOrder.itemQuery });
    return {
      handled: true,
      relayPlan: buildOrderActionPlan(parsedOrder, getStoredHonorific()),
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
    lower.includes('briefing sollunga') ||
    lower.includes('briefing sollu')
  ) {
    const reply = await buildDailyBriefing();
    return { handled: true, reply };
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

  // 4. Reply to recent notification (WhatsApp / Gmail / Telegram / SMS)
  const replyMatch = input.match(/^reply to\s+(.+?)\s+(?:saying|with|:)\s+(.+)$/i);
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
    if (!found) {
      return {
        handled: true,
        reply: `No replyable notification found matching "${targetName}". Enable Notification Listener and check recent messages.`,
      };
    }
    return {
      handled: true,
      reply: `Ready to reply to ${found.title || found.app} on ${found.app}. Please confirm below.`,
      pendingConfirmation: {
        id: `reply-${Date.now()}`,
        kind: 'reply_notification',
        title: `Reply via ${found.app}`,
        description: `To ${found.title || found.app}: "${replyBody}"`,
        confirmLabel: 'SEND REPLY',
        payload: { key: found.key, body: replyBody },
      },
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
      reply: `Prepared SMS to ${target}. Please confirm before sending.`,
      pendingConfirmation: {
        id: `sms-${Date.now()}`,
        kind: 'send_sms',
        title: 'Confirm SMS Dispatch',
        description: `Send to ${target}: "${body}"`,
        confirmLabel: 'SEND SMS',
        payload: { target, body },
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
    /\b(and|then|search|find|play|skip|forward|rewind|seek|scroll|click|tap|type|delete|remove|camera|selfie|photo|picture|pic|snap|capture|shutter|flip|send)\b/i.test(
      input
    );
  const openMatch = !isMultiStepOpen ? input.match(/^(?:open|launch)\s+(.+)$/i) : null;
  if (openMatch && !lower.includes('notifications') && !lower.includes('wifi') && !lower.includes('bluetooth')) {
    const query = openMatch[1].trim().toLowerCase();
    if (bridge?.getInstalledApps && bridge.launchApp) {
      const apps = safeParseJson<InstalledAppItem[]>(bridge.getInstalledApps(), []);
      const match = apps.find((a) => a.name.toLowerCase().includes(query));
      if (match) {
        if (bridge.isDeviceLocked?.()) {
          return { handled: true, reply: 'LOCKED: Please unlock your device first.' };
        }
        const ok = bridge.launchApp(match.packageName);
        return { handled: true, reply: ok ? `Opening ${match.name}.` : `Unable to open ${match.name}.` };
      }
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

  const alarmMatch = lower.match(/alarm(?:\s+for|\s+at)?\s+(\d{1,2}):(\d{2})/);
  if (alarmMatch) {
    if (!bridge?.setSystemSetting) return { handled: true, reply: 'Setting device alarms runs inside the Android APK.' };
    return {
      handled: true,
      reply: parseActionStatus(
        bridge.setSystemSetting('alarm', `${alarmMatch[1]}:${alarmMatch[2]}`),
        'Unable to set alarm.'
      ).message,
    };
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
