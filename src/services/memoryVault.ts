import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import type { UserHonorific } from '../types/assistant';

export const MEMORY_VAULT_STORAGE_KEY = 'sachu_memory_vault';

export interface MemoryVaultEntry {
  id: string;
  fact: string;
  text?: string;
  category?: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export type MemoryCommand =
  | { kind: 'remember'; fact: string }
  | { kind: 'recall'; topic: string }
  | { kind: 'forget'; topic: string };

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'have',
  'has',
  'was',
  'were',
  'are',
  'is',
  'my',
  'me',
  'i',
  'am',
  'in',
  'on',
  'at',
  'to',
  'of',
  'a',
  'an',
  'it',
  'its',
  'your',
  'you',
  'about',
  'what',
  'do',
  'remember',
  'note',
  'save',
  'keep',
  'mind',
  'please',
  'sachu',
  'number',
  'is',
]);

function extractTags(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(words)).slice(0, 12);
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function serializeMemoryForSync(entries: MemoryVaultEntry[]): string {
  return JSON.stringify(
    entries.slice(0, 200).map((entry) => ({
      id: entry.id,
      text: entry.text || entry.fact,
      fact: entry.fact,
      category: entry.category || 'general',
      tags: entry.tags,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }))
  );
}

export function syncMemoryVaultToNative(entries?: MemoryVaultEntry[]): void {
  try {
    const list = entries ?? loadMemoryVault();
    window.AndroidBridge?.syncMemoryVault?.(serializeMemoryForSync(list));
  } catch {
    // ignore outside APK
  }
}

export function loadMemoryVault(): MemoryVaultEntry[] {
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(MEMORY_VAULT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => {
        if (!item || typeof item !== 'object') return false;
        const rec = item as Record<string, unknown>;
        const content =
          typeof rec.fact === 'string' && rec.fact.trim().length > 0
            ? rec.fact
            : typeof rec.text === 'string' && rec.text.trim().length > 0
              ? rec.text
              : '';
        return content.trim().length > 0;
      })
      .map((item) => {
        const fact = (
          (typeof item.fact === 'string' && item.fact.trim()) ||
          (typeof item.text === 'string' && item.text.trim()) ||
          ''
        ).trim();
        const now = Date.now();
        return {
          id:
            typeof item.id === 'string'
              ? item.id
              : `mem-${now}-${Math.random().toString(36).slice(2, 6)}`,
          fact,
          text: fact,
          category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'general',
          tags: Array.isArray(item.tags)
            ? item.tags.filter((t): t is string => typeof t === 'string')
            : extractTags(fact),
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : now,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : now,
        };
      });
  } catch {
    return [];
  }
}

