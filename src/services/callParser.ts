import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import type { ActionPlan, UserHonorific } from '../types/assistant';

/**
 * Matches the FIRST message-intent separator inside a "call ..." command.
 * Multi-word phrases are ordered before single keywords so the entire separator
 * phrase is consumed cleanly without leaving stray "and", "to", or "him/her/them".
 */
export const CALL_MESSAGE_SEPARATOR_REGEX =
  /\b(?:and\s+tell|and\s+inform|and\s+say|and\s+ask|to\s+tell|to\s+inform|to\s+say|to\s+ask|tell\s+(?:him|her|them)|inform\s+(?:him|her|them)|say\s+to\s+(?:him|her|them)|let\s+(?:him|her|them)\s+know|ask\s+(?:him|her|them)|let\s+know|tell|inform|say)\b/i;

export interface ParsedCallCommand {
  contactName: string;
  rawMessage?: string;
  spokenMessage?: string;
  isRelay: boolean;
}

/**
 * Rewrites first-person English words ("I", "I'm", "my", "me", etc.) into
 * third-person forms matching the active honorific (`Sir` -> he/he's/his/him,
 * `Ma'am` -> she/she's/her/her).
 */
export function rewriteFirstPersonToThirdPerson(
  rawMessage: string,
  honorific: UserHonorific = getStoredHonorific()
): string {
  const isFemale = honorific === "ma'am";
  const subj = isFemale ? 'she' : 'he';
  const poss = isFemale ? 'her' : 'his';
  const obj = isFemale ? 'her' : 'him';

  return rawMessage
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\bI['’]m\b/gi, `${subj}'s`)
    .replace(/\bI\s+am\b/gi, `${subj} is`)
    .replace(/\bI['’]ll\b/gi, `${subj}'ll`)
    .replace(/\bI['’]ve\b/gi, `${subj} has`)
    .replace(/\bI['’]d\b/gi, `${subj}'d`)
    .replace(/\bI\s+don['’]t\b/gi, `${subj} doesn't`)
    .replace(/\bI\s+do\s+not\b/gi, `${subj} does not`)
    .replace(/\bI\s+can['’]t\b/gi, `${subj} cannot`)
    .replace(/\bI\s+won['’]t\b/gi, `${subj} won't`)
    .replace(/\bI\s+want\b/gi, `${subj} wants`)
    .replace(/\bI\s+need\b/gi, `${subj} needs`)
    .replace(/\bI\s+will\b/gi, `${subj} will`)
    .replace(/\bI\b/g, subj)
    .replace(/\bi\b/g, subj)
    .replace(/\bmy\b/gi, poss)
    .replace(/\bme\b/gi, obj)
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatRelaySpokenMessage(
  rawMessage: string,
  honorific: UserHonorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  const pronounCap = label === "Ma'am" ? 'She' : 'He';
  const formatted = rewriteFirstPersonToThirdPerson(rawMessage, honorific);
  return `Hello, this is Sachu AI speaking on behalf of ${label}. ${pronounCap} wanted me to inform you that ${formatted}.`;
}

/**
 * Universal "call ..." parser for both online and offline routing.
 * Splits contactName strictly BEFORE the first message-intent separator keyword
 * and rawMessage strictly AFTER it — never returning the whole sentence as contactName.
 */
export function parseCallAndRelayCommand(
  rawInput: string,
  honorific: UserHonorific = getStoredHonorific()
): ParsedCallCommand | null {
  const trimmed = rawInput.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('call ') || lower.startsWith('call me')) {
    return null;
  }

  const body = trimmed.replace(/^call\s+/i, '').trim();
  if (!body) return null;

  const sepMatch = CALL_MESSAGE_SEPARATOR_REGEX.exec(body);
  if (!sepMatch || sepMatch.index === undefined) {
    const cleanContact = body.replace(/[.!?]+$/, '').trim();
    if (!cleanContact) return null;
    return {
      contactName: cleanContact,
      isRelay: false,
    };
  }

  const contactName = body
    .slice(0, sepMatch.index)
    .trim()
    .replace(/[,:;.\s-]+$/, '')
    .replace(/\b(?:and|to)\s*$/i, '')
    .replace(/[,:;.\s-]+$/, '')
    .trim();

  let rawMessage = body.slice(sepMatch.index + sepMatch[0].length).trim();
  rawMessage = rawMessage.replace(/^[\s,:;-]+/, '');
  // Strip optional leading pronouns/conjunctions (e.g., "him that ...", "her ...", "that ...")
  let prev = '';
  while (rawMessage !== prev) {
    prev = rawMessage;
    rawMessage = rawMessage.replace(/^(?:that|him|her|them)\b[\s,]*/i, '').trim();
  }
  rawMessage = rawMessage.replace(/[.!?]+$/, '').trim();

  if (!contactName) {
    return null;
  }

  if (!rawMessage) {
    return {
      contactName,
      isRelay: false,
    };
  }

  return {
    contactName,
    rawMessage,
    spokenMessage: formatRelaySpokenMessage(rawMessage, honorific),
    isRelay: true,
  };
}

export function buildCallRelayActionPlan(
  parsed: ParsedCallCommand,
  honorific: UserHonorific = getStoredHonorific()
): ActionPlan {
  const label = formatHonorificLabel(honorific);
  const spokenMessage = parsed.spokenMessage ?? formatRelaySpokenMessage(parsed.rawMessage ?? '', honorific);
  return {
    isActionPlan: true,
    spokenSummary: `Understood, ${label}. Calling ${parsed.contactName} on speakerphone to relay your message once answered.`,
    steps: [
      {
        type: 'CALL_AND_SPEAK_RELAY',
        action: 'CALL_AND_SPEAK_RELAY',
        contactName: parsed.contactName,
        spokenMessage,
      },
    ],
  };
}
