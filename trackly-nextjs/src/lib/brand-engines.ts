/**
 * The AI engines a client is scanned on, worked out one way for the page,
 * the API, the MCP tools and the scan itself.
 *
 * Root cause of the old mismatch: a client with no saved engine list
 * (brand.platforms empty) is scanned on the plan's default engines. The old
 * setup page ticked those defaults but counted "7 / 7" (all engines) next to
 * "5 of 5 AI chat platforms" (chat engines only), and the MCP get_brand
 * returned the raw empty list. Everything now reads effectiveEngines().
 *
 * Limits come from the existing plan config (getPlanLimits().platforms),
 * never from numbers written here.
 */
import {
  PLATFORM_COLORS, getPlanLimits, getPlanPlatforms, isGoogleAiEngine, capPlatformsForPlan,
} from './constants';

/** Every engine Livesov can scan, in display order. */
export const ALL_ENGINES: string[] = Object.keys(PLATFORM_COLORS);

/** Chat engines (the ones that count toward a plan's engine limit). */
export const CHAT_ENGINES: string[] = ALL_ENGINES.filter(e => !isGoogleAiEngine(e));

export interface EngineState {
  /** Engines this client is scanned on, in display order. */
  on: string[];
  /** True when nothing is saved and the plan default applies. */
  usingPlanDefault: boolean;
  /** How many chat engines the plan allows. */
  chatLimit: number;
  /** All engines, for the "x of y on" count. */
  total: number;
}

/** Known engines from a saved list, deduped, in the saved order (the scan caps in that order). */
function cleanList(saved: unknown): string[] {
  if (!Array.isArray(saved)) return [];
  const out: string[] = [];
  for (const v of saved) if (typeof v === 'string' && ALL_ENGINES.includes(v) && !out.includes(v)) out.push(v);
  return out;
}

/**
 * The engines a client is really scanned on. Mirrors the scan route
 * (api/brands/[id]/run): the saved list when there is one, else the
 * default engines of the owner's plan, then capped to the chat-engine
 * limit of the plan the scan runs under (admins and owners run with the
 * owner plan, so limitPlan can differ from the owner's plan).
 */
export function effectiveEngines(saved: unknown, plan: string, limitPlan: string = plan): string[] {
  const list = cleanList(saved);
  const base = list.length ? list : cleanList(getPlanPlatforms(plan));
  const kept = new Set(capPlatformsForPlan(base, getPlanLimits(limitPlan).platforms));
  return ALL_ENGINES.filter(e => kept.has(e));
}

export function engineState(saved: unknown, plan: string, limitPlan: string = plan): EngineState {
  return {
    on: effectiveEngines(saved, plan, limitPlan),
    usingPlanDefault: cleanList(saved).length === 0,
    chatLimit: getPlanLimits(limitPlan).platforms,
    total: ALL_ENGINES.length,
  };
}