export function saveMemoryVault(entries: MemoryVaultEntry[]): void {
  const store = getStorage();
  const normalized = entries.slice(0, 200).map((entry) => ({
    ...entry,
    text: entry.fact,
    category: entry.category || 'general',
  }));
  if (store) {
    try {
      store.setItem(MEMORY_VAULT_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore storage quota errors
    }
  }
  syncMemoryVaultToNative(normalized);
}

export function deleteMemoryById(id: string): MemoryVaultEntry[] {
  const remaining = loadMemoryVault().filter((entry) => entry.id !== id);
  saveMemoryVault(remaining);
  return remaining;
}

export function addMemoryFact(rawFact: string, category = 'general'): MemoryVaultEntry {
  const fact = rawFact.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ');
  const now = Date.now();
  const entries = loadMemoryVault();
  const normalized = fact.toLowerCase();
  const existingIdx = entries.findIndex((e) => e.fact.toLowerCase() === normalized);

  if (existingIdx >= 0) {
    const updated: MemoryVaultEntry = {
      ...entries[existingIdx],
      fact,
      text: fact,
      category: category || entries[existingIdx].category || 'general',
      tags: extractTags(fact),
      updatedAt: now,
    };
    entries[existingIdx] = updated;
    saveMemoryVault(entries);
    return updated;
  }

  const entry: MemoryVaultEntry = {
    id: `mem-${now}-${Math.random().toString(36).slice(2, 7)}`,
    fact,
    text: fact,
    category: category || 'general',
    tags: extractTags(fact),
    createdAt: now,
    updatedAt: now,
  };
  entries.unshift(entry);
  saveMemoryVault(entries);
  return entry;
}

export function queryMemoryVault(rawTopic: string): MemoryVaultEntry[] {
  const entries = loadMemoryVault();
  if (entries.length === 0) return [];

  const topic = rawTopic
    .trim()
    .toLowerCase()
    .replace(/[?.!,]+$/g, '')
    .trim();

  if (
    !topic ||
    topic === 'everything' ||
    topic === 'all' ||
    topic === 'anything' ||
    topic === 'me' ||
    topic === 'my notes' ||
    topic === 'notes' ||
    topic === 'vault' ||
    topic === 'memories'
  ) {
    return entries;
  }

  const tokens = extractTags(topic);
  const queryTerms = tokens.length > 0 ? tokens : topic.split(/\s+/).filter(Boolean);

  const scored = entries
    .map((entry) => {
      const hay = entry.fact.toLowerCase();
      let score = 0;
      if (hay.includes(topic)) score += 10;
      for (const term of queryTerms) {
        if (hay.includes(term)) score += 3;
        if (entry.tags.some((t) => t.includes(term) || term.includes(t))) score += 2;
      }
      return { entry, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);

  return scored.map((item) => item.entry);
}

export function forgetMemoryTopic(rawTopic: string): {
  removed: MemoryVaultEntry[];
  remaining: MemoryVaultEntry[];
} {
  const entries = loadMemoryVault();
  const topic = rawTopic
    .trim()
    .toLowerCase()
    .replace(/[?.!,]+$/g, '')
    .trim();

  if (
    topic === 'everything' ||
    topic === 'all' ||
    topic === 'all memories' ||
    topic === 'memory vault' ||
    topic === 'vault'
  ) {
    saveMemoryVault([]);
    return { removed: entries, remaining: [] };
  }

  const matches = new Set(queryMemoryVault(topic).map((m) => m.id));
  const removed = entries.filter((e) => matches.has(e.id));
  const remaining = entries.filter((e) => !matches.has(e.id));
  saveMemoryVault(remaining);
  return { removed, remaining };
}

/**
 * Formats stored memory facts into a compact system-prompt block injected into every
 * Gemini / OpenRouter call so preferences and notes persist across sessions.
 */
export function formatMemoryVaultForSystemPrompt(): string {
  const entries = loadMemoryVault();
  if (entries.length === 0) return '';
  const lines = entries
    .slice(0, 40)
    .map((entry) => `- ${entry.fact}`)
    .join('\n');
  return `\n\n[Persistent Long-Term Memory Vault — recall these facts naturally when relevant]\n${lines}`;
}

export function parseMemoryVaultCommand(rawInput: string): MemoryCommand | null {
  const input = rawInput.trim();
  if (!input) return null;

  // 1. Forget / erase memory
  const forgetMatch =
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?forget\s+(?:about\s+|that\s+|my\s+)?(.+)$/i) ||
    input.match(/^(?:please\s+)?(?:delete|erase|remove)\s+(?:the\s+)?memor(?:y|ies)\s+(?:of|about|for)\s+(.+)$/i) ||
    input.match(/^(?:clear|wipe|reset)\s+(?:my\s+)?memory\s+vault$/i);
  if (forgetMatch) {
    const topic = (forgetMatch[1] ?? 'everything').trim().replace(/[?.!]+$/g, '').trim();
    if (topic.length > 0) {
      return { kind: 'forget', topic };
    }
  }

  // 2. Recall / query memory
  const recallMatch =
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?what\s+do\s+you\s+remember\s+(?:about\s+)?(.+?)\??$/i) ||
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?what\s+do\s+you\s+remember\??$/i) ||
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?do\s+you\s+remember\s+(?:my\s+|about\s+)?(.+?)\??$/i) ||
    input.match(/^(?:please\s+)?recall\s+(?:my\s+|about\s+)?(.+?)\??$/i) ||
    input.match(/^(?:show|list|read)\s+(?:my\s+)?(?:memory|memories|memory vault|saved notes)\??$/i);
  if (recallMatch) {
    const topic = (recallMatch[1] ?? 'everything').trim().replace(/[?.!]+$/g, '').trim();
    return { kind: 'recall', topic: topic || 'everything' };
  }

  // 3. Remember / save this / note that / don't forget
  const rememberMatch =
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?remember\s+(?:this[: ,]+|that\s+)?(.+)$/i) ||
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?save\s+this(?:\s+to\s+(?:permanent\s+)?memory)?[: ,]+(.+)$/i) ||
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?note\s+that\s+(.+)$/i) ||
    input.match(/^(?:please\s+)?(?:sachu[, ]+)?don'?t\s+forget\s+(?:that\s+)?(.+)$/i) ||
    input.match(/^(?:please\s+)?save\s+(?:this\s+)?to\s+(?:permanent\s+)?memory[: ,]+(.+)$/i) ||
    input.match(/^(?:please\s+)?keep\s+in\s+mind\s+(?:that\s+)?(.+)$/i);
  if (rememberMatch) {
    const fact = rememberMatch[1].trim().replace(/[.]+$/g, '').trim();
    if (fact.length >= 2) {
      return { kind: 'remember', fact };
    }
  }

  return null;
}

export function buildMemoryLoggedReply(
  honorific: UserHonorific = getStoredHonorific(),
  fact?: string
): string {
  if (fact && fact.trim()) {
    return `Saved to Memory Vault 🧠: ${fact.trim()}`;
  }
  return `Logged into permanent memory, ${formatHonorificLabel(honorific)}.`;
}

export function buildMemoryRecallReply(
  topic: string,
  matches: MemoryVaultEntry[],
  honorific: UserHonorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  if (matches.length === 0) {
    return topic && topic !== 'everything'
      ? `I have nothing stored in permanent memory regarding ${topic}, ${label}.`
      : `Your permanent memory vault is currently empty, ${label}.`;
  }
  const summary = matches
    .slice(0, 6)
    .map((m) => m.fact)
    .join('; ');
  if (topic && topic !== 'everything') {
    return `Here is what I remember about ${topic}, ${label}: ${summary}.`;
  }
  return `I currently hold ${matches.length} note${matches.length === 1 ? '' : 's'} in permanent memory, ${label}: ${summary}.`;
}

export function buildMemoryForgetReply(
  topic: string,
  removedCount: number,
  honorific: UserHonorific = getStoredHonorific()
): string {
  const label = formatHonorificLabel(honorific);
  if (removedCount === 0) {
    return `No matching entry for ${topic} was found in permanent memory, ${label}.`;
  }
  if (topic === 'everything') {
    return `Permanent memory vault cleared (${removedCount} entr${removedCount === 1 ? 'y' : 'ies'} purged), ${label}.`;
  }
  return `Erased ${removedCount} memory entr${removedCount === 1 ? 'y' : 'ies'} matching ${topic}, ${label}.`;
}
