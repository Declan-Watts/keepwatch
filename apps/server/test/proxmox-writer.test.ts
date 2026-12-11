import { expect, test } from 'bun:test';
import { createProxmoxWriter, refusingWriter, rollbackTo, snapshotName } from '../src/actions/proxmox-writer';
import type { GuestTarget, ProxmoxWriter } from '../src/actions/types';
import type { Fetch } from '../src/collectors/http';
import { parseConfig } from '../src/config';

const source = parseConfig(`
  collectors:
    proxmox:
      enabled: true
      url: https://orbit.example.test:8006
      token_file: env:KEEPWATCH_FAKE_PVE_WRITER
      insecure_tls: true
`).collectors.proxmox;
if (!source.enabled) throw new Error('Invalid fixture config');
const proxmox = source;
process.env.KEEPWATCH_FAKE_PVE_WRITER = 'example@pve!writer=fixture-placeholder';

const vm: GuestTarget = { node: 'orbit', kind: 'qemu', vmid: 701, hostId: 'pve:qemu:701', name: 'alpha' };
const ct: GuestTarget = { node: 'orbit', kind: 'lxc', vmid: 702, hostId: 'pve:lxc:702', name: 'beta' };
const UPID = 'UPID:orbit:00001234:00005678:65000000:qmstart:701:example@pve!writer:';
const GIB = 1024 ** 3;

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

function recorder(responses: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const fetcher: Fetch = async (target, options) => {
    expect(options?.redirect).toBe('error');
    expect(options?.tls?.rejectUnauthorized).toBe(false);
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'PVEAPIToken=example@pve!writer=fixture-placeholder',
    );
    const url = new URL(target);
    expect(url.hostname).toBe('orbit.example.test');
    const path = url.pathname.slice('/api2/json'.length) + url.search;
    const method = options?.method ?? 'GET';
    calls.push({ method, path, body: options?.body ? JSON.parse(String(options.body)) : undefined });
    const key = `${method} ${path}`;
    return Response.json({ data: key in responses ? responses[key] : UPID });
  };
  return { calls, writer: createProxmoxWriter(proxmox, fetcher, { pollMs: 1 }) };
}

test('power and snapshot calls use the exact Proxmox endpoints', async () => {
  const { calls, writer } = recorder();
  expect(await writer.start(vm)).toBe(UPID);
  await writer.shutdown(ct, 120);
  await writer.stop(vm);
  await writer.snapshot(vm, 'kw-20261211-0930', 'Keepwatch manual snapshot');
  await writer.rollback(vm, 'kw-20261211-0930');
  await writer.deleteSnapshot(ct, 'kw-20261211-0930');
  expect(calls).toEqual([
    { method: 'POST', path: '/nodes/orbit/qemu/701/status/start' },
    { method: 'POST', path: '/nodes/orbit/lxc/702/status/shutdown', body: { timeout: 120 } },
    { method: 'POST', path: '/nodes/orbit/qemu/701/status/stop' },
    {
      method: 'POST',
      path: '/nodes/orbit/qemu/701/snapshot',
      body: { snapname: 'kw-20261211-0930', description: 'Keepwatch manual snapshot' },
    },
    { method: 'POST', path: '/nodes/orbit/qemu/701/snapshot/kw-20261211-0930/rollback' },
    { method: 'DELETE', path: '/nodes/orbit/lxc/702/snapshot/kw-20261211-0930' },
  ]);
});

test('refuses snapshots Keepwatch did not make', async () => {
  const { calls, writer } = recorder();
  await expect(writer.deleteSnapshot(vm, 'before-upgrade')).rejects.toThrow('kw-');
  await expect(writer.rollback(vm, 'nightly')).rejects.toThrow('kw-');
  await expect(writer.snapshot(vm, 'kw-../../x', 'x')).rejects.toThrow('kw-');
  expect(calls).toEqual([]);
});

test('resize reads the current size and only grows', async () => {
  const config = { 'GET /nodes/orbit/qemu/701/config': { scsi0: 'local-lvm:vm-701-disk-0,size=750G,ssd=1' } };
  const { calls, writer } = recorder({ ...config, 'PUT /nodes/orbit/qemu/701/resize': null });
  await writer.resizeDisk(vm, 'scsi0', '1000G', 750 * GIB);
  await writer.resizeDisk(vm, 'scsi0', '+250G', 750 * GIB);
  expect(calls).toEqual([
    { method: 'GET', path: '/nodes/orbit/qemu/701/config' },
    { method: 'PUT', path: '/nodes/orbit/qemu/701/resize', body: { disk: 'scsi0', size: '1000G' } },
    { method: 'GET', path: '/nodes/orbit/qemu/701/config' },
    { method: 'PUT', path: '/nodes/orbit/qemu/701/resize', body: { disk: 'scsi0', size: '+250G' } },
  ]);
  await expect(writer.resizeDisk(vm, 'scsi0', '500G', 750 * GIB)).rejects.toThrow('Disks only grow');
  await expect(writer.resizeDisk(vm, 'scsi0', '750G', 750 * GIB)).rejects.toThrow('Disks only grow');
  await expect(writer.resizeDisk(vm, 'scsi0', '-10G', 750 * GIB)).rejects.toThrow('Invalid disk size');
  await expect(writer.resizeDisk(vm, 'net0', '+1G', 750 * GIB)).rejects.toThrow('Unknown disk');
  // The guest saw a 32 GB disk: scsi0 (750 GB) is some other disk, so nothing is resized.
  await expect(writer.resizeDisk(vm, 'scsi0', '1000G', 32 * GIB)).rejects.toThrow('not the disk the guest sees');
  expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
});

