/**
 * Read-only data check for a live Keepwatch: does the screen match the API, and does the API match the machines?
 *
 *   bun qa/verify-data.ts --base https://keepwatch.example.test --login /path/to/login.env \
 *     --config ~/.config/keepwatch/keepwatch.yaml
 *
 * Ground truth comes from SSH (`free`, `df`, `/proc/uptime`, `docker ps`) on hosts listed with `ssh:` in the config,
 * the local machine for `--local <host_id>`, and the Proxmox API (GET only) with the configured token.
 */

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { chromium } from 'playwright';
import { type Config, parseConfig, readSecret } from '../apps/server/src/config';
import { hostDisplayName } from '../apps/web/src/lib/format';
import { type HostDetail as Host, isContainer } from '../packages/shared/src';

const run = promisify(execFile);
const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:8790' },
    login: { type: 'string' },
    config: { type: 'string' },
    local: { type: 'string' },
    out: { type: 'string', default: 'qa/out/verify-data.md' },
  },
});

const home = process.env.HOME ?? '';
const expand = (p: string) => p.replace(/^~/, home);
const base = new URL(args.base ?? '').origin;

type Row = { host: string; check: string; keepwatch: string; truth: string; verdict: 'ok' | 'MISMATCH' | 'note' };
const rows: Row[] = [];
const add = (host: string, check: string, keepwatch: unknown, truth: unknown, ok: boolean | 'note') =>
  rows.push({
    host,
    check,
    keepwatch: String(keepwatch),
    truth: String(truth),
    verdict: ok === 'note' ? 'note' : ok ? 'ok' : 'MISMATCH',
  });
const pct = (u?: number, t?: number) => (u != null && t ? Math.round((u / t) * 100) : undefined);
const gib = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;

async function session() {
  if (!args.login) return '';
  const env = await readFile(expand(args.login ?? ''), 'utf8');
  const password = env
    .split('\n')
    .find((l) => l.startsWith('LOGIN_PASSWORD='))
    ?.slice(15)
    .replace(/^['"]|['"]$/g, '');
  if (!password) throw new Error('Missing LOGIN_PASSWORD in login file');
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ password }),
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`login failed ${res.status}`);
  return (res.headers.get('set-cookie') ?? '').split(';')[0];
}

async function api<T>(cookie: string, path: string): Promise<T> {
  const res = await fetch(`${base}${path}`, { headers: { cookie }, redirect: 'error' });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json() as Promise<T>;
}

/** One read-only shell round trip per host. */
const probe = [
  'free -b | awk \'/^Mem:/{print "mem", $2, $7}\'',
  'df -B1 --output=size,used / | tail -1 | awk \'{print "disk", $1, $2}\'',
  'awk \'{print "uptime", int($1)}\' /proc/uptime',
  'echo ip $(hostname -I)',
  "docker ps --format 'ctr {{.Names}}' 2>/dev/null || true",
].join('; ');

async function truth(target: string | null) {
  const { stdout } = target
    ? await run(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '-o', 'StrictHostKeyChecking=yes', '--', target, probe],
        { timeout: 30_000 },
      )
    : await run('bash', ['-c', probe], { timeout: 30_000 });
  const t = {
    memTotal: 0,
    memAvail: 0,
    diskSize: 0,
    diskUsed: 0,
    uptime: 0,
    ips: [] as string[],
    ctrs: [] as string[],
  };
  for (const line of stdout.split('\n')) {
    const [k, ...v] = line.trim().split(/\s+/);
    if (k === 'mem') [t.memTotal, t.memAvail] = v.map(Number);
    if (k === 'disk') [t.diskSize, t.diskUsed] = v.map(Number);
    if (k === 'uptime') t.uptime = Number(v[0]);
    if (k === 'ip') t.ips = v;
    if (k === 'ctr') t.ctrs.push(v[0]);
  }
  return t;
}

