/**
 * The only Proxmox writes Keepwatch makes (an allow-list, no generic request method). Same token and TLS handling as
 * the Proxmox collector. Owner: Builder G.
 *
 * Refuses: shrinking disks, snapshots without the `kw-` prefix, config keys outside the hardware allow-list.
 */
import { randomBytes } from 'node:crypto';
import type { HostDetail } from '@keepwatch/shared';
import { z } from 'zod';
import { type Fetch, sourceJson } from '../collectors/http';
import type { ProxmoxConfig } from '../collectors/proxmox';
import { readSecret } from '../config';
import type { GuestTarget, ProxmoxWriter } from './types';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type PveRequest = <T>(
  method: Method,
  path: string,
  schema: z.ZodType<T>,
  body?: Record<string, unknown>,
) => Promise<T>;

export interface PveOptions {
  /** Delay between task/exec status polls. */
  pollMs?: number;
}

const segment = encodeURIComponent;
/** Keepwatch's own snapshots. Proxmox snapshot names: a letter, then letters, digits, `_` or `-`, max 40. */
export const SNAPSHOT_PREFIX = 'kw-';
const ownName = /^kw-[A-Za-z0-9_-]{1,37}$/;
const MAX_WAIT_MS = 30 * 60_000;
const TASK_MS = 10 * 60_000;
const START_MS = 2 * 60_000;

/** A unique Keepwatch snapshot name, `kw-YYYYMMDD-HHMMSS-<4 hex>` in UTC (23 chars). */
export function snapshotName(now: Date, suffix = randomBytes(2).toString('hex')) {
  const iso = now.toISOString();
  return `kw-${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}-${suffix}`;
}

/** Collector status that means the guest is up. */
export const isRunning = (host: HostDetail) => host.status === 'ok' || host.status === 'warn' || host.status === 'crit';

/**
 * Roll back to a `kw-` snapshot. Keepwatch snapshots are disk-only, so the guest is stopped afterwards: start it again
 * when it was running before, and fail if it doesn't come back.
 */
