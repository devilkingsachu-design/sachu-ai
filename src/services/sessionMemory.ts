export interface SessionEntityMemory {
  lastRestaurantName?: string;
  lastItemQuery?: string;
  lastContactName?: string;
  lastDistance?: string;
  updatedAt?: number;
}

const SESSION_MEMORY_KEY = 'sachu_session_entities_v1';

const GENERIC_PLACE_PLACEHOLDERS =
  /^(?:the\s+|that\s+|this\s+)?(?:shop\s+name|restaurant\s+name|store\s+name|place\s+name|shop|restaurant|store|place|spot|hotel|cafe|outlet|it|that|this|there)$/i;

export function loadSessionEntities(): SessionEntityMemory {
  try {
    const raw = window.sessionStorage.getItem(SESSION_MEMORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SessionEntityMemory;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveSessionEntities(patch: Partial<SessionEntityMemory>): SessionEntityMemory {
  const current = loadSessionEntities();
  const next: SessionEntityMemory = {
    ...current,
    ...(patch.lastRestaurantName?.trim() ? { lastRestaurantName: patch.lastRestaurantName.trim() } : {}),
    ...(patch.lastItemQuery?.trim() ? { lastItemQuery: patch.lastItemQuery.trim() } : {}),
    ...(patch.lastContactName?.trim() ? { lastContactName: patch.lastContactName.trim() } : {}),
    ...(patch.lastDistance?.trim() ? { lastDistance: patch.lastDistance.trim() } : {}),
    updatedAt: Date.now(),
  };
  try {
    window.sessionStorage.setItem(SESSION_MEMORY_KEY, JSON.stringify(next));
  } catch {
    // ignore sessionStorage quota errors
  }
  return next;
}

export function clearSessionEntities(): void {
  try {
    window.sessionStorage.removeItem(SESSION_MEMORY_KEY);
  } catch {
    // ignore
  }
}

export function isGenericPlacePlaceholder(text: string): boolean {
  const clean = text.trim().replace(/[.!?]+$/, '').trim();
  if (!clean) return true;
  return GENERIC_PLACE_PLACEHOLDERS.test(clean);
}

/**
 * Resolves follow-up references like "the shop name", "that restaurant", or "it"
 * into the last remembered shop/restaurant name from sessionStorage.
 */
export function resolvePlaceFromMemory(rawPlace: string): string {
  const clean = rawPlace.trim().replace(/[.!?]+$/, '').trim();
  const memory = loadSessionEntities();
  if (isGenericPlacePlaceholder(clean)) {
    return memory.lastRestaurantName?.trim() || '';
  }
  return clean;
}

/**
 * Detects requests like "Can you open the shop name in Google map" or "show that restaurant on maps".
 */
export function parseMapFollowUpCommand(rawInput: string): { destination: string; usedMemory: boolean } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Pattern A: "open [target] in/on google map(s)" / "show [target] in/on google map(s)"
  const mapsMatch = trimmed.match(
    /(?:open|show|find|search|locate|display|pin|take\s+me\s+to|navigate\s+to)\s+(.+?)\s+(?:in|on|using|with)\s+(?:google\s+)?maps?\b/i
  );
  if (mapsMatch) {
    const candidate = mapsMatch[1]
      .trim()
      .replace(/^(?:please\s+)?(?:the\s+|that\s+|this\s+)?/i, '')
      .trim();
    const rawCandidate = mapsMatch[1].trim();
    if (isGenericPlacePlaceholder(rawCandidate) || isGenericPlacePlaceholder(candidate)) {
      const remembered = loadSessionEntities().lastRestaurantName?.trim();
      if (remembered) return { destination: remembered, usedMemory: true };
      return { destination: '', usedMemory: true };
    }
    return { destination: rawCandidate.replace(/[.!?]+$/, '').trim(), usedMemory: false };
  }

  // Pattern B: "open google map(s) for [target]"
  const forMatch = trimmed.match(
    /(?:open|launch)\s+(?:google\s+)?maps?\s+(?:for|to)\s+(.+)$/i
  );
  if (forMatch) {
    const rawTarget = forMatch[1].trim().replace(/[.!?]+$/, '').trim();
    if (isGenericPlacePlaceholder(rawTarget)) {
      const remembered = loadSessionEntities().lastRestaurantName?.trim();
      return { destination: remembered || '', usedMemory: true };
    }
    return { destination: rawTarget, usedMemory: false };
  }

  // Pattern C: "open that shop / the restaurant / the place"
  const bareMatch = trimmed.match(
    /^(?:can\s+you\s+|please\s+)?(?:open|show|navigate\s+to)\s+(?:the\s+|that\s+|this\s+)(?:shop|restaurant|place|store)(?:\s+name)?[.!?]*$/i
  );
  if (bareMatch) {
    const remembered = loadSessionEntities().lastRestaurantName?.trim();
    if (remembered) return { destination: remembered, usedMemory: true };
  }

  return null;
}

/**
 * Extracts and persists restaurant/shop names, distances, items, and contact names
 * from user prompts and assistant responses so follow-up commands stay context-aware.
 */
export function extractAndRememberEntities(text: string): SessionEntityMemory {
  const clean = text.trim();
  if (!clean) return loadSessionEntities();

  const patch: Partial<SessionEntityMemory> = {};

  // Distance extraction (e.g., "1.2 km", "500 m", "0.8 miles")
  const distMatch = clean.match(/\b(\d+(?:\.\d+)?\s*(?:km|kilometers?|kilometres?|m|meters?|metres?|mi|miles?))\b/i);
  if (distMatch) {
    patch.lastDistance = distMatch[1].replace(/\s+/g, ' ').trim();
  }

  // Restaurant/shop extraction from natural replies (e.g., "available from Thalappakatti Biryani for ₹280",
  // "nearest ... is **Paradise Biryani** (1.2 km)", "at A2B Adyar Ananda Bhavan")
  const fromPattern =
    /\b(?:available\s+from|ordered\s+from|closest\s+(?:spot|shop|restaurant|place|option)\s+is|nearest\s+(?:spot|shop|restaurant|place|option)\s+is|found\s+at|restaurant(?:\s+name)?\s*[:=-]|shop(?:\s+name)?\s*[:=-])\s+\*{0,2}([A-Z][A-Za-z0-9&'.\-\s]{2,55}?)\*{0,2}(?=\s*(?:\(|,|for\b|is\b|at\b|rated\b|about\b|which\b|\d+(?:\.\d+)?\s*(?:km|m|mi)\b|[.!?\n]|$))/;
  const fromMatch = clean.match(fromPattern);
  if (fromMatch && !isGenericPlacePlaceholder(fromMatch[1])) {
    const candidate = fromMatch[1].trim();
    if (!/^(Swiggy|Zomato|Amazon|Flipkart|Google|Maps|Sachu|Sir|Ma'am)$/i.test(candidate)) {
      patch.lastRestaurantName = candidate;
    }
  }

  // Secondary bold shop name alongside distance (e.g., "**Dindigul Thalappakatti** - 1.4 km away")
  if (!patch.lastRestaurantName && patch.lastDistance) {
    const boldMatch = clean.match(/\*\*([A-Z][A-Za-z0-9&'.\-\s]{2,50})\*\*/);
    if (boldMatch && !/^(Swiggy|Zomato|Amazon|Flipkart|Google Maps|Sachu AI)$/i.test(boldMatch[1].trim())) {
      patch.lastRestaurantName = boldMatch[1].trim();
    }
  }

  if (Object.keys(patch).length > 0) {
    return saveSessionEntities(patch);
  }
  return loadSessionEntities();
}

/**
 * Formats session entity memory into a concise prompt block injected into follow-up AI requests.
 */
export function formatSessionEntitiesContext(): string {
  const memory = loadSessionEntities();
  const lines: string[] = [
    '[Session entity memory & response rule]',
    'Whenever answering nearby food, restaurant, or shop queries, ALWAYS include the EXACT shop or restaurant name alongside the distance — never omit the name.',
  ];
  if (memory.lastRestaurantName) lines.push(`lastRestaurantName: ${memory.lastRestaurantName}`);
  if (memory.lastItemQuery) lines.push(`lastItemQuery: ${memory.lastItemQuery}`);
  if (memory.lastContactName) lines.push(`lastContactName: ${memory.lastContactName}`);
  if (memory.lastDistance) lines.push(`lastDistance: ${memory.lastDistance}`);
  return lines.join('\n');
}
