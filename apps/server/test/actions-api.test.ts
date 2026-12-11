import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../src/api';
import { newCredential, writePrivate } from '../src/auth';
import { parseConfig } from '../src/config';
import { Keepwatch } from '../src/store/snapshot';

const post = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

const mutating: [string, unknown][] = [
  ['/api/actions/plan', { runbookId: 'snapshot', hostId: 'pve:qemu:701', params: {} }],
  ['/api/actions/run', { planId: 'plan-x' }],
  ['/api/actions/runs/run-x/rollback', {}],
  ['/api/actions/runs/run-x/cancel', {}],
  ['/api/approvals/approval-x', { decision: 'approve' }],
  ['/api/backups/backup:pve:qemu:701/cloud', { enabled: true }],
];

test('live actions are refused until an owner password is set', async () => {
  const watch = new Keepwatch(
    parseConfig('mode: live\nactions: {enabled: true}\ncollectors: {checks: {enabled: false}}'),
    { memory: true },
  );
  const api = createApi(watch);
  try {
    for (const [path, body] of mutating) {
      const response = await api.request(path, post(body));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'Set an owner password before using actions' });
    }
    // Reading is still fine.
    expect((await api.request('/api/actions')).status).toBe(200);
  } finally {
    await watch.close();
  }
});

test('with an owner password, a signed-in owner reaches the engine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-actions-api-'));
  const password = newCredential();
  writePrivate(
    join(dir, 'password.hash'),
    await Bun.password.hash(password, { algorithm: 'argon2id', memoryCost: 1024, timeCost: 2 }),
  );
  const watch = new Keepwatch(
    parseConfig(`mode: live
server: {data_dir: ${dir}}
auth: {password_hash_file: ${join(dir, 'password.hash')}}
actions: {enabled: true}
collectors: {checks: {enabled: false}}`),
    { memory: true },
  );
  const api = createApi(watch);
  try {
    const login = await api.request('/api/auth/login', post({ password }));
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    for (const [path, body] of mutating) {
      const response = await api.request(path, {
        ...post(body),
        headers: { 'Content-Type': 'application/json', cookie },
      });
      // Past the owner check: the engine answers (unknown host, plan, run or approval; cloud backup off in config).
      expect([404, 409]).toContain(response.status);
    }
  } finally {
    await watch.close();
    await rm(dir, { recursive: true });
  }
});

test('the cloud switch runs a simulated cloud-backup in demo mode', async () => {
  const watch = new Keepwatch(parseConfig(''), { memory: true });
  const api = createApi(watch);
  try {
    const response = await api.request('/api/backups/backup:demo/cloud', post({ enabled: true }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ runbookId: 'cloud-backup', requestedBy: 'owner' });
    expect((await api.request('/api/backups/backup:demo/cloud', post({ enabled: 'yes' }))).status).toBe(400);
  } finally {
    await watch.close();
  }
});
