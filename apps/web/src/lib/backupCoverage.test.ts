import { describe, expect, it } from 'bun:test';
import { backups } from '@keepwatch/fixtures/api';
import { cloudTarget, coverageGroups, itemLabel, nightHistory, storedAt } from './backupCoverage';

describe('backup coverage', () => {
  it('aligns incomplete histories to today without inventing missed nights', () => {
    expect(nightHistory('10')).toEqual([...Array(12).fill('unknown'), 'copy', 'none']);
    expect(nightHistory('000000000000001').at(-1)).toBe('copy');
    expect(nightHistory('')).toHaveLength(14);
  });
  it('groups all sources and orders gaps without mutating the query', () => {
    const { items } = backups();
    const before = items.map((i) => i.id);
    const gaps = coverageGroups(items, true, 'size');
    expect(gaps.map(([group, rows]) => [group, rows.map(itemLabel)])).toEqual([
      ['NAS shares', ['archive']],
      ['Virtual machines', ['games · VM 110', 'media · VM 104']],
    ]);
    expect(coverageGroups(items, false, 'gaps')[0]?.[1]?.[0]?.id).toBe('b-archive');
    expect(items.map((i) => i.id)).toEqual(before);
  });
  it('keeps unknown coverage out of confirmed gaps', () => {
    const item = backups().items[0];
    if (!item) throw Error('Missing fixture');
    const unknown = { ...item, status: 'unknown' as const, localCopies: [], cloud: false };
    expect(coverageGroups([unknown], true, 'source')).toEqual([]);
    expect(coverageGroups([unknown], false, 'source')).toHaveLength(1);
    const paused = { ...item, localCopies: [], cloud: null, cloudSync: false, cloudLastGood: '2026-12-10T09:00:00Z' };
    expect(coverageGroups([paused], true, 'source')).toEqual([]);
    expect(coverageGroups([paused], false, 'source')).toHaveLength(1);
  });
  it('only attributes cloud copies to an unambiguous destination', () => {
    const { items, destinations } = backups();
    const cloud = cloudTarget(destinations);
    const photos = items.find((b) => b.id === 'b-photos');
    if (!cloud || !photos) throw Error('Missing demo backup');
    expect(storedAt(photos, cloud, destinations)).toBe(true);
    expect(storedAt(photos, cloud, [...destinations, { ...cloud, id: 'other' }])).toBe(false);
    expect(cloudTarget(destinations.filter((d) => d.kind !== 'cloud'))).toBeUndefined();
  });
});