test('LXC resize waits for the returned task', async () => {
  const { calls, writer } = recorder({
    'GET /nodes/orbit/lxc/702/config': { rootfs: 'local-lvm:vm-702-disk-0,size=8G' },
    [`GET /nodes/orbit/tasks/${encodeURIComponent(UPID)}/status`]: { status: 'stopped', exitstatus: 'OK' },
  });
  await writer.resizeDisk(ct, 'rootfs', '16G', 8 * GIB);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
    'GET /nodes/orbit/lxc/702/config',
    'PUT /nodes/orbit/lxc/702/resize',
    `GET /nodes/orbit/tasks/${encodeURIComponent(UPID)}/status`,
  ]);
});

test('config writes use the allow-list and the right verb per kind', async () => {
  const { calls, writer } = recorder({
    'POST /nodes/orbit/qemu/701/config': null,
    'PUT /nodes/orbit/lxc/702/config': null,
  });
  await writer.setConfig(vm, { memory: 12288, cores: '4' });
  await writer.setConfig(ct, { onboot: 1, cpulimit: 2 });
  expect(calls).toEqual([
    { method: 'POST', path: '/nodes/orbit/qemu/701/config', body: { memory: 12288, cores: 4 } },
    { method: 'PUT', path: '/nodes/orbit/lxc/702/config', body: { onboot: 1, cpulimit: 2 } },
  ]);
  await expect(writer.setConfig(vm, { net0: 'virtio,bridge=vmbr1' })).rejects.toThrow('not allowed');
  await expect(writer.setConfig(vm, { memory: 4096, hookscript: 'local:snippets/x' })).rejects.toThrow('not allowed');
  await expect(writer.setConfig(vm, { onboot: 7 })).rejects.toThrow('Invalid value');
  await expect(writer.setConfig(vm, {})).rejects.toThrow('No config changes');
  expect(calls).toHaveLength(2);
});

test('waitTask polls until stopped and is capped', async () => {
  let polls = 0;
  const fetcher: Fetch = async () => {
    polls++;
    return Response.json({ data: polls < 3 ? { status: 'running' } : { status: 'stopped', exitstatus: 'OK' } });
  };
  const writer = createProxmoxWriter(proxmox, fetcher, { pollMs: 1 });
  expect(await writer.waitTask('orbit', UPID, 5000)).toEqual({ ok: true, exit: 'OK' });
  expect(polls).toBe(3);

  const stuck = createProxmoxWriter(proxmox, async () => Response.json({ data: { status: 'running' } }), {
    pollMs: 1,
  });
  expect(await stuck.waitTask('orbit', UPID, 20)).toEqual({ ok: false, exit: 'timeout' });
  await expect(stuck.waitTask('orbit', 'not-a-upid', 20)).rejects.toThrow('Invalid task id');
});

test('rejects bad targets before any request', async () => {
  const { calls, writer } = recorder();
  await expect(writer.start({ ...vm, node: '../cluster' })).rejects.toThrow('Invalid Proxmox node name');
  await expect(writer.start({ ...vm, vmid: -1 })).rejects.toThrow('Invalid VM ID');
  await expect(writer.shutdown(vm, 0)).rejects.toThrow('timeout');
  expect(calls).toEqual([]);
});

test('snapshot names are unique, UTC and fit the kw- pattern', () => {
  const now = new Date('2026-12-11T09:05:07Z');
  expect(snapshotName(now, 'a1b2')).toBe('kw-20261211-090507-a1b2');
  const names = new Set(Array.from({ length: 50 }, () => snapshotName(now)));
  expect(names.size).toBeGreaterThan(45);
  for (const name of names) expect(name).toMatch(/^kw-\d{8}-\d{6}-[0-9a-f]{4}$/);
});

test('rollbackTo starts a guest that was running and fails if it does not come back', async () => {
  const calls: string[] = [];
  let startOk = true;
  const writer: ProxmoxWriter = {
    ...refusingWriter('Not in this test'),
    rollback: async (_t: GuestTarget, name: string) => {
      calls.push(`rollback ${name}`);
      return 'UPID:rollback';
    },
    start: async () => {
      calls.push('start');
      return 'UPID:start';
    },
    waitTask: async (_node: string, id: string) =>
      id === 'UPID:start' && !startOk ? { ok: false, exit: 'start failed' } : { ok: true, exit: 'OK' },
  };
  await rollbackTo(writer, vm, 'kw-x', true);
  expect(calls).toEqual(['rollback kw-x', 'start']);
  await rollbackTo(writer, vm, 'kw-x', false);
  expect(calls).toEqual(['rollback kw-x', 'start', 'rollback kw-x']);
  startOk = false;
  await expect(rollbackTo(writer, vm, 'kw-x', true)).rejects.toThrow('the guest did not start');
});
