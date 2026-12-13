import { expect, test } from 'bun:test';
import type { HostSummary } from '@keepwatch/shared';
import { compareGroups, reading } from './hostComparison';

const guests: HostSummary[] = [
  { id: 'a', name: 'VM', kind: 'vm', status: 'down', cpuPct: 90 },
  { id: 'b', name: 'Sensor', kind: 'device', status: 'ok', disk: { used: 1, total: 0 } },
  { id: 'c', name: 'Backup', kind: 'nas', status: 'warn', cpuPct: 0, disk: { used: 40, total: 50 } },
  { id: 'd', name: 'Node', kind: 'hypervisor', status: 'ok', cpuPct: 13 },
];
test('keeps hosts with missing samples below measured zero without mutating inventory', () => {
  expect(compareGroups(guests, 'CPU')[0]?.rows.map((h) => h.id)).toEqual(['d', 'c', 'a', 'b']);
  expect(compareGroups(guests, 'By host').map((g) => g.rows.map((h) => h.id))).toEqual([
    ['a', 'd'],
    ['b', 'c'],
  ]);
});
test('ignores invalid sizes, distinguishes utilization from free capacity', () => {
  const [device, nas] = guests.slice(1);
  if (!device || !nas) throw Error('missing fixture');
  expect(reading(device, 'Disk')).toBeUndefined();
  expect(reading(nas, 'Disk')).toEqual(80);
});