export async function rollbackTo(proxmox: ProxmoxWriter, target: GuestTarget, name: string, wasRunning: boolean) {
  const rolled = await proxmox.waitTask(target.node, await proxmox.rollback(target, name), TASK_MS);
  if (!rolled.ok) throw new Error(`Rollback failed: ${rolled.exit ?? 'unknown'}`);
  if (!wasRunning) return;
  const started = await proxmox.waitTask(target.node, await proxmox.start(target), START_MS);
  if (!started.ok) throw new Error(`Rolled back, but the guest did not start: ${started.exit ?? 'unknown'}`);
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'));
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      reject(new Error('Cancelled'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });

/** Authenticated JSON requests to the Proxmox API (token read per request so rotation works). */
export function pveRequest(config: ProxmoxConfig, fetcher: Fetch = fetch): PveRequest {
  const base = config.url.replace(/\/$/, '').replace(/\/api2\/json$/, '');
  return async (method, path, schema, body) => {
    const token = await readSecret(config.token_file);
    if (!/^[^\s!=]+![^\s!=]+=[^\s]+$/.test(token)) throw new Error('Invalid Proxmox token format');
    const headers: Record<string, string> = { Authorization: `PVEAPIToken=${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    return sourceJson(
      'Proxmox',
      fetcher,
      `${base}/api2/json${path}`,
      z.object({ data: schema }).transform(({ data }) => data),
      new AbortController().signal,
      {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        tls: config.insecure_tls ? { rejectUnauthorized: false } : undefined,
      },
    );
  };
}

export function guestPath(target: GuestTarget) {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(target.node)) throw new Error('Invalid Proxmox node name');
  if (!Number.isSafeInteger(target.vmid) || target.vmid < 1) throw new Error('Invalid VM ID');
  if (target.kind !== 'qemu' && target.kind !== 'lxc') throw new Error('Invalid guest kind');
  return `/nodes/${segment(target.node)}/${target.kind}/${target.vmid}`;
}

const upid = z.string().startsWith('UPID:');

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
/** Bytes for a Proxmox size ("32G", "512M", "1T"; bare numbers are bytes). */
export function sizeBytes(value: string) {
  const match = /^(\d+(?:\.\d+)?)([KMGT])?$/.exec(value);
  if (!match) return;
  return Number(match[1]) * (UNITS[match[2] ?? ''] ?? 1);
}

const diskKey = { qemu: /^(?:scsi|virtio|sata|ide)\d{1,2}$/, lxc: /^(?:rootfs|mp\d{1,3})$/ };

/** Allowed config keys and their value checks. Never network, storage, users or permissions. */
const CONFIG_KEYS: Record<string, (value: number) => boolean> = {
  memory: (v) => Number.isInteger(v) && v >= 16,
  balloon: (v) => Number.isInteger(v) && v >= 0,
  cores: (v) => Number.isInteger(v) && v >= 1 && v <= 512,
  sockets: (v) => Number.isInteger(v) && v >= 1 && v <= 16,
  cpulimit: (v) => v >= 0 && v <= 512,
  onboot: (v) => v === 0 || v === 1,
};

export function createProxmoxWriter(
  config: ProxmoxConfig,
  fetcher: Fetch = fetch,
  options: PveOptions = {},
): ProxmoxWriter {
  const request = pveRequest(config, fetcher);
  const pollMs = options.pollMs ?? 1000;
  const status = async (target: GuestTarget, action: string, body?: Record<string, unknown>) =>
    request('POST', `${guestPath(target)}/status/${action}`, upid, body);
  const ownSnapshot = (name: string) => {
    if (!ownName.test(name)) throw new Error('Keepwatch only touches its own kw- snapshots');
    return segment(name);
  };

  const writer: ProxmoxWriter = {
    start: (target) => status(target, 'start'),
    shutdown(target, timeoutSeconds) {
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) {
        return Promise.reject(new Error('Shutdown timeout must be 1–3600 s'));
      }
      return status(target, 'shutdown', { timeout: timeoutSeconds });
    },
    stop: (target) => status(target, 'stop'),
    async snapshot(target, name, description) {
      ownSnapshot(name);
      const text = description.replace(/[\r\n]+/g, ' ').slice(0, 200);
      return request('POST', `${guestPath(target)}/snapshot`, upid, { snapname: name, description: text });
    },
    async rollback(target, name) {
      return request('POST', `${guestPath(target)}/snapshot/${ownSnapshot(name)}/rollback`, upid);
    },
    async deleteSnapshot(target, name) {
      return request('DELETE', `${guestPath(target)}/snapshot/${ownSnapshot(name)}`, upid);
    },
    async resizeDisk(target, disk, size, expectBytes) {
      const path = guestPath(target);
      if (!diskKey[target.kind].test(disk)) throw new Error('Unknown disk');
      const relative = size.startsWith('+');
      const wanted = sizeBytes(relative ? size.slice(1) : size);
      if (wanted === undefined) throw new Error('Invalid disk size');
      const current = await request('GET', `${path}/config`, z.record(z.string(), z.unknown()));
      const entry = current[disk];
      const now = typeof entry === 'string' ? sizeBytes(/(?:^|,)size=([^,]+)/.exec(entry)?.[1] ?? '') : undefined;
      if (now === undefined) throw new Error('Disk not found');
      // The guest saw `expectBytes` when the plan was made: any other size means it's another disk (or it changed).
      if (now !== expectBytes) throw new Error(`${disk} is not the disk the guest sees; nothing changed`);
      if (relative ? wanted <= 0 : wanted <= now) throw new Error('Disks only grow');
      const task = await request('PUT', `${path}/resize`, z.string().nullish(), { disk, size });
      if (task?.startsWith('UPID:')) await mustFinish(target.node, task);
    },
    async setConfig(target, changes) {
      const entries = Object.entries(changes);
      if (!entries.length) throw new Error('No config changes');
      const body: Record<string, number> = {};
      for (const [key, raw] of entries) {
        const check = CONFIG_KEYS[key];
        if (!check) throw new Error(`Config key not allowed: ${key}`);
        const value = typeof raw === 'number' ? raw : Number(raw);
        if (!Number.isFinite(value) || !check(value)) throw new Error(`Invalid value for ${key}`);
        body[key] = value;
      }
      const path = `${guestPath(target)}/config`;
      // QEMU's POST is the async variant (may return a task); LXC only has PUT.
      const task = await request(target.kind === 'qemu' ? 'POST' : 'PUT', path, z.string().nullish(), body);
      if (task?.startsWith('UPID:')) await mustFinish(target.node, task);
    },
    async waitTask(node, id, timeoutMs) {
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(node)) throw new Error('Invalid Proxmox node name');
      if (!upid.safeParse(id).success) throw new Error('Invalid task id');
      const deadline = Date.now() + Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS);
      const schema = z.object({ status: z.string(), exitstatus: z.string().optional() });
      for (;;) {
        const task = await request('GET', `/nodes/${segment(node)}/tasks/${segment(id)}/status`, schema);
        if (task.status === 'stopped') return { ok: task.exitstatus === 'OK', exit: task.exitstatus };
        if (Date.now() >= deadline) return { ok: false, exit: 'timeout' };
        await sleep(pollMs);
      }
    },
  };

  async function mustFinish(node: string, task: string) {
    const result = await writer.waitTask(node, task, 10 * 60_000);
    if (!result.ok) throw new Error(`Proxmox task failed: ${result.exit ?? 'unknown'}`);
  }

  return writer;
}

/** A writer that refuses everything: planning, demo mode, or Proxmox not configured. */
export function refusingWriter(reason: string): ProxmoxWriter {
  const no = () => Promise.reject(new Error(reason));
  return {
    start: no,
    shutdown: no,
    stop: no,
    snapshot: no,
    rollback: no,
    deleteSnapshot: no,
    resizeDisk: no,
    setConfig: no,
    waitTask: no,
  };
}
