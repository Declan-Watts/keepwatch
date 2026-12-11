import { expect, test } from 'bun:test';
import type { Fetch } from '../src/collectors/http';
import { countDrops, proxmoxFirewallCollector } from '../src/collectors/proxmox-firewall';
import { parseConfig } from '../src/config';

const now = new Date('2026-10-15T11:00:00Z');
const since = Math.floor(now.getTime() / 1000) - 86400;

// Synthetic recorded responses; names and addresses are invented.
const recorded = (clusterEnabled: number): Record<string, unknown> => ({
  '/cluster/firewall/options': { enable: clusterEnabled, policy_in: 'DROP', policy_out: 'ACCEPT' },
  '/cluster/firewall/groups': [{ group: 'web' }],
  '/cluster/firewall/groups/web': [
    { pos: 0, type: 'in', action: 'ACCEPT', dport: '443', proto: 'tcp', enable: 1 },
    { pos: 1, type: 'in', action: 'ACCEPT', macro: 'HTTP', enable: 0 },
  ],
  '/cluster/firewall/rules': [
    { pos: 0, type: 'in', action: 'ACCEPT', source: '+lan', dport: '8006', proto: 'tcp', comment: 'admin', enable: 1 },
  ],
  '/nodes': [
    { node: 'alpha', status: 'online' },
    { node: 'beta', status: 'offline' },
  ],
  '/cluster/resources?type=vm': [
    { node: 'alpha', vmid: 101, type: 'qemu', name: 'proxy' },
    { node: 'alpha', vmid: 201, type: 'lxc', name: 'notes' },
    { node: 'alpha', vmid: 9000, type: 'qemu', template: 1 },
    { node: 'beta', vmid: 301, type: 'qemu', name: 'offline-guest' },
  ],
  '/nodes/alpha/firewall/options': {},
  '/nodes/alpha/firewall/rules': [{ pos: 0, type: 'in', action: 'DROP', source: '198.51.100.0/24', enable: 1 }],
  [`/nodes/alpha/firewall/log?limit=1000&since=${since}`]: [],
  '/nodes/alpha/qemu/101/firewall/options': { enable: 1, policy_in: 'REJECT' },
  '/nodes/alpha/qemu/101/firewall/rules': [
    { pos: 0, type: 'group', action: 'web', enable: 1 },
    { pos: 1, type: 'out', action: 'DROP', dest: '192.168.77.40', dport: '445', proto: 'tcp', enable: 1 },
    { pos: 2, type: 'in', action: 'ACCEPT', macro: 'SSH', enable: 0 },
  ],
  [`/nodes/alpha/qemu/101/firewall/log?limit=1000&since=${since}`]: [
    { n: 1, t: '101 4 tap101i0-IN 15/Oct/2026:12:30:00 +0200 policy REJECT: IN=fwbr101i0 PROTO=TCP DPT=22' },
    { n: 2, t: '101 4 tap101i0-IN 15/Oct/2026:12:31:00 +0200 policy DROP: IN=fwbr101i0 PROTO=TCP DPT=23' },
    { n: 3, t: '101 4 tap101i0-IN 13/Oct/2026:12:31:00 +0200 policy DROP: IN=fwbr101i0 PROTO=TCP DPT=23' },
    { n: 4, t: '101 6 tap101i0-IN 15/Oct/2026:12:32:00 +0200 ACCEPT: IN=fwbr101i0 PROTO=TCP DPT=443' },
  ],
  '/nodes/alpha/lxc/201/firewall/options': {},
});

const config = () => {
  const { proxmox } = parseConfig(`
    collectors:
      proxmox:
        enabled: true
        url: https://orbit.example.test:8006
        token_file: env:KEEPWATCH_FAKE_PVE
  `).collectors;
  if (!proxmox.enabled) throw new Error('Invalid fixture config');
  process.env.KEEPWATCH_FAKE_PVE = 'example@pve!observer=fixture-placeholder';
  return proxmox;
};

const run = async (clusterEnabled: number) => {
  const fixtures = recorded(clusterEnabled);
  const calls: string[] = [];
  const fetcher: Fetch = async (target, options) => {
    expect(options?.method).toBe('GET');
    const url = new URL(target);
    const path = url.pathname.slice('/api2/json'.length) + url.search;
    calls.push(path);
    if (!(path in fixtures)) throw new Error(`Unexpected mock GET ${path}`);
    return Response.json({ data: fixtures[path] });
  };
  const result = await proxmoxFirewallCollector(config(), fetcher).run({
    now,
    signal: new AbortController().signal,
    hosts: () => [],
    apps: () => [],
  });
  return { result, calls };
};

test('reads cluster, node and guest firewall rules with GET only and expands security groups', async () => {
  const { result, calls } = await run(1);
  expect(calls.some((path) => path.includes('/beta/'))).toBe(false);
  expect(calls.some((path) => path.includes('/lxc/201/firewall/rules'))).toBe(false);
  expect(calls.some((path) => path.includes('9000'))).toBe(false);
  const rules = result.network?.firewall ?? [];
  expect(rules.map((r) => [r.id, r.hostId, r.direction, r.action, r.from, r.to, r.port, r.hits24h, r.note])).toEqual([
    ['pve:cluster:0', undefined, 'in', 'allow', '+lan', 'any', '8006/tcp', undefined, 'admin'],
    ['pve:alpha:0', 'pve:node:alpha', 'in', 'deny', '198.51.100.0/24', 'pve:node:alpha', 'any', undefined, undefined],
    ['pve:101:0.0', 'pve:qemu:101', 'in', 'allow', 'any', 'pve:qemu:101', '443/tcp', undefined, 'group web'],
    ['pve:101:1', 'pve:qemu:101', 'out', 'deny', 'pve:qemu:101', '192.168.77.40', '445/tcp', undefined, undefined],
    ['pve:101:policy-in', 'pve:qemu:101', 'in', 'deny', 'any', 'pve:qemu:101', 'any', 2, 'default policy'],
  ]);
  expect(rules.every((r) => r.where === 'hypervisor')).toBe(true);
  expect(result.network?.blocked).toEqual([{ kind: 'Hypervisor firewall', count: 2 }]);
  expect(result.items).toBe('5 rules');
});

test('reports a cluster-wide firewall that is off without reading further', async () => {
  const { result, calls } = await run(0);
  expect(calls).toEqual(['/cluster/firewall/options']);
  expect(result.network?.firewall).toEqual([]);
  expect(result.warning).toContain('off');
});

test('counts only drops and rejects inside the last 24 hours', () => {
  expect(
    countDrops(
      [
        { t: '1 4 x 15/Oct/2026:10:59:00 +0000 policy DROP: SRC=203.0.113.9' },
        { t: '1 4 x 14/Oct/2026:10:59:00 +0000 policy DROP: SRC=203.0.113.9' },
        { t: '1 4 x 15/Oct/2026:10:59:00 +0100 REJECT: SRC=203.0.113.9' },
        { t: 'no timestamp DROP: SRC=203.0.113.9' },
      ],
      now,
    ),
  ).toBe(2);
});
