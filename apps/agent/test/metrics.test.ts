import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  boundMetrics,
  cpuPct,
  dfArgv,
  linuxMetrics,
  parseCpuTimes,
  parseDf,
  parseLoadavg,
  parseMeminfo,
  parseMounts,
  parseStat,
  parseUptime,
  pickFilesystems,
  probeBusy,
  procFiles,
  readCapped,
  readProc,
  statArgv,
} from '../src/metrics';
import { commandRunner, type Run } from '../src/run';
import {
  dfOut,
  fakeRead,
  fakeRun,
  fullOutputs,
  meminfoOut,
  mountsOut,
  overlayMountsOut,
  overlayStatOut,
  procOut,
  statAfter,
  statBefore,
  statOut,
} from './fakes';

test('cpu: busy share between two /proc/stat samples, iowait counts as idle', () => {
  const before = parseCpuTimes(statBefore);
  const after = parseCpuTimes(statAfter);
  expect(before).toEqual({ busy: 1500, total: 10000, cpus: 2 });
  expect(before && after && cpuPct(before, after)).toBe(40);
  expect(after && before && cpuPct(after, before)).toBeUndefined();
  expect(parseCpuTimes('intr 1 2 3')).toBeUndefined();
});

test('memory, load and uptime', () => {
  expect(parseMeminfo(meminfoOut)).toEqual({ used: 2_000_000 * 1024, total: 8_000_000 * 1024 });
  // Old kernels without MemAvailable: free + buffers + cache.
  expect(parseMeminfo('MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n')).toEqual({
    used: 600 * 1024,
    total: 1000 * 1024,
  });
  expect(parseMeminfo('')).toBeUndefined();
  expect(parseLoadavg('0.52 0.48 0.40 1/512 12345')).toEqual([0.52, 0.48, 0.4]);
  expect(parseLoadavg('garbage')).toBeUndefined();
  expect(parseUptime('123456.78 234567.89')).toBe(123456);
  expect(parseUptime('')).toBeUndefined();
});

test('file systems: local disk mounts only, one per device, df on those mounts only', () => {
  const entries = parseMounts(mountsOut);
  expect(statArgv(entries.map((m) => m.mount))).toEqual([
    'stat',
    '-c',
    '%F %n',
    '--',
    '/',
    '/boot/efi',
    '/srv/media library',
    '/var/lib/docker/bind',
  ]);
  const mounts = pickFilesystems(entries, parseStat(statOut));
  expect(mounts).toEqual([
    { mount: '/', type: 'ext4' },
    { mount: '/boot/efi', type: 'vfat' },
    { mount: '/srv/media library', type: 'xfs' },
  ]);
  expect(dfArgv(mounts.map((m) => m.mount))).toEqual(['df', '-P', '-k', '--', '/', '/boot/efi', '/srv/media library']);
  expect(parseDf(dfOut, mounts)).toEqual([
    { mount: '/', type: 'ext4', used: 45_000_000 * 1024, total: 58_126_208 * 1024 },
    { mount: '/boot/efi', type: 'vfat', used: 6220 * 1024, total: 523_248 * 1024 },
    { mount: '/srv/media library', type: 'xfs', used: 1_600_000_000 * 1024, total: 1_952_560_688 * 1024 },
  ]);
  // A mount that wasn't asked for is ignored.
  expect(parseDf('tmpfs 100 10 90 10% /run', mounts)).toEqual([]);
});

test('the reader samples CPU twice on the first call, then compares with the previous report', async () => {
  const reads: string[] = [];
  const waits: number[] = [];
  const stats = [statBefore, statAfter, statAfter.replace('cpu  1300 0 600 8500', 'cpu  1300 0 600 9500')];
  const read = fakeRead({ ...procOut, '/proc/stat': stats }, reads);
  const metrics = linuxMetrics(fakeRun(fullOutputs), read, async (ms) => waits.push(ms), 1000);
  expect((await metrics()).metrics).toEqual({
    cpuPct: 40,
    cpus: 2,
    memory: { used: 2_000_000 * 1024, total: 8_000_000 * 1024 },
    load: [0.52, 0.48, 0.4],
    uptimeSeconds: 123456,
    filesystems: [
      { mount: '/', type: 'ext4', used: 45_000_000 * 1024, total: 58_126_208 * 1024 },
      { mount: '/boot/efi', type: 'vfat', used: 6220 * 1024, total: 523_248 * 1024 },
      { mount: '/srv/media library', type: 'xfs', used: 1_600_000_000 * 1024, total: 1_952_560_688 * 1024 },
    ],
  });
  expect(waits).toEqual([1000]);
  expect((await metrics()).metrics).toMatchObject({ cpuPct: 0 });
  expect(waits).toEqual([1000]);
  expect([...new Set(reads)].sort()).toEqual([...procFiles].sort());
});

