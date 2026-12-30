import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import { loadMemoryVault } from './memoryVault';
import type { ActionPlan, UserHonorific } from '../types/assistant';

export type TravelMode = 'bus' | 'train' | 'cab' | 'bike';

export interface ParsedTravelCommand {
  mode: TravelMode;
  origin: string;
  destination: string;
  travelDate: string;
  travelDateIso: string;
  preferredPackage: string;
  appLabel: string;
}

export interface SavedPassengerDetails {
  name?: string;
  age?: string;
  gender?: 'male' | 'female';
}

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export function resolveTravelDate(
  rawText: string,
  nowMs: number = Date.now()
): { travelDate: string; travelDateIso: string } {
  const lower = rawText.toLowerCase();
  const base = new Date(nowMs);
  base.setHours(0, 0, 0, 0);

  const toIso = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  if (/\btomorrow\b/.test(lower)) {
    const t = new Date(base.getTime());
    t.setDate(t.getDate() + 1);
    return { travelDate: `Tomorrow (${t.getDate()})`, travelDateIso: toIso(t) };
  }

  for (let idx = 0; idx < WEEKDAYS.length; idx++) {
    const dayName = WEEKDAYS[idx];
    if (new RegExp(`\\b(?:on\\s+|this\\s+|next\\s+)?${dayName}\\b`, 'i').test(lower)) {
      const currentDay = base.getDay();
      let delta = (idx - currentDay + 7) % 7;
      if (delta === 0) delta = 7;
      const target = new Date(base.getTime());
      target.setDate(target.getDate() + delta);
      const nice = `${dayName.charAt(0).toUpperCase()}${dayName.slice(1)} (${target.getDate()})`;
      return { travelDate: nice, travelDateIso: toIso(target) };
    }
  }

  const numericDate = lower.match(/\b(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (numericDate && /\b(on|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(lower)) {
    const day = Number(numericDate[1]);
    if (day >= 1 && day <= 31) {
      const target = new Date(base.getTime());
      target.setDate(day);
      if (target.getTime() < base.getTime()) {
        target.setMonth(target.getMonth() + 1);
      }
      return { travelDate: `${day}`, travelDateIso: toIso(target) };
    }
  }

  return { travelDate: `Today (${base.getDate()})`, travelDateIso: toIso(base) };
}

export function extractPassengerFromMemoryVault(): SavedPassengerDetails {
  const entries = loadMemoryVault();
  const details: SavedPassengerDetails = {};

  for (const entry of entries) {
    const text = entry.fact.trim();
    if (!details.name) {
      const nameMatch = text.match(/\b(?:my\s+(?:full\s+)?name\s+is|passenger\s+name\s*(?:is\b|[:=])?|name\s*(?:is\b|[:=]))\s+([a-zA-Z][a-zA-Z\s.]{1,35})/i);
      if (nameMatch) {
        details.name = nameMatch[1].trim().replace(/[.,!?]+$/, '');
      }
    }
    if (!details.age) {
      const ageMatch = text.match(/\b(?:i\s+am\s+|(?:my\s+|passenger\s+)?age\s*(?:is\s+|[:=]\s*|\s+))(\d{1,2})\b(?:\s*(?:years?|yrs?))?/i);
      if (ageMatch) {
        details.age = ageMatch[1];
      }
    }
    if (!details.gender) {
      if (/\b(male|man|boy)\b/i.test(text) && !/\bfemale\b/i.test(text)) {
        details.gender = 'male';
      } else if (/\b(female|woman|girl)\b/i.test(text)) {
        details.gender = 'female';
      }
    }
  }

  return details;
}

function cleanPlace(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:the|my|at)\s+/i, '')
    .replace(/\b(?:using|via|on|in|through)\s+(?:redbus|abhibus|ixigo|irctc|uber|rapido)\b.*$/i, '')
    .replace(/\b(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|please|now|asap)\b.*$/i, '')
    .replace(/[,:;.\s!?-]+$/, '')
    .trim();
}

/**
 * Matches Bus, Train, and Cab/Bike booking commands across:
 * - Bus: redBus (`in.redbus.android`) / AbhiBus (`com.app.abhibus`)
 * - Train: ixigo (`com.ixigo.train.ixitrain`) / IRCTC (`cris.org.in.prs.ima`)
 * - Cab/Bike: Uber (`com.ubercab`) / Rapido (`com.rapido.passenger`)
 */
export function parseTravelCommand(
  rawInput: string,
  nowMs: number = Date.now()
): ParsedTravelCommand | null {
  const input = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .trim();
  if (!input) return null;

  const lower = input.toLowerCase();

  // Exclude unrelated commands ("remember...", "remind me...", "call ...", "order biryani...")
  if (/^(?:remember|note\s+that|remind|call|dial|answer|reject|scan\s+storage)\b/i.test(lower)) {
    return null;
  }

  const mentionsTrain = /\b(train|trains|rail|irctc|ixigo)\b/i.test(lower);
  const mentionsBus = /\b(bus|buses|redbus|abhibus|sleeper\s+bus|volvo)\b/i.test(lower);
  // Never auto-launch redBus or ixigo — handled in-app via interactive cards
  if (mentionsTrain || mentionsBus) {
    return null;
  }

  const mentionsBike = /\b(bike|rapido|moto|two[\s-]*wheeler|scooter)\b/i.test(lower);
  const mentionsCab = /\b(cab|taxi|uber|auto|rickshaw|ride)\b/i.test(lower);

  const hasBookingIntent = /\b(book|reserve|find|search|check|get\s+(?:me\s+)?(?:a|an)?|need\s+(?:a|an)?|take\s+(?:a|an)?)\b/i.test(
    lower
  );
  if (!(mentionsBike || mentionsCab)) {
    return null;
  }
  if (!hasBookingIntent && !/\b(to|from)\s+[a-z]/i.test(lower)) {
    return null;
  }

  let mode: TravelMode = 'cab';
  let preferredPackage = 'com.ubercab';
  let appLabel = 'Uber';

  if (mentionsTrain) {
    mode = 'train';
    if (/\birctc\b/i.test(lower)) {
      preferredPackage = 'cris.org.in.prs.ima';
      appLabel = 'IRCTC';
    } else {
      preferredPackage = 'com.ixigo.train.ixitrain';
      appLabel = 'ixigo';
    }
  } else if (mentionsBike) {
    mode = 'bike';
    preferredPackage = 'com.rapido.passenger';
    appLabel = 'Rapido';
  } else if (mentionsCab) {
    mode = 'cab';
    if (/\brapido\b/i.test(lower)) {
      preferredPackage = 'com.rapido.passenger';
      appLabel = 'Rapido';
    } else {
      preferredPackage = 'com.ubercab';
      appLabel = 'Uber';
    }
  } else {
    mode = 'bus';
    if (/\babhibus\b/i.test(lower)) {
      preferredPackage = 'com.app.abhibus';
      appLabel = 'AbhiBus';
    } else {
      preferredPackage = 'in.redbus.android';
      appLabel = 'redBus';
    }
  }

  // Extract origin & destination
  let origin = '';
  let destination = '';

  const fromToMatch = input.match(/\bfrom\s+(.+?)\s+(?:to|->)\s+(.+)$/i);
  if (fromToMatch) {
    origin = cleanPlace(fromToMatch[1]);
    destination = cleanPlace(fromToMatch[2]);
  } else {
    const toOnlyMatch = input.match(/\b(?:to|towards|drop\s+at|going\s+to|for)\s+([a-zA-Z0-9\s.'-]{2,50})$/i);
    if (toOnlyMatch) {
      destination = cleanPlace(toOnlyMatch[1]);
    }
  }

  if (!destination) return null;

  const { travelDate, travelDateIso } = resolveTravelDate(input, nowMs);

  return {
    mode,
    origin,
    destination,
    travelDate,
    travelDateIso,
    preferredPackage,
    appLabel,
  };
}

export function buildTravelBookingPlan(
  parsed: ParsedTravelCommand,
  honorific: UserHonorific = getStoredHonorific()
): ActionPlan {
  const label = formatHonorificLabel(honorific);
  const passenger = extractPassengerFromMemoryVault();
  const routeDesc = parsed.origin
    ? `from ${parsed.origin} to ${parsed.destination}`
    : `to ${parsed.destination}`;
  return {
    isActionPlan: true,
    spokenSummary: `Launching ${parsed.appLabel} to find ${parsed.mode} options ${routeDesc}, ${label}.`,
    steps: [
      {
        type: 'BOOK_TRAVEL_OR_RIDE',
        action: 'BOOK_TRAVEL_OR_RIDE',
        travelMode: parsed.mode,
        origin: parsed.origin,
        destination: parsed.destination,
        travelDate: parsed.travelDate,
        preferredPackage: parsed.preferredPackage,
        passengerJson: JSON.stringify(passenger),
      },
    ],
  };
}
