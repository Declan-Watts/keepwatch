import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../src/api';
import { parseConfig } from '../src/config';
import { SecurityChecks } from '../src/security';
import { runningApps } from '../src/security/apps';
import { markChanges, scanFindings } from '../src/security/findings';
import { parseImages, parsePackages, parseUpdates } from '../src/security/parse';
import { command, type Run } from '../src/security/runner';
import { bootKernel, imageReport, scanHost } from '../src/security/scan';
import { Keepwatch } from '../src/store/snapshot';

const now = new Date('2026-12-10T09:00:00Z');
const ctx = { now, signal: new AbortController().signal, hosts: () => [], apps: () => [] };
const host = { host_id: 'pve:qemu:1', docker: true, apps: [{ name: 'Portal', path: '/srv/portal' }] };
const image = `sha256:${'a'.repeat(64)}`;
const apt = `Listing...
git/stable 2:2.3 amd64 [upgradable from: 2:2.1]
web/stable-updates,stable-security 1.2-2 all [upgradable from: 1.2-1]`;
const os = '["os-pkgs","debian",1042]\n';
const issue = '["CVE-2026-1001","web","1.2-1","1.2-2","CRITICAL"]\n';
const ok = (stdout = '') => ({ code: 0, stdout });
const failure = { code: 1, stdout: 'secret://do-not-show' };

function fake(calls: string[][] = []): Run {
  return async (args) => {
    calls.push(args);
    const [tool, op] = args;
    if (tool === 'uname') return ok('6.14.0');
    if (tool === 'readlink') return ok('/boot/vmlinuz-6.14.1\n');
    if (tool === 'cat') return ok('PRETTY_NAME="Debian GNU/Linux 13"\nOTHER=secret');
    if (tool === 'test') return ok();
    if (tool === 'apt') return ok(apt);
    if (tool === 'stat') return ok(String(now.getTime() / 1000));
    if (tool === 'docker') {
      if (op === 'version') return ok('28.1');
      if (op === 'ps') return ok(`${'b'.repeat(64)}\n${'c'.repeat(64)}`);
      if (op === 'inspect') return ok(`/web\t${image}\tweb:latest\n/job\t${image}\tweb:1.0\n`);
    }
    if (tool === 'trivy') {
      if (args.includes('--download-db-only')) return ok();
      if (op === 'version') return ok(JSON.stringify({ VulnerabilityDB: { UpdatedAt: now } }));
      if (op === 'rootfs') return ok(os + issue + issue);
      if (op === 'fs') return ok('["lang-pkgs","npm",31]\n["GHSA-aaaa-bbbb-cccc","web","2","","LOW"]');
      if (op === 'image') return { code: 12, stdout: os + issue };
    }
    throw new Error('unexpected command');
  };
}

test('explicit scan targets only, no duplicate IDs, malformed SSH or implicit local fallback', () => {
  expect(parseConfig('').collectors.security.enabled).toBe(false);
  const parse = (hosts: unknown[]) =>
    parseConfig(JSON.stringify({ collectors: { security: { enabled: true, hosts } } }));
  for (const bad of [
    [],
    [host, host],
    [host, { host_id: 'second' }],
    [{ host_id: 'a', ssh: '-oBad' }],
    [{ host_id: 'a', sshh: 'remote' }],
    [{ ...host, apps: [{ name: 'app', path: '../' }] }],
  ])
    expect(() => parse(bad)).toThrow('collectors.security');
  expect(
    parse([host, { host_id: 'server', ssh: 'keepwatch@example.test' }]).collectors.security.hosts[1],
  ).toMatchObject({ docker: true });
  const argv = command('keepwatch@example.test', ['trivy', 'fs', "/app/o'neil; harmless"], 30);
  expect(argv).toContain('StrictHostKeyChecking=yes');
  expect(argv.at(-1)).toContain("'/app/o'\\''neil; harmless'");
});

