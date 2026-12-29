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

export interface ParsedWhatsAppVoiceNote {
  contactName: string;
  rawMessage: string;
  spokenMessage: string;
}

function cleanParsedMessage(raw: string): string {
  let msg = raw
    .trim()
    .replace(/\s*(?:on|via|in)\s+(?:a\s+)?(?:whatsapp\s+)?(?:voice|audio)\s+(?:message|note|msg)(?:\s+(?:on|via|in)\s+whatsapp)?[.!?]*$/i, '')
    .replace(/\s*(?:on|via|in)\s+whatsapp[.!?]*$/i, '')
    .replace(/^[\s,:;-]+/, '');
  let prev = '';
  while (msg !== prev) {
    prev = msg;
    msg = msg.replace(/^(?:that|him|her|them|saying|with)\b[\s,:;-]*/i, '').trim();
  }
  return msg.replace(/^["'“”]+|["'“”]+$/g, '').replace(/[.!?]+$/, '').trim();
}

function cleanParsedContact(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:for|to|contact|chat|named)\s+/i, '')
    .replace(/^[,:;.\s-]+/, '')
    .replace(/[,:;.\s-]+$/, '')
    .replace(/\s+(?:chat|contact)$/i, '')
    .replace(/\b(?:on|via|in)\s+(?:whatsapp|(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg))\s*$/i, '')
    .replace(/\b(?:and|then|to)\s*$/i, '')
    .replace(/[,:;.\s-]+$/, '')
    .trim();
}

