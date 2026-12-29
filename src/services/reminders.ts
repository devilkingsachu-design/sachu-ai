import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import type { UserHonorific } from '../types/assistant';

export const REMINDERS_STORAGE_KEY = 'sachu_reminders';

export interface SmartReminderItem {
  id: string;
  kind: 'time' | 'location';
  task: string;
  createdAt: number;
  triggerAtMs?: number;
  displayTime?: string;
  placeQuery?: string;
  locationMode?: 'arrive' | 'leave';
  lat?: number;
  lng?: number;
}

export interface ParsedTimeReminder {
  kind: 'time';
  task: string;
  triggerAtMs: number;
  displayTime: string;
}

export interface ParsedLocationReminder {
  kind: 'location';
  task: string;
  placeQuery: string;
  locationMode: 'arrive' | 'leave';
}

export type ParsedSmartReminder = ParsedTimeReminder | ParsedLocationReminder;

export interface CatchUpMissedCall {
  caller: string;
  app: string;
  count: number;
  timestamp: number;
}

export interface CatchUpMessageGroup {
  sender: string;
  app: string;
  packageName?: string;
  category?: string;
  count: number;
  latestText: string;
  timestamp: number;
  canReply?: boolean;
}

export interface CatchUpSummaryPayload {
  ok?: boolean;
  listenerConnected?: boolean;
  missedCallCount: number;
  unreadMessageCount: number;
  missedCalls: CatchUpMissedCall[];
  groupedMessages: CatchUpMessageGroup[];
}

export function loadStoredReminders(): SmartReminderItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SmartReminderItem[]) : [];
  } catch {
    return [];
  }
}

export function saveStoredReminders(items: SmartReminderItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // ignore storage quota errors
  }
}

function cleanReminderTask(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:to|about|that\s+i\s+need\s+to|that)\s+/i, '')
    .replace(/[.?!]+$/g, '')
    .trim();
}

function formatClockLabel(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return 'the scheduled time';
  }
}