test('groups distinct advisories by package, installed version, fix and severity, failing closed on bad output', () => {
  const { risks } = parsePackages(os + issue + issue + issue.replace('1001', '1002') + issue.replace('1.2-2', ''));
  expect(risks).toHaveLength(2);
  expect(risks[0]).toEqual({
    name: 'web',
    installed: '1.2-1',
    fixed: '1.2-2',
    severity: 'CRITICAL',
    advisories: ['CVE-2026-1001', 'CVE-2026-1002'],
  });
  expect(risks[1]?.fixed).toBeUndefined();
  expect(() => parsePackages(`${os}broken`)).toThrow();
  expect(() => parseImages('/web\t--flag\tweb:latest')).toThrow();
  expect(parseUpdates(apt).map((u) => [u.name, u.security, u.candidate])).toEqual([
    ['web', true, '1.2-2'],
    ['git', false, '2:2.3'],
  ]);
  expect(() => parseUpdates('')).toThrow();
  expect(() => parseUpdates('Listing...\nbad')).toThrow();
});

test('one DB refresh and one local scan per running image, with versions, EOL, reboot and update findings', async () => {
  const calls: string[][] = [];
  const scan = await scanHost(host, fake(calls), now);
  expect(scan).toMatchObject({
    os: 'Debian GNU/Linux 13',
    kernel: '6.14.0',
    bootKernel: '6.14.1',
    docker: '28.1',
    reboot: true,
    warnings: [],
  });
  expect(scan.targets.map((t) => t.packages)).toEqual([1042, 31, 1042]);
  expect(scan.targets[2]).toMatchObject({ id: image, containers: ['web', 'job'], eol: true });
  expect(JSON.stringify(scan)).not.toMatch(/secret|\/srv/);
  expect(calls.filter((a) => a.includes('--download-db-only'))).toHaveLength(1);
  const images = calls.filter((a) => a.includes('--image-src'));
  expect(images).toHaveLength(1);
  expect(images[0]?.at(-1)).toBe(image);
  expect(images[0]).toContain('docker');
  expect(images[0]).toContain('--offline-scan');
  expect(calls.find((a) => a[1] === 'fs')).not.toContain('--exit-on-eol');
  expect(calls.flat().join(' ')).not.toMatch(/\b(pull|upgrade|install|restart|exec)\b/);
  const findings = scanFindings(scan, 'a');
  const eol = findings.find((f) => f.id.endsWith(':eol'));
  expect(eol?.title).toContain('container images · Debian');
  expect(eol?.basedOn[0]).toContain('Debian · image');
  expect(eol?.title).not.toContain('GNU/Linux 13');
  expect(findings.find((f) => f.id.endsWith('reboot'))?.basedOn.join(' ')).toContain('6.14.1');
  expect(findings.map((f) => f.severity)).toEqual(['warn', 'warn', 'crit', 'info']);
  expect(findings[2]).toMatchObject({ link: { page: 'security', id: host.host_id }, notificationRevision: 'a' });
  expect(findings[2]?.basedOn.join(' ')).toContain('1 critical');
  expect(markChanges(scan, scan)).toBe(false);
  const changed = structuredClone(scan);
  changed.targets[0]?.risks[0]?.advisories.push('CVE-2026-2222');
  expect(markChanges(changed, scan)).toBe(true);
  expect(changed.targets[0]?.risks[0]?.changed).toEqual(['CVE-2026-2222']);
  expect(markChanges(scan, changed)).toBe(false);
});

test('a failed package check after an upgrade keeps the original OS for legacy host results', async () => {
  const config = { ...host, docker: false, apps: [] };
  const first = await scanHost(config, fake(), now);
  const target = first.targets[0];
  if (!target) throw new Error('Missing host result');
  delete target.os;
  target.eol = true;
  const upgraded: Run = async (args) => {
    if (args[0] === 'cat') return ok('PRETTY_NAME="Debian GNU/Linux 14"');
    return args[0] === 'trivy' ? failure : fake()(args);
  };
  const later = new Date(now.getTime() + 86400_000);
  const retained = await scanHost(config, upgraded, later, first);
  expect(retained.os).toBe('Debian GNU/Linux 14');
  expect(retained.targets[0]).toMatchObject({ os: first.os, error: 'No current advisory database', eol: true });
  const title = () => scanFindings(retained, 'a').find((f) => f.id.endsWith(':eol'))?.title;
  expect(title()).toBe('Support ended · Debian GNU/Linux 13');
  // A saved legacy failure may already have lost the OS from the last successful scan.
  if (retained.targets[0]) delete retained.targets[0].os;
  expect(title()).toBe('Support ended · OS not reported');
  const retry = await scanHost(config, upgraded, new Date(later.getTime() + 86400_000), retained);
  expect(retry.targets[0]?.os).toBeUndefined();
});