function formatDirectVoiceSpeech(raw: string): string {
  const cleaned = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function formatVoiceNoteSpeech(
  rawMessage: string,
  directSay: boolean,
  honorific: UserHonorific
): string {
  return directSay
    ? formatDirectVoiceSpeech(rawMessage)
    : formatRelaySpokenMessage(rawMessage, honorific);
}

/**
 * Matches ALL WhatsApp voice/audio message phrasings, including:
 * - "open whatsapp search [Contact] and send say [Message] in voice message"
 * - "send voice note to [Contact] saying [Message]"
 * - "send a voice message to [Contact] say [Message]"
 * - "tell [Contact] in voice message [Message]" / "tell [Contact] on WhatsApp [Message]"
 * - "speak to [Contact] on whatsapp saying [Message]"
 */
export function parseWhatsAppVoiceNoteCommand(
  rawInput: string,
  honorific: UserHonorific = getStoredHonorific()
): ParsedWhatsAppVoiceNote | null {
  const trimmed = rawInput
    .trim()
    .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
    .replace(/^(?:please|can\s+you|could\s+you)\s+/i, '')
    .trim();
  if (!trimmed) return null;

  const hasVoiceCue = /\b(?:voice|audio)\s+(?:message|note|msg)\b/i.test(trimmed);
  const hasSpeakWaCue = /\bspeak\s+to\b.+\bwhatsapp\b/i.test(trimmed);
  const hasTellWaCue = /^(?:tell|inform|ask|say\s+to)\b.+\bwhatsapp\b/i.test(trimmed);
  if (!hasVoiceCue && !hasSpeakWaCue && !hasTellWaCue) {
    return null;
  }

  // Pattern 1: Chained "open whatsapp search [Contact] ... [send] (say|saying|tell|message) [Msg] (in voice message)"
  const searchChainMatch = trimmed.match(
    /^(?:(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+))?(?:search(?:\s+for)?|find)\s+(.+?)(?:\s*(?:,|then|and)\s*|\s+)(?:(?:open|click|tap|select)(?:\s+the)?\s+(?:chat|contact|conversation|first\s+(?:chat|result))(?:\s*(?:,|then|and)\s*|\s+)?)?(?:send\s+(?:(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg)\s+)?)?(?:(say)\b|(saying|tell(?:\s+(?:him|her|them))?|inform(?:\s+(?:him|her|them))?|message|with|that)|(?:in|as|via)\s+(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg)(?:\s*(?:saying|with|that|:))?)\s*(.+)$/i
  );
  if (searchChainMatch) {
    const contactName = cleanParsedContact(searchChainMatch[1]);
    let rawTail = searchChainMatch[4]?.trim() ?? '';
    let directSay = Boolean(searchChainMatch[2]);
    const explicitSayInTail = rawTail.match(/^say\s+(.+)$/i);
    if (explicitSayInTail) {
      directSay = true;
      rawTail = explicitSayInTail[1];
    }
    const rawMessage = cleanParsedMessage(rawTail);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, directSay, honorific),
      };
    }
  }

  // Pattern 1b: "open whatsapp search [Contact] ... (say|saying|tell|type) [Msg] and send voice message/note"
  const openSearchSayVoiceMatch = trimmed.match(
    /^(?:(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+))?(?:search(?:\s+for)?|find)\s+(.+?)(?:\s*(?:,|then|and)\s*|\s+)(?:(?:open|click|tap|select)(?:\s+the)?\s+(?:chat|contact|conversation|first\s+(?:chat|result))(?:\s*(?:,|then|and)\s*|\s+)?)?(?:say|saying|tell|type|write)\s+(.+?)\s+(?:and\s+)?send\s+(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg)[.!?]*$/i
  );
  if (openSearchSayVoiceMatch) {
    const contactName = cleanParsedContact(openSearchSayVoiceMatch[1]);
    const rawMessage = cleanParsedMessage(openSearchSayVoiceMatch[2]);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, true, honorific),
      };
    }
  }

  // Pattern 2: "send (a) (voice|audio) (message|note) to [Contact] (saying|say|that|with|:)? [Msg]"
  const voiceSendMatch = trimmed.match(
    /^(?:(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+))?send\s+(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg)\s+to\s+(.+)$/i
  );
  if (voiceSendMatch) {
    const rest = voiceSendMatch[1].trim();
    const sepMatch =
      /\b(?:on\s+whatsapp\s+(?:saying|say|that|with)?|saying|say|that|with|tell|inform)\b|:/i.exec(rest);
    if (sepMatch && sepMatch.index !== undefined) {
      const contactName = cleanParsedContact(rest.slice(0, sepMatch.index));
      const matchedKeyword = sepMatch[0].toLowerCase().trim();
      const rawTail = rest.slice(sepMatch.index + sepMatch[0].length);
      const explicitSay = /\bsay$/.test(matchedKeyword);
      const rawMessage = cleanParsedMessage(rawTail);
      if (contactName && rawMessage) {
        return {
          contactName,
          rawMessage,
          spokenMessage: formatVoiceNoteSpeech(rawMessage, explicitSay, honorific),
        };
      }
    } else {
      const spaceMatch = rest.match(/^(\S+)\s+(.+)$/);
      if (spaceMatch) {
        const contactName = cleanParsedContact(spaceMatch[1]);
        const rawMessage = cleanParsedMessage(spaceMatch[2]);
        if (contactName && rawMessage) {
          return {
            contactName,
            rawMessage,
            spokenMessage: formatRelaySpokenMessage(rawMessage, honorific),
          };
        }
      }
    }
  }

  // Pattern 3: "send [say]? [Msg] to [Contact] in/via/as (a) (voice|audio) (message|note)"
  const sendMsgToInVoiceMatch = trimmed.match(
    /^(?:(?:open|launch)\s+whatsapp(?:\s+app)?(?:\s*(?:,|then|and)\s*|\s+))?send\s+(.+?)\s+to\s+(.+?)\s+(?:in|via|as)\s+(?:a\s+)?(?:whatsapp\s+)?(?:voice|audio)\s+(?:message|note|msg)(?:\s+(?:on|via|in)\s+whatsapp)?[.!?]*$/i
  );
  if (sendMsgToInVoiceMatch) {
    let rawMsgPart = sendMsgToInVoiceMatch[1].trim();
    const sayMatch = rawMsgPart.match(/^say\s+(.+)$/i);
    const directSay = Boolean(sayMatch);
    if (sayMatch) rawMsgPart = sayMatch[1];
    const rawMessage = cleanParsedMessage(rawMsgPart);
    const contactName = cleanParsedContact(sendMsgToInVoiceMatch[2]);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, directSay, honorific),
      };
    }
  }

  // Pattern 4: "say [Msg] to [Contact] in/via (a) (voice|audio) (message|note) / on whatsapp"
  const sayToVoiceMatch = trimmed.match(
    /^say\s+(.+?)\s+to\s+(.+?)\s+(?:(?:in|via|as)\s+(?:a\s+)?(?:whatsapp\s+)?(?:voice|audio)\s+(?:message|note|msg)|(?:on|via|in)\s+whatsapp)[.!?]*$/i
  );
  if (sayToVoiceMatch) {
    const rawMessage = cleanParsedMessage(sayToVoiceMatch[1]);
    const contactName = cleanParsedContact(sayToVoiceMatch[2]);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, true, honorific),
      };
    }
  }

  // Pattern 5: "speak to [Contact] on whatsapp / in voice message (saying|say|that|:)? [Msg]"
  const speakToMatch = trimmed.match(
    /^speak\s+to\s+(.+?)\s+(?:(?:on|via|in)\s+whatsapp(?:\s+(?:in|via|as)\s+(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg))?|(?:in|via|as)\s+(?:a\s+)?(?:voice|audio)\s+(?:message|note|msg))[\s,:;-]*(.*)$/i
  );
  if (speakToMatch) {
    const contactName = cleanParsedContact(speakToMatch[1]);
    let rawTail = speakToMatch[2].trim();
    let directSay = false;
    const sayMatch = rawTail.match(/^(?:to\s+)?say\s+(.+)$/i);
    if (sayMatch) {
      directSay = true;
      rawTail = sayMatch[1];
    }
    const rawMessage = cleanParsedMessage(rawTail);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, directSay, honorific),
      };
    }
  }

  // Pattern 6: "(tell|inform|ask) [Contact] (in voice message | on whatsapp) (say|saying|that|:)? [Msg]"
  const tellVoiceOrWaMatch = trimmed.match(
    /^(?:tell|inform|ask|say\s+to)\s+(.+?)\s+(?:(?:in|via|as)\s+(?:a\s+)?(?:whatsapp\s+)?(?:voice|audio)\s+(?:message|note|msg)|(?:on|via|in)\s+whatsapp)\b[\s,:;-]*(.*)$/i
  );
  if (tellVoiceOrWaMatch) {
    const contactName = cleanParsedContact(tellVoiceOrWaMatch[1]);
    let rawTail = tellVoiceOrWaMatch[2].trim();
    let directSay = false;
    const sayMatch = rawTail.match(/^say\s+(.+)$/i);
    if (sayMatch) {
      directSay = true;
      rawTail = sayMatch[1];
    }
    const rawMessage = cleanParsedMessage(rawTail);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, directSay, honorific),
      };
    }
  }

  // Pattern 7: "(tell|inform|ask) [Contact] [Msg] in (a) (voice|audio) (message|note)"
  const tellTrailingVoiceMatch = trimmed.match(
    /^(?:tell|inform|ask)\s+(\S+(?:\s+\S+)?)\s+(?:that\s+|to\s+)?(.+?)\s+(?:in|via|as)\s+(?:a\s+)?(?:whatsapp\s+)?(?:voice|audio)\s+(?:message|note|msg)(?:\s+(?:on|via|in)\s+whatsapp)?[.!?]*$/i
  );
  if (tellTrailingVoiceMatch) {
    const contactName = cleanParsedContact(tellTrailingVoiceMatch[1]);
    let rawTail = tellTrailingVoiceMatch[2].trim();
    let directSay = false;
    const sayMatch = rawTail.match(/^say\s+(.+)$/i);
    if (sayMatch) {
      directSay = true;
      rawTail = sayMatch[1];
    }
    const rawMessage = cleanParsedMessage(rawTail);
    if (contactName && rawMessage) {
      return {
        contactName,
        rawMessage,
        spokenMessage: formatVoiceNoteSpeech(rawMessage, directSay, honorific),
      };
    }
  }

  return null;
}

export function buildWhatsAppVoiceNotePlan(
  parsed: ParsedWhatsAppVoiceNote,
  honorific: UserHonorific = getStoredHonorific()
): ActionPlan {
  const label = formatHonorificLabel(honorific);
  return {
    isActionPlan: true,
    spokenSummary: `Synthesizing voice message for ${parsed.contactName}, ${label}.`,
    steps: [
      {
        type: 'SEND_WHATSAPP_VOICE_NOTE',
        action: 'SEND_WHATSAPP_VOICE_NOTE',
        contactName: parsed.contactName,
        spokenMessage: parsed.spokenMessage,
      },
    ],
  };
}