function computeClockTriggerMs(
  rawHour: number,
  minute: number,
  meridiem: string | undefined,
  forceTomorrow: boolean,
  nowMs: number
): number {
  let hour = rawHour;
  const mer = meridiem?.toLowerCase().replace(/\./g, '').trim();
  if (mer === 'pm' && hour < 12) hour += 12;
  if (mer === 'am' && hour === 12) hour = 0;

  // Heuristic if user says "at 8" without AM/PM while it is already past 8 AM
  const target = new Date(nowMs);
  target.setSeconds(0, 0);
  target.setHours(hour, minute, 0, 0);

  if (forceTomorrow) {
    target.setDate(target.getDate() + 1);
    return target.getTime();
  }

  if (!mer && target.getTime() <= nowMs && hour >= 1 && hour <= 11) {
    const pmCandidate = new Date(target.getTime());
    pmCandidate.setHours(hour + 12, minute, 0, 0);
    if (pmCandidate.getTime() > nowMs) {
      return pmCandidate.getTime();
    }
  }

  if (target.getTime() <= nowMs) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

/**
 * Parses natural time-based and location-based reminder voice/text commands:
 * - Time: "Remind me at 8 PM to call Mom", "Remind me in 20 minutes to check the stove"
 * - Location: "Remind me to buy groceries when I reach Ongur", "Remind me when I leave here to lock the door"
 */
export function parseSmartReminderCommand(
  rawInput: string,
  nowMs: number = Date.now()
): ParsedSmartReminder | null {
  const input = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .trim();
  if (!input || !/\bremind(?:er)?\b/i.test(input)) return null;

  // 1. Location-based reminders ("when I reach/arrive at/get to/near ...", "when I leave ...")
  const locClause =
    /\b(when\s+(?:i|we)\s+(?:reach|arrive(?:\s+at)?|get\s+to|enter|near|leave|exit|step\s+out\s+of)|as\s+soon\s+as\s+i\s+(?:reach|arrive\s+at|leave)|once\s+i\s+(?:reach|arrive\s+at|leave)|at\s+the\s+location)\s+(.+)$/i;

  // Pattern A: "When I reach Ongur[,] remind me to buy groceries"
  const locPrefixMatch = input.match(
    /^(?:please\s+)?(?:when\s+(?:i|we)\s+(reach|arrive(?:\s+at)?|get\s+to|enter|leave|exit)|once\s+i\s+(reach|arrive(?:\s+at)?|leave))\s+(.+?)\s*(?:,|remind\s+me(?:\s+to)?)\s+(.+)$/i
  );
  if (locPrefixMatch) {
    const verb = (locPrefixMatch[1] || locPrefixMatch[2] || '').toLowerCase();
    const placeQuery = locPrefixMatch[3].trim().replace(/[,.\s]+$/, '');
    const task = cleanReminderTask(locPrefixMatch[4]);
    if (placeQuery && task) {
      return {
        kind: 'location',
        task,
        placeQuery,
        locationMode: /leave|exit/.test(verb) ? 'leave' : 'arrive',
      };
    }
  }

  // Pattern B: "Remind me [to task] when I reach/leave [place]" OR "Remind me when I leave here [to task]"
  const strippedLead = input.replace(
    /^(?:please\s+)?(?:set\s+(?:a\s+)?)?(?:smart\s+|location\s+)?remind(?:er\s+(?:for\s+me)?|\s+me)?\s*/i,
    ''
  );
  const locInlineMatch = strippedLead.match(
    /^(.*?)\s*\b(?:when\s+(?:i|we)\s+(reach|arrive(?:\s+at)?|get\s+to|enter|near|leave|exit|step\s+out\s+of)|once\s+i\s+(reach|arrive(?:\s+at)?|leave)|near)\s+(.+)$/i
  );
  if (locInlineMatch) {
    const beforeClause = cleanReminderTask(locInlineMatch[1]);
    const verb = (locInlineMatch[2] || locInlineMatch[3] || 'reach').toLowerCase();
    const isLeave = /leave|exit|step\s+out/.test(verb);
    let afterPlace = locInlineMatch[4].trim();

    if (beforeClause) {
      return {
        kind: 'location',
        task: beforeClause,
        placeQuery: afterPlace.replace(/[.?!]+$/g, '').trim(),
        locationMode: isLeave ? 'leave' : 'arrive',
      };
    }

    // Before-clause was empty: e.g. "Remind me when I leave here to lock the door" or "Remind me when I reach Ongur"
    const splitAfter = afterPlace.match(/^(.+?)\s+(?:to|that)\s+(.+)$/i);
    if (splitAfter) {
      return {
        kind: 'location',
        placeQuery: splitAfter[1].trim().replace(/[,.\s]+$/, ''),
        task: cleanReminderTask(splitAfter[2]),
        locationMode: isLeave ? 'leave' : 'arrive',
      };
    }
    return {
      kind: 'location',
      placeQuery: afterPlace.replace(/[.?!]+$/g, '').trim(),
      task: isLeave ? `You left ${afterPlace.replace(/[.?!]+$/g, '').trim()}` : `You reached ${afterPlace.replace(/[.?!]+$/g, '').trim()}`,
      locationMode: isLeave ? 'leave' : 'arrive',
    };
  }

  // Fallback check if locClause matched anywhere else
  if (locClause.test(input)) {
    // Already checked above; continue to time parsing if not location
  }

  // 2. Relative delay time-based reminders: "in 20 minutes", "in 1 hour", "after 15 mins"
  const relPattern =
    /\b(?:in|after)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i;
  const relMatch = strippedLead.match(relPattern);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const multiplier = unit.startsWith('hour') || unit.startsWith('hr')
        ? 3_600_000
        : unit.startsWith('sec')
          ? 1_000
          : 60_000;
      const triggerAtMs = Math.round(nowMs + amount * multiplier);
      const taskCandidate = cleanReminderTask(strippedLead.replace(relPattern, ' '));
      const task = taskCandidate || 'Scheduled reminder';
      return {
        kind: 'time',
        task,
        triggerAtMs,
        displayTime: formatClockLabel(triggerAtMs),
      };
    }
  }

  // 3. Clock time reminders: "at 8 PM", "at 7:30 am", "tomorrow at 9:00", "by 6:45 pm"
  const hasTomorrow = /\btomorrow\b/i.test(strippedLead);
  const clockPattern = /\b(?:tomorrow\s+)?(?:at|by|for)?\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i;
  const clockColonPattern = /\b(?:tomorrow\s+)?(?:at|by|for)\s*(\d{1,2}):(\d{2})(?:\s*(a\.?m\.?|p\.?m\.?))?\b/i;
  const clockPlainHour = /\b(?:tomorrow\s+)?(?:at|for)\s*(\d{1,2})\b/i;

  const clockMatch =
    strippedLead.match(clockPattern) ||
    strippedLead.match(clockColonPattern) ||
    strippedLead.match(clockPlainHour);

  if (clockMatch) {
    const rawHour = Number(clockMatch[1]);
    const minute = clockMatch[2] ? Number(clockMatch[2]) : 0;
    const meridiem = clockMatch[3];
    if (
      Number.isFinite(rawHour) &&
      rawHour >= 0 &&
      rawHour <= 23 &&
      Number.isFinite(minute) &&
      minute >= 0 &&
      minute <= 59
    ) {
      const triggerAtMs = computeClockTriggerMs(rawHour, minute, meridiem, hasTomorrow, nowMs);
      const withoutTime = strippedLead
        .replace(clockMatch[0], ' ')
        .replace(/\btomorrow\b/i, ' ');
      const task = cleanReminderTask(withoutTime) || 'Scheduled reminder';
      return {
        kind: 'time',
        task,
        triggerAtMs,
        displayTime: formatClockLabel(triggerAtMs),
      };
    }
  }

  return null;
}