test('boot kernel metadata is optional and only accepts kernel image names in /boot', async () => {
  expect(await bootKernel(async () => failure)).toBeUndefined();
  expect(await bootKernel(async () => ok('/outside/vmlinuz-6.14.1'))).toBeUndefined();
  expect(await bootKernel(async () => ok('/boot/vmlinuz-6.8.0-155-generic'))).toBe('6.8.0-155-generic');
});

test('failures never clear the last good package or update results and never leak error text', async () => {
  const first = await scanHost(host, fake(), now);
  const later = new Date(now.getTime() + 86400_000);
  const failed = await scanHost(host, async () => failure, later, first);
  expect(failed.targets).toHaveLength(3);
  expect(failed.targets.every((t) => t.error && t.checkedAt === first.attemptedAt)).toBe(true);
  expect(failed.updates).toEqual(first.updates);
  expect(failed.updatesAt).toBe(first.attemptedAt);
  expect(JSON.stringify(failed)).not.toContain('secret');
  const findings = scanFindings(failed, 'a');
  expect(findings.some((f) => f.id.endsWith('coverage'))).toBe(true);
  expect(findings.some((f) => f.severity === 'crit')).toBe(true);
  const clean = await scanHost(
    host,
    async (args) => {
      if (args[0] === 'apt') return ok('Listing...');
      if (args[1] === 'rootfs') return ok(os);
      if (args[1] === 'ps') return ok();
      return fake()(args);
    },
    later,
    failed,
  );
  expect(clean.targets).toHaveLength(2);
  expect(scanFindings(clean, 'b').some((f) => f.severity === 'crit')).toBe(false);
});

test('stale advisory data, stale package indexes and unsupported inventories are visible', async () => {
  const old = await scanHost(host, fake(), new Date(now.getTime() + 72 * 3600_000));
  expect(old.warnings.join(' ')).toMatch(/APT indexes.*database/);
  expect(old.targets.every((target) => target.error)).toBe(true);
  const partial = await scanHost(host, async (args) => (args[1] === 'rootfs' ? ok('') : fake()(args)), now);
  expect(partial.targets[0]?.error).toContain('inventory');
  expect(partial.targets[1]?.error).toBeUndefined();
});

test('the daily deadline covers packages and audits, preserves earlier results and skips later work', async () => {
  const daily = new AbortController();
  let expire = false;
  const calls: string[] = [];
  const audit = { helper: true, addresses: ['192.0.2.1'], web: true };
  const hosts = [host, { ...host, host_id: 'second', docker: false, audit }];
  const checks = new SecurityChecks(
    hosts,
    '',
    true,
    (target, signal) => async (args) => {
      signal.throwIfAborted();
      calls.push(target.host_id);
      if (expire) {
        daily.abort();
        signal.throwIfAborted();
      }
      if (args[0] === 'nc') return ok(JSON.stringify({ sources: [{ tool: 'lynis', checks: [], score: 70 }] }));
      if (args[0] === 'nmap') return failure;
      return fake()(args);
    },
    () => daily.signal,
  );
  try {
    await checks.run(ctx);
    const previous = checks.view(false).hosts[1]?.scan;
    expect(previous?.targets[0]?.packages).toBe(1042);
    expect(previous?.audits?.[0]?.score).toBe(70);
    expire = true;
    calls.length = 0;
    const result = await checks.run({ ...ctx, now: new Date(now.getTime() + 86400_000) });
    expect(result.warning).toContain('2 of 2');
    expect(calls).toEqual([host.host_id]);
    const scans = checks.view(false).hosts.map((h) => h.scan);
    for (const scan of scans) {
      expect(scan?.warnings).toEqual(['Daily security scan time limit reached']);
      expect(scan?.targets[0]?.packages).toBe(1042);
      expect(scan?.targets[0]?.error).toContain('time limit');
    }
    expect(scans[1]?.targets[0]?.checkedAt).toBe(previous?.targets[0]?.checkedAt);
    expect(scans[1]?.audits?.map((s) => s.tool)).toEqual(['lynis', 'nmap', 'nuclei']);
    expect(scans[1]?.audits?.every((s) => s.error === 'Security audit time limit reached')).toBe(true);
    expect(scans[1]?.audits?.[0]?.score).toBe(70);
  } finally {
    checks.close();
  }
});