test('no /proc and no df: a short reason; df missing still sends the rest', async () => {
  expect(await linuxMetrics(fakeRun({}), fakeRead({}), async () => {})()).toEqual({ skipped: 'unreadable /proc' });
  const partial = await linuxMetrics(fakeRun({}), fakeRead(procOut), async () => {}, 1000)();
  expect(partial.skipped).toBeUndefined();
  expect(partial.metrics).toMatchObject({ cpuPct: 40, uptimeSeconds: 123456 });
  expect(partial.metrics?.filesystems).toBeUndefined();
});

test('readProc refuses any file outside its list', async () => {
  expect(await readProc('/etc/shadow')).toBeUndefined();
  expect(await readProc('/proc/self/environ')).toBeUndefined();
});

test('in a container: file bind mounts are not file systems, so the host disk behind /etc/hosts is left out', () => {
  // overlay root, then /etc/resolv.conf, /etc/hostname and /etc/hosts bound from the host's /dev/sda1.
  expect(pickFilesystems(parseMounts(overlayMountsOut), parseStat(overlayStatOut))).toEqual([
    { mount: '/srv/app', type: 'ext4' },
    { mount: '/data', type: 'xfs' },
  ]);
  // A path stat couldn't read (it printed nothing for it) is left out too.
  expect(pickFilesystems(parseMounts(overlayMountsOut), parseStat('directory /data\n'))).toEqual([
    { mount: '/data', type: 'xfs' },
  ]);
});

test('a mount whose inspection never completes: the report still goes out, without file systems', async () => {
  // A stalled FUSE or NFS mount: stat never returns. The real runner gives up on its deadline.
  const script = 'trap "" TERM; sleep 30';
  const runner = commandRunner(100, 1024, (command) => (command === 'stat' ? '/bin/sh' : undefined));
  const calls: string[][] = [];
  const hung: Run = (argv) => {
    calls.push(argv);
    return argv[0] === 'stat' ? runner(['stat', '-c', script]) : fakeRun(fullOutputs)(argv);
  };
  const started = Date.now();
  const { metrics } = await linuxMetrics(hung, fakeRead(procOut), async () => {}, 1000)();
  expect(Date.now() - started).toBeLessThan(5000);
  expect(metrics).toMatchObject({ cpuPct: 40, uptimeSeconds: 123456 });
  expect(metrics?.filesystems).toBeUndefined();
  // df is never run on a mount that couldn't be inspected.
  expect(calls.map((argv) => argv[0])).toEqual(['stat']);
}, 10_000);

test('df: a full disk with negative available space and over 100% still shows, as full', () => {
  const mounts = [{ mount: '/', type: 'ext4' }];
  const full = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda2 1000 1020 -70 107% /\n';
  expect(parseDf(full, mounts)).toEqual([{ mount: '/', type: 'ext4', used: 1020 * 1024, total: 1020 * 1024 }]);
});

test('measurements outside the server bounds are left out, the rest is kept', () => {
  const mounts = [
    { mount: '/', type: 'ext4' },
    { mount: '/huge', type: 'xfs' },
  ];
  const huge = '/dev/sda2 1000 400 600 40% /\n/dev/sdb1 99999999999999999999 99999999999999999 1 100% /huge\n';
  expect(parseDf(huge, mounts)).toEqual([{ mount: '/', type: 'ext4', used: 400 * 1024, total: 1000 * 1024 }]);
  expect(
    boundMetrics({
      cpuPct: 40,
      cpus: 5000,
      memory: { used: 1, total: 2 ** 60 },
      load: [1, 2, 2_000_000],
      uptimeSeconds: 10,
      filesystems: [{ mount: '/', type: 'ext4', used: -1, total: 10 }],
    }),
  ).toEqual({ cpuPct: 40, uptimeSeconds: 10 });
  expect(boundMetrics({ cpus: 0 })).toBeUndefined();
  // As the server requires: each mount once (the first wins), and never more used than total.
  expect(
    boundMetrics({
      filesystems: [
        { mount: '/', type: 'ext4', used: 1, total: 10 },
        { mount: '/', type: 'xfs', used: 5, total: 10 },
        { mount: '/data', type: 'xfs', used: 11, total: 10 },
      ],
    }),
  ).toEqual({ filesystems: [{ mount: '/', type: 'ext4', used: 1, total: 10 }] });
});

