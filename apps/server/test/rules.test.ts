import { expect, test } from 'bun:test';
import { linearDrift, ruleFindings } from '../src/rules';
import { DAY } from '../src/time';

test('rules carry evidence for outages, disk thresholds, pending changes, and backups', () => {
  const findings = ruleFindings(
    [
      {
        id: 'vm',
        name: 'Invented VM',
        kind: 'vm',
        status: 'down',
        disk: { used: 96, total: 100 },
        pools: [{ id: 'vault', name: 'Vault', type: 'dir', status: 'warn', usage: { used: 91, total: 100 } }],
        pending: [{ hostId: 'vm', key: 'memory', label: 'Memory 6 → 8 GB' }],
        volumes: [
          {
            id: 'data',
            name: 'Data',
            layout: 'RAID 0',
            redundancy: false,
            usage: { used: 30, total: 100 },
            status: 'warn',
          },
        ],
      },
    ],
    [
      {
        id: 'probe',
        name: 'Invented site',
        hostId: 'vm',
        kind: 'http',
        target: 'https://status.example.test',
        status: 'down',
        days: '-',
      },
    ],
    [
      { id: 'item', name: 'Invented VM', group: 'VMs', localCopies: [], cloud: false, status: 'crit', nights: '0' },
      {
        id: 'unknown',
        name: 'Unknown inventory',
        group: 'VMs',
        localCopies: [],
        cloud: false,
        status: 'unknown',
        nights: '0',
      },
    ],
  );
  expect(findings.map(({ title, severity }) => [title, severity])).toEqual([
    ['Invented VM down', 'crit'],
    ['Invented VM disk 96% full', 'crit'],
    ['Invented VM / Vault 91% full', 'warn'],
    ['Invented VM changes pending', 'warn'],
    ['Data lacks redundancy', 'warn'],
    ['Invented site down', 'crit'],
    ['Invented VM never backed up', 'warn'],
  ]);
  expect(findings.find(({ id }) => id === 'check:probe:down')?.hostId).toBe('vm');
  expect(findings.every(({ basedOn, link }) => basedOn.length > 0 && link !== undefined)).toBe(true);
});

test('drift fits actual sample positions and projects a disk threshold across gaps', () => {
  const result = linearDrift(
    'vm',
    'diskPct',
    'Disk used',
    '%',
    {
      stepSeconds: DAY,
      values: [79, null, 81, 82, 83, null, 85, null, 87],
    },
    95,
  );
  expect(result?.etaDays).toBeCloseTo(8);
  expect(result?.direction).toBe('worse');
  const falling = linearDrift('vm', 'diskPct', 'Disk used', '%', { stepSeconds: DAY, values: [81, 80, 79] }, 95);
  expect(falling?.direction).toBe('better');
  expect(falling?.etaDays).toBeUndefined();
});
