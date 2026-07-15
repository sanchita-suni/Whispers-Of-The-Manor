/**
 * Runtime configuration. Mod-supplied settings win; the constants are fallbacks.
 */

import { settings } from '@devvit/web/server';

import {
  CYCLE_MINUTES_SETTING,
  CYCLE_MS,
  MAX_CYCLE_MS,
  MIN_CYCLE_MS,
} from '../../shared/constants';

/** Pure so it can be tested without a Devvit runtime. */
export function resolveCycleMs(cycleMinutes: unknown): number {
  if (typeof cycleMinutes !== 'number' || !Number.isFinite(cycleMinutes)) return CYCLE_MS;
  const ms = cycleMinutes * 60 * 1000;
  if (ms < MIN_CYCLE_MS || ms > MAX_CYCLE_MS) return CYCLE_MS;
  return ms;
}

/**
 * Cycle length for this subreddit. Reads the `cycleMinutes` app setting so mods
 * can run a 24h cycle; falls back to CYCLE_MS when unset or out of range.
 *
 * A bad setting must not brick the match, so this never throws — an unusable
 * value degrades to the default rather than stalling the scheduler.
 */
export async function getCycleMs(): Promise<number> {
  try {
    const cycleMinutes = await settings.get<number>(CYCLE_MINUTES_SETTING);
    return resolveCycleMs(cycleMinutes);
  } catch {
    return CYCLE_MS;
  }
}
