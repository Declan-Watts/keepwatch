import { describe, expect, it } from 'bun:test';
import { logs } from '@keepwatch/fixtures/network';
import { allLevels, eventTime, logTimeline, mergeLogPages, toggleLevel } from './timeline';

describe('Orchard log timeline', () => {
  const { lines, histogram } = logs();
  it('keeps the aggregate separate from the loaded sample', () => {
    const all = logTimeline(histogram, lines, '21:40:00', false, allLevels);
    expect(all.bars).toHaveLength(48);
    expect(all.bars[0]?.label).toBe('21:40');
    expect(all.bars.at(-1)?.label).toBe('21:10');
    expect(all.bars.at(-1)?.info).toBe(histogram.buckets[47]?.info);
    const edge = lines.filter((l) => l.hostId === 'edge');
    const sample = logTimeline(histogram, edge, '21:40:00', true, allLevels);
    expect(sample.bars.flatMap((b) => b.items)).toHaveLength(edge.length);
    expect(sample.bars.at(-1)?.warn).toBe(2);
    expect(sample.bars.at(-1)?.info).toBe(1);
    expect(eventTime('21:39:58')).toBe('21:39:58');
  });
  it('handles midnight, UTC dates, exact boundaries and expired rows', () => {
    const line = lines[0];
    if (!line) throw new Error('Missing fixture');
    const times = [
      '2026-04-09T22:40Z',
      '2026-04-10T00:00Z',
      '2026-04-10T22:40Z',
      '2026-04-09T22:39Z',
      '2026-04-10T22:41Z',
    ];
    const data = times.map((time) => ({ ...line, time }));
    const { bars } = logTimeline(histogram, data, Date.parse('2026-04-10T22:40Z'), true, allLevels);
    expect(bars.flatMap((b) => b.items)).toHaveLength(3);
    expect(bars[0]?.items[0]?.time).toBe(times[0]);
    expect(bars.at(-1)?.items[0]?.time).toBe(times[2]);
    const yesterday = logTimeline(histogram, [{ ...line, time: '23:58:59' }], '00:10:00', true, allLevels);
    expect(yesterday.bars.at(-1)?.items).toHaveLength(1);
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
