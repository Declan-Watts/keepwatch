import { describe, expect, it } from 'bun:test';
import { logs } from '@keepwatch/fixtures/network';
import { allLevels, eventTime, logTimeline, mergeLogPages, toggleLevel } from './timeline';

describe('Orchard log timeline', () => {
  const { lines, histogram } = logs();
  it('fetches exactly the lines counted in each bar for either demo', () => {
    for (const set of ['typical', 'incident'] as const) {
      const { histogram, lines } = logs(set);
      const { bars } = logTimeline(histogram, allLevels);
      expect(bars).toHaveLength(48);
      expect(bars[0]?.bounds.since).toBe(histogram.start);
      const ids = bars.flatMap((bar) => {
        const page = logs(set, bar.bounds);
        expect(page.lines).toHaveLength(bar.info + bar.warn + bar.error);
        return page.lines.map((l) => l.id);
      });
      expect(ids.sort()).toEqual(lines.map((l) => l.id).sort());
    }
    expect(eventTime('21:39:58')).toBe('21:39:58');
  });
  it('uses adjacent half-open server intervals across midnight', () => {
    const { bars } = logTimeline({ ...histogram, start: '2026-04-10T23:45:00.000Z' }, allLevels);
    expect(bars[0]?.bounds.until).toBe('2026-04-11T00:15:00.000Z');
    expect(bars[1]?.bounds.since).toBe(bars[0]?.bounds.until);
  });
  it('shows local dates on previous days and keeps today compact', () => {
    const now = new Date(2026, 11, 10, 0, 1);
    expect(eventTime(now.toISOString(), now)).toBe('00:01:00');
    expect(eventTime(new Date(2026, 11, 9, 23, 59).toISOString(), now)).toBe('9 Dec 23:59:00');
    expect(eventTime(new Date(2025, 11, 9).toISOString(), now)).toContain('2025');
  });
  it('toggles individual levels, combines levels and recovers all', () => {
    const warn = toggleLevel(allLevels, 'warn');
    expect(warn).toEqual({ info: false, warn: true, error: false });
    expect(toggleLevel(warn, 'error')).toEqual({ info: false, warn: true, error: true });
    expect(toggleLevel(warn, 'warn')).toEqual(allLevels);
  });
  it('de-duplicates overlapping log pages in order', () => {
    expect(mergeLogPages([lines.slice(0, 5), lines.slice(4)])).toEqual(lines);
  });
});