function compare(h: Host, t: Awaited<ReturnType<typeof truth>>) {
  const n = h.name;
  if (h.memory?.total) {
    const off = Math.abs(h.memory.total - t.memTotal) / t.memTotal;
    add(n, 'RAM size', gib(h.memory.total), gib(t.memTotal), off < 0.1);
    const kw = pct(h.memory.used, h.memory.total) ?? 0;
    const real = Math.round(((t.memTotal - t.memAvail) / t.memTotal) * 100);
    add(n, 'RAM used %', kw, real, Math.abs(kw - real) <= 12);
  } else add(n, 'RAM', 'not shown', gib(t.memTotal), 'note');
  if (h.disk?.total) {
    const off = Math.abs(h.disk.total - t.diskSize) / t.diskSize;
    add(n, 'Disk size (/)', gib(h.disk.total), gib(t.diskSize), off < 0.1);
    const kw = pct(h.disk.used, h.disk.total) ?? 0;
    const real = Math.round((t.diskUsed / t.diskSize) * 100);
    add(n, 'Disk used % (/)', kw, real, Math.abs(kw - real) <= 5);
  } else add(n, 'Disk', 'not shown', gib(t.diskSize), 'note');
  if (h.uptimeSeconds != null)
    add(
      n,
      'Uptime',
      `${Math.round(h.uptimeSeconds / 3600)} h`,
      `${Math.round(t.uptime / 3600)} h`,
      Math.abs(h.uptimeSeconds - t.uptime) < 1800,
    );
  if (h.ip) add(n, 'IP address', h.ip, t.ips.join(' '), t.ips.includes(h.ip));
  if (t.ctrs.length) {
    const containers = (h.services ?? []).filter(isContainer);
    const names = new Set(containers.map((s) => s.name));
    const missing = t.ctrs.filter((c) => !names.has(c));
    add(
      n,
      'Running containers listed',
      `${t.ctrs.length - missing.length}/${t.ctrs.length}`,
      missing.join(', ') || 'all present',
      !missing.length,
    );
    const dupes = containers.length - names.size;
    add(n, 'Duplicate container rows', dupes, 0, dupes === 0);
  }
}

async function proxmox(hosts: Host[], settings: Config['collectors']['proxmox']) {
  if (!settings.enabled) return;
  const base = settings.url.replace(/\/$/, '').replace(/\/api2\/json$/, '');
  const token = await readSecret(settings.token_file);
  const res = await fetch(`${base}/api2/json/cluster/resources?type=vm`, {
    headers: { Authorization: `PVEAPIToken=${token}` },
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
    tls: settings.insecure_tls ? { rejectUnauthorized: false } : undefined,
  });
  if (!res.ok) throw Error('Guest inventory unavailable');
  const { data: vms } = (await res.json()) as {
    data: {
      vmid: number;
      name: string;
      status: string;
      uptime: number;
      maxmem: number;
      mem: number;
      cpu: number;
    }[];
  };
  for (const vm of vms) {
    const h = hosts.find((x) => x.vmid === vm.vmid);
    if (!h) {
      add(vm.name, 'Proxmox guest shown in Keepwatch', 'missing', `vmid ${vm.vmid} ${vm.status}`, false);
      continue;
    }
    const up = vm.status === 'running';
    add(
      h.name,
      'Running state vs Proxmox',
      h.status,
      vm.status,
      h.status === 'unknown' || !['running', 'stopped'].includes(vm.status) ? 'note' : up === (h.status !== 'down'),
    );
    if (up && h.uptimeSeconds != null)
      add(
        h.name,
        'Uptime vs Proxmox',
        `${Math.round(h.uptimeSeconds / 3600)} h`,
        `${Math.round(vm.uptime / 3600)} h`,
        Math.abs(h.uptimeSeconds - vm.uptime) < 1800,
      );
  }
}

