import { describe, expect, it } from 'vitest';

import { CYCLE_MS } from '../../shared/constants';
import { resolveCycleMs } from './config';

describe('resolveCycleMs', () => {
  it('converts a valid minute setting to ms', () => {
    expect(resolveCycleMs(30)).toBe(30 * 60 * 1000);
    expect(resolveCycleMs(1440)).toBe(24 * 60 * 60 * 1000);
  });

  it('falls back to CYCLE_MS when unset', () => {
    expect(resolveCycleMs(undefined)).toBe(CYCLE_MS);
    expect(resolveCycleMs(null)).toBe(CYCLE_MS);
  });

  it('falls back when out of range rather than bricking the match', () => {
    expect(resolveCycleMs(0)).toBe(CYCLE_MS);
    expect(resolveCycleMs(-5)).toBe(CYCLE_MS);
    expect(resolveCycleMs(100000)).toBe(CYCLE_MS); // beyond 24h
    expect(resolveCycleMs(Number.NaN)).toBe(CYCLE_MS);
  });
});