export function executeSmartReminder(
  parsed: ParsedSmartReminder,
  honorific: UserHonorific = getStoredHonorific()
): { ok: boolean; reply: string; reminder: SmartReminderItem } {
  const label = formatHonorificLabel(honorific);
  const id = `rem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;

  if (parsed.kind === 'time') {
    const item: SmartReminderItem = {
      id,
      kind: 'time',
      task: parsed.task,
      createdAt: Date.now(),
      triggerAtMs: parsed.triggerAtMs,
      displayTime: parsed.displayTime,
    };

    if (bridge?.scheduleTimeReminder) {
      try {
        const raw = bridge.scheduleTimeReminder(id, parsed.task, parsed.triggerAtMs);
        const res = JSON.parse(raw) as { ok?: boolean; message?: string };
        if (res.ok === false) {
          return {
            ok: false,
            reminder: item,
            reply: res.message || `Unable to lock that reminder for ${parsed.displayTime}, ${label}.`,
          };
        }
      } catch {
        return {
          ok: false,
          reminder: item,
          reply: `Unable to schedule the exact alarm reminder, ${label}.`,
        };
      }
    }

    const existing = loadStoredReminders().filter((r) => r.id !== id);
    saveStoredReminders([item, ...existing]);
    return {
      ok: true,
      reminder: item,
      reply: `Reminder locked for ${parsed.displayTime}, ${label}.`,
    };
  }

  // Location-based reminder
  let resolvedLabel = parsed.placeQuery;
  let lat: number | undefined;
  let lng: number | undefined;

  if (bridge?.scheduleLocationReminder) {
    try {
      const raw = bridge.scheduleLocationReminder(
        id,
        parsed.task,
        parsed.placeQuery,
        parsed.locationMode
      );
      const res = JSON.parse(raw) as {
        ok?: boolean;
        message?: string;
        placeLabel?: string;
        lat?: number;
        lng?: number;
      };
      if (res.ok === false) {
        return {
          ok: false,
          reminder: {
            id,
            kind: 'location',
            task: parsed.task,
            createdAt: Date.now(),
            placeQuery: parsed.placeQuery,
            locationMode: parsed.locationMode,
          },
          reply: res.message || `Unable to set location reminder for ${parsed.placeQuery}, ${label}.`,
        };
      }
      if (res.placeLabel) resolvedLabel = res.placeLabel;
      if (typeof res.lat === 'number') lat = res.lat;
      if (typeof res.lng === 'number') lng = res.lng;
    } catch {
      return {
        ok: false,
        reminder: {
          id,
          kind: 'location',
          task: parsed.task,
          createdAt: Date.now(),
          placeQuery: parsed.placeQuery,
          locationMode: parsed.locationMode,
        },
        reply: `Unable to configure location monitoring for ${parsed.placeQuery}, ${label}.`,
      };
    }
  }

  const item: SmartReminderItem = {
    id,
    kind: 'location',
    task: parsed.task,
    createdAt: Date.now(),
    placeQuery: resolvedLabel,
    locationMode: parsed.locationMode,
    ...(typeof lat === 'number' ? { lat } : {}),
    ...(typeof lng === 'number' ? { lng } : {}),
  };
  const existing = loadStoredReminders().filter((r) => r.id !== id);
  saveStoredReminders([item, ...existing]);

  const conditionText =
    parsed.locationMode === 'leave'
      ? `when you leave ${resolvedLabel}`
      : `when you reach ${resolvedLabel}`;

  return {
    ok: true,
    reminder: item,
    reply: `Reminder locked ${conditionText}, ${label}.`,
  };
}

export function buildOfflineCatchUpBriefing(
  payload: CatchUpSummaryPayload,
  honorific: UserHonorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  const calls = payload.missedCalls ?? [];
  const groups = payload.groupedMessages ?? [];

  if (calls.length === 0 && groups.length === 0) {
    return `You have zero missed calls and zero unread messages right now, ${label}.`;
  }

  const parts: string[] = [];
  if (calls.length > 0) {
    const callSummary = calls
      .slice(0, 3)
      .map((c) => `${c.count > 1 ? `${c.count} missed calls` : '1 missed call'} from ${c.caller}${c.app && c.app !== 'Phone' ? ` on ${c.app}` : ''}`)
      .join(', ');
    parts.push(`Missed calls: ${callSummary}.`);
  }

  if (groups.length > 0) {
    const msgSummary = groups
      .slice(0, 4)
      .map((g) => `${g.count} ${g.count === 1 ? 'message' : 'messages'} from ${g.sender} on ${g.app}`)
      .join(', ');
    parts.push(`Unread messages: ${msgSummary}.`);
  }

  parts.push(`Would you like me to call anyone back or reply to any of these, ${label}?`);
  return parts.join(' ');
}