test('scan survives restart, resumes its 24-hour schedule and joins live findings without rescanning on reads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kw-security-'));
  const config = parseConfig(
    JSON.stringify({
      mode: 'live',
      server: { data_dir: dir },
      collectors: { security: { enabled: true, hosts: [host] }, checks: { enabled: false } },
    }),
  );
  try {
    const checks = new SecurityChecks(config.collectors.security.hosts, dir, false, () => fake());
    expect(checks.nextRunAt()).toBe(0);
    await checks.run(ctx);
    expect(checks.nextRunAt()).toBe(now.getTime() + 86400_000);
    expect(checks.findings([], new Date(now.getTime() + 26 * 3600_000)).some((f) => f.id.endsWith('overdue'))).toBe(
      true,
    );
    checks.close();
    const watch = new Keepwatch(config, { actionsPassive: true });
    try {
      watch.start();
      expect(watch.scanNow()).toBe(false);
      const api = createApi(watch);
      const response = await api.request('/api/security');
      expect(await response.json()).toMatchObject({
        enabled: true,
        running: false,
        intervalSeconds: 86400,
        hosts: [{ hostId: host.host_id, scan: { os: 'Debian GNU/Linux 13' } }],
      });
      expect(watch.read().findings.some((f) => f.link?.page === 'security' && f.severity === 'crit')).toBe(true);
      expect((await api.request('/api/security/scan', { method: 'POST' })).status).toBe(403);
      expect(JSON.stringify(watch.read().overview)).not.toContain('GHSA-aaaa');
    } finally {
      await watch.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('running app discovery stays inside configured local roots and finds the nearest lockfile once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kw-apps-'));
  try {
    const path = join(root, 'portal');
    const subdir = join(path, 'server');
    await mkdir(subdir, { recursive: true });
    await writeFile(join(path, 'bun.lock'), '{}');
    await writeFile(join(root, 'package-lock.json'), '{}');
    const discovered = await runningApps([root], Promise.resolve([subdir, path, root, `${root}-other`, undefined]));
    expect(discovered).toHaveLength(1);
    expect(discovered[0]).toMatchObject({ label: 'portal', path });
    expect(discovered[0]?.id).not.toContain(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('socket mode reads a fixed image report without granting the login Docker access', async () => {
  const bundle = await imageReport(async (args) =>
    args[1] === 'version' && args[0] === 'trivy'
      ? ok(JSON.stringify({ VulnerabilityDB: { UpdatedAt: new Date() } }))
      : fake()(args),
  );
  bundle.updated = now.toISOString();
  const calls: string[][] = [];
  const run: Run = async (args) => (args[0] === 'nc' ? ok(JSON.stringify(bundle)) : fake(calls)(args));
  const config = { ...host, docker: 'socket' as const };
  const result = await scanHost(config, run, now);
  expect(result.docker).toBe('28.1');
  expect(result.targets.find((target) => target.kind === 'image')).toMatchObject({
    containers: ['web', 'job'],
    eol: true,
    packages: 1042,
  });
  expect(calls.every((args) => args[0] !== 'docker' && !args.includes('--image-src'))).toBe(true);
  const missing = await scanHost(config, async (args) => (args[0] === 'nc' ? failure : run(args)), now, result);
  expect(missing.warnings.join(' ')).toContain('Docker');
  expect(missing.targets.find((t) => t.kind === 'image')?.error).toBeDefined();
  expect(missing.targets.find((t) => t.kind === 'host')?.error).toBeUndefined();
});

test('demo runs are synthetic and a disabled live collector runs no commands', async () => {
  for (const mode of ['demo', 'live']) {
    const watch = new Keepwatch(parseConfig(`mode: ${mode}\ncollectors: {checks: {enabled: false}}`), { memory: true });
    try {
      const api = createApi(watch);
      const view = await (await api.request('/api/security')).json();
      expect(view).toMatchObject({ enabled: mode === 'demo' });
      expect(watch.scanNow()).toBe(mode === 'demo');
      if (mode === 'demo')
        expect(await (await api.request('/api/security/scan', { method: 'POST' })).json()).toEqual({ started: true });
    } finally {
      await watch.close();
    }
  }
});
