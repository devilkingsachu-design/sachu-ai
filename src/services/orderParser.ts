import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import type { ActionPlan, UserHonorific } from '../types/assistant';

export type OrderPlatform = 'swiggy' | 'zomato' | 'amazon' | 'flipkart' | 'auto';
export type ConcreteOrderPlatform = 'swiggy' | 'zomato' | 'amazon' | 'flipkart';

export interface ParsedOrderCommand {
  itemQuery: string;
  preferredPlatform: OrderPlatform;
  resolvedPlatform: ConcreteOrderPlatform;
  platformLabel: string;
}

const PLATFORM_LABELS: Record<ConcreteOrderPlatform, string> = {
  swiggy: 'Swiggy',
  zomato: 'Zomato',
  amazon: 'Amazon',
  flipkart: 'Flipkart',
};

const FOOD_KEYWORDS_REGEX =
  /\b(biryani|briyani|pizza|burger|dosa|idli|vada|sambar|parotta|paratha|roti|naan|chapati|noodles|fried\s+rice|rice|curry|masala|gravy|thali|meal|meals|lunch|dinner|breakfast|food|snack|snacks|dessert|cake|pastry|ice\s+cream|coffee|tea|chai|sandwich|wrap|roll|momo|momos|shawarma|kebab|tandoori|tikka|chicken|mutton|fish|prawn|egg|paneer|veg|non-?veg|pasta|soup|salad|juice|milkshake|lassi|smoothie|samosa|bajji|pongal|upma|uttapam|poori|puri|chole|bhature|fries|tacos?|sushi|ramen|maggi|donut|cookie|cookies|brownie|sweet|sweets|gulab|rasmalai)\b/i;

function resolveConcretePlatform(
  preferred: OrderPlatform,
  itemQuery: string,
  verb: string
): ConcreteOrderPlatform {
  if (preferred !== 'auto') return preferred;
  if (FOOD_KEYWORDS_REGEX.test(itemQuery)) return 'swiggy';
  if (/\b(buy|purchase|shop)\b/i.test(verb)) return 'amazon';
  return 'amazon';
}

function cleanItemQuery(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:some|a|an|the|me)\s+/i, '')
    .replace(/\b(?:for\s+me|please|right\s+now|now|today|tonight|online|quickly|asap)\s*$/i, '')
    .replace(/[,:;.\s!?-]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isStopViewingCommand(rawInput: string): boolean {
  const normalized = rawInput.toLowerCase().replace(/[.,!?]/g, '').trim();
  return (
    /\b(sachu\s+stop\s+viewing|stop\s+viewing|hide\s+hologram|close\s+overlay|dismiss\s+overlay|stop\s+scanning)\b/.test(
      normalized
    )
  );
}

/**
 * Matches food & shopping order requests such as:
 * - "order biryani"
 * - "order chicken biryani from Swiggy"
 * - "buy wireless earbuds on Amazon"
 * - "order shoes from Flipkart"
 */
export function parseOrderCommand(rawInput: string): ParsedOrderCommand | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Exclude unrelated meta/voice commands
  if (/\b(voice\s+note|voice\s+message|whatsapp|call\s+me)\b/i.test(trimmed)) {
    return null;
  }

  const commandMatch = trimmed.match(
    /^(?:please\s+|hey\s+sachu[,]?\s+|sachu[,]?\s+)?(order|buy|purchase|get\s+me|shop\s+for)\s+(.+)$/i
  );
  if (!commandMatch) return null;

  const verb = commandMatch[1].trim();
  let body = commandMatch[2].trim().replace(/[.!?]+$/, '').trim();
  if (!body) return null;

  // Extract optional explicit platform ("from Swiggy", "on Amazon", "via Flipkart", "using Zomato")
  let preferredPlatform: OrderPlatform = 'auto';
  const trailingPlatformMatch = body.match(
    /\s+(?:from|on|in|via|using|at)\s+(swiggy|zomato|amazon|flipkart)\b.*$/i
  );
  if (trailingPlatformMatch && trailingPlatformMatch.index !== undefined) {
    preferredPlatform = trailingPlatformMatch[1].toLowerCase() as ConcreteOrderPlatform;
    body = body.slice(0, trailingPlatformMatch.index).trim();
  } else {
    const leadingPlatformMatch = body.match(
      /^(?:on|from|in|via|using)\s+(swiggy|zomato|amazon|flipkart)\s+(.+)$/i
    );
    if (leadingPlatformMatch) {
      preferredPlatform = leadingPlatformMatch[1].toLowerCase() as ConcreteOrderPlatform;
      body = leadingPlatformMatch[2].trim();
    }
  }

  const itemQuery = cleanItemQuery(body);
  if (!itemQuery) return null;

  const resolvedPlatform = resolveConcretePlatform(preferredPlatform, itemQuery, verb);
  // Food items must never auto-launch Swiggy/Zomato — handled via in-app Discovery Cards
  if (resolvedPlatform === 'swiggy' || resolvedPlatform === 'zomato') {
    return null;
  }

  return {
    itemQuery,
    preferredPlatform,
    resolvedPlatform,
    platformLabel: PLATFORM_LABELS[resolvedPlatform],
  };
}

export function buildOrderActionPlan(
  parsed: ParsedOrderCommand,
  honorific: UserHonorific = getStoredHonorific()
): ActionPlan {
  const label = formatHonorificLabel(honorific);
  return {
    isActionPlan: true,
    spokenSummary: `Launching ${parsed.platformLabel} to scan nearby options for ${parsed.itemQuery}, ${label}.`,
    steps: [
      {
        type: 'ORDER_FOOD_OR_PRODUCT',
        action: 'ORDER_FOOD_OR_PRODUCT',
        platform: parsed.resolvedPlatform,
        itemQuery: parsed.itemQuery,
      },
    ],
  };
}
