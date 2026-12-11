import { expect, test } from 'bun:test';
import type { Fetch } from '../src/collectors/http';
import { proxmoxCollector } from '../src/collectors/proxmox';
import { parseConfig } from '../src/config';
import recorded from './fixtures/proxmox.json';

test('collects synthetic Proxmox data using GET, per-source TLS, and a token header', async () => {
  const { proxmox } = parseConfig(`
    collectors:
      proxmox:
        enabled: true
        url: https://orbit.example.test:8006
        token_file: env:KEEPWATCH_FAKE_PVE
        insecure_tls: true
  `).collectors;
  if (!proxmox.enabled) throw new Error('Invalid fixture config');
  process.env.KEEPWATCH_FAKE_PVE = 'example@pve!observer=fixture-placeholder';
  const calls: string[] = [];
  const fetcher: Fetch = async (target, options) => {
    expect(options?.method).toBe('GET');
    expect(options?.redirect).toBe('error');
    expect(options?.tls?.rejectUnauthorized).toBe(false);
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'PVEAPIToken=example@pve!observer=fixture-placeholder',
    );
    const url = new URL(target);
    expect(url.hostname).toBe('orbit.example.test');
    const path = url.pathname.slice('/api2/json'.length) + url.search;
    calls.push(path);
    const fixtures: Record<string, unknown> = recorded;
    if (!(path in fixtures)) throw new Error(`Unexpected mock GET ${path}`);
    return Response.json({ data: fixtures[path] });
  };
  try {
    const now = new Date('2026-10-15T11:00:00Z');
    const result = await proxmoxCollector(proxmox, 'UTC', fetcher).run({
      now,
      signal: new AbortController().signal,
      hosts: () => [],
      apps: () => [],
    });
    expect(calls.toSorted()).toEqual(Object.keys(recorded).toSorted());
    expect(result.hosts).toHaveLength(3);
    expect(result.hosts?.[0]).toMatchObject({ kind: 'hypervisor', cpuPct: 25, status: 'crit' });
    expect(result.hosts?.[1]).toMatchObject({
      id: 'pve:qemu:701',
      kind: 'vm',
      status: 'ok',
      ip: '192.0.2.71',
      pending: [
        { hostId: 'pve:qemu:701', key: 'memory', from: '6144', to: '8192', label: 'Memory 6 → 8 GB' },
        { hostId: 'pve:qemu:701', key: 'cipassword', label: 'Configuration change pending' },
      ],
      snapshots: [{ name: 'before-test', time: '2026-10-15T02:30:00.000Z' }],
    });
    expect(JSON.stringify(result)).not.toContain('fixture-placeholder');
    expect(result.hosts?.[2]).toMatchObject({ kind: 'lxc', status: 'down', ip: '192.0.2.72' });
    expect(result.metrics).toContainEqual({
      hostId: 'pve:qemu:701',
      metric: 'cpu',
      ts: now.getTime() / 1000,
      value: 12,
    });
    expect(result.hourly?.find(({ metric, value }) => metric === 'cpu' && value === 20)).toBeDefined();
    expect(result.backups?.jobs[0]).toMatchObject({
      item: 'comet-test',
      status: 'ok',
      durationSeconds: 90,
      destination: 'archive-test',
    });
    expect(result.backups?.items[0]).toMatchObject({
      localCopies: ['archive-test'],
      lastGood: '2026-10-15T02:31:30.000Z',
      sizeBytes: 12345678,
      nights: '00000000000001',
    });
    expect(result.backups?.items[1]).toMatchObject({
      status: 'crit',
      localCopies: [],
      note: 'Scheduled backup to archive-test (daily)',
    });
  } finally {
    delete process.env.KEEPWATCH_FAKE_PVE;
  }
});