test('a capped read stops at the limit and drops the incomplete last line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kw-proc-'));
  try {
    // An oversized mounts file: well over the 1 MB cap.
    const line = (i: number) => `/dev/sd${i} /srv/disk-${i} ext4 rw,relatime 0 0\n`;
    const file = join(dir, 'mounts');
    writeFileSync(file, Array.from({ length: 40_000 }, (_, i) => line(i)).join(''));
    const text = await readCapped(file);
    expect(text?.length).toBeLessThanOrEqual(1024 * 1024);
    expect(text?.length).toBeGreaterThan(1000 * 1024);
    expect(text?.endsWith('0 0\n')).toBe(true);
    expect(
      text
        ?.split('\n')
        .filter(Boolean)
        .every((l) => /^\/dev\/sd\d+ \/srv\/disk-\d+ ext4 rw,relatime 0 0$/.test(l)),
    ).toBe(true);
    const small = join(dir, 'loadavg');
    writeFileSync(small, '0.52 0.48 0.40 1/512 12345');
    expect(await readCapped(small)).toBe('0.52 0.48 0.40 1/512 12345');
    expect(await readCapped(small, 10)).toBe('');
    expect(await readCapped(join(dir, 'missing'))).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one file system probe at a time: while a stuck child lives, reports skip file systems and start nothing', async () => {
  // A stat stuck in uninterruptible I/O: the runner gave up on it, but it hasn't exited yet.
  const { promise: exited, resolve: exit } = Promise.withResolvers<number>();
  const calls: string[][] = [];
  let stuck = true;
  const good = fakeRun(fullOutputs);
  const run: Run = async (argv) => {
    calls.push(argv);
    return argv[0] === 'stat' && stuck ? { ok: false, reason: 'timed out', exited } : good(argv);
  };
  const metrics = linuxMetrics(run, fakeRead(procOut), async () => {}, 1000);
  const first = await metrics();
  expect(first.skipped).toBeUndefined();
  expect(first.metrics?.filesystems).toBeUndefined();
  // The next reports send everything else and say why file systems are missing, without a second stat.
  for (let i = 0; i < 3; i++) {
    const next = await metrics();
    expect(next.skipped).toBe(probeBusy);
    expect(next.metrics).toMatchObject({ cpus: 2, uptimeSeconds: 123456 });
    expect(next.metrics?.filesystems).toBeUndefined();
  }
  expect(calls.map((argv) => argv[0])).toEqual(['stat']);
  // Once the child has really exited, the next report probes again.
  stuck = false;
  exit(137);
  await exited;
  await Bun.sleep(0);
  const after = await metrics();
  expect(after.skipped).toBeUndefined();
  expect(after.metrics?.filesystems).toHaveLength(3);
  expect(calls.map((argv) => argv[0])).toEqual(['stat', 'stat', 'df']);
});

test('a probe whose children exited (or never started one) never blocks the next', async () => {
  const exitedAlready: Run = async (argv) =>
    argv[0] === 'stat' ? { ok: false, reason: 'timed out', exited: Promise.resolve(0) } : fakeRun(fullOutputs)(argv);
  const metrics = linuxMetrics(exitedAlready, fakeRead(procOut), async () => {}, 1000);
  await metrics();
  await Bun.sleep(0);
  expect((await metrics()).skipped).toBeUndefined();
  const missing = linuxMetrics(fakeRun({}), fakeRead(procOut), async () => {}, 1000);
  await missing();
  expect((await missing()).skipped).toBeUndefined();
});

test('the real runner says when a child it gave up on has really exited', async () => {
  // Ignores SIGTERM: the runner's deadline passes first, then SIGKILL ends it.
  const runner = commandRunner(50, 1024, () => '/bin/sh');
  const result = await runner(['sh', '-c', 'trap "" TERM; sleep 30']);
  expect(result).toMatchObject({ ok: false, reason: 'timed out' });
  expect(!result.ok && result.exited).toBeInstanceOf(Promise);
  if (!result.ok) await result.exited;
}, 10_000);