/** The screen must show what the API returns. */
async function screen(cookie: string, hosts: Host[]) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  if (cookie) {
    const split = cookie.indexOf('=');
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base }]);
  }
  // Replay each recorded detail for the page. A second live poll can move CPU between reading the DOM and comparing it.
  const snapshots = new Map(hosts.map((h) => [`/api/hosts/${encodeURIComponent(h.id)}`, h]));
  await context.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== base || req.method() !== 'GET') return route.abort();
    const snapshot = snapshots.get(url.pathname);
    return snapshot ? route.fulfill({ json: snapshot }) : route.continue();
  });
  const page = await context.newPage();
  try {
    for (const h of hosts) {
      await page.goto(`${base}/hosts/${encodeURIComponent(h.id)}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.locator('.kw-host-label').waitFor();
      const cards = await page.$$eval('button.kw-host-metric', (els) =>
        els.map((e) => ({
          k: e.querySelector('h2')?.textContent ?? '',
          v: e.querySelector('strong')?.textContent ?? '',
        })),
      );
      const online = h.status !== 'down' && h.status !== 'unknown';
      const fresh: Partial<Host> = online ? h : {};
      const expect: Record<string, number | undefined> = {
        CPU: fresh.cpuPct == null ? undefined : Math.round(fresh.cpuPct),
        RAM: pct(fresh.memory?.used, fresh.memory?.total),
        Disk: pct(fresh.disk?.used, fresh.disk?.total),
      };
      for (const [key, value] of Object.entries(expect)) {
        const shown = cards.find((c) => c.k === key)?.v;
        if (shown == null && value == null && !cards.length) continue;
        const want = value == null ? '—' : `${value}%`;
        add(h.name, `Screen ${key} card`, shown ?? 'missing', want, shown === want);
      }
    }
    await page.goto(`${base}/hosts`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    const labels = page.locator('button.kw-comparison-row > .kw-inline b');
    if (hosts.length) await labels.first().waitFor();
    const displayed = await labels.allTextContents();
    const missing = hosts
      .filter((h) => {
        const index = displayed.indexOf(hostDisplayName(h));
        if (index < 0) return true;
        displayed.splice(index, 1);
        return false;
      })
      .map((h) => h.name);
    add(
      'Hosts page',
      'Every API host is listed',
      `${hosts.length - missing.length}/${hosts.length}`,
      missing.join(', ') || (displayed.length ? `Unexpected rows: ${displayed.join(', ')}` : 'all'),
      !missing.length && !displayed.length,
    );
  } finally {
    await browser.close();
  }
}

async function main() {
  const cookie = await session();
  const hosts = await api<Host[]>(cookie, '/api/hosts');
  const detailed = await Promise.all(hosts.map((h) => api<Host>(cookie, `/api/hosts/${encodeURIComponent(h.id)}`)));
  const cfg = args.config ? parseConfig(await readFile(expand(args.config), 'utf8')) : undefined;
  const targets = new Map<string, string | null>();
  for (const host of cfg?.collectors.security.hosts ?? []) if (host.ssh) targets.set(host.host_id, host.ssh);
  if (args.local !== undefined) targets.set(args.local, null);
  for (const [id, target] of targets) {
    const h = detailed.find((x) => x.id === id);
    if (!h) {
      const local = target === null;
      add(id || '(empty)', local ? '--local' : 'SSH', 'Host ID missing from API', 'Skipped', local ? false : 'note');
      continue;
    }
    try {
      compare(h, await truth(target));
    } catch {
      add(h.name, 'ground truth', '', 'unreachable', 'note');
    }
  }
  if (cfg)
    await proxmox(detailed, cfg.collectors.proxmox).catch(() => add('Proxmox', 'API', '', 'unavailable', 'note'));
  await screen(cookie, detailed);
  const bad = rows.filter((r) => r.verdict === 'MISMATCH');
  const md = [
    `# Data check ${new Date().toISOString()}`,
    '',
    `${rows.length} checks, ${bad.length} mismatches.`,
    '',
    '| Host | Check | Keepwatch | Real | Verdict |',
    '|---|---|---|---|---|',
    ...[...bad, ...rows.filter((r) => r.verdict !== 'MISMATCH')].map(
      (r) => `| ${r.host} | ${r.check} | ${r.keepwatch} | ${r.truth.replace(/\|/g, '/')} | ${r.verdict} |`,
    ),
  ].join('\n');
  const output = args.out ?? 'verify-data.md';
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, md);
  if (bad.length) process.exitCode = 1;
  console.log(md);
}

await main();
