/**
 * Root-only hardening report. systemd starts one process per connection and never passes it input.
 * Lynis and Docker Bench read the host. Only parsed checks leave this process.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AuditSource } from '@keepwatch/shared';
import { parseDockerBench, parseLynis } from './audits';

const execute = promisify(execFile);
const bench = '/usr/local/lib/keepwatch-audit/docker-bench';
const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C', HOME: '/root' };
/** Report files sit outside the subprocess output cap. */
async function report(file: string) {
  const limit = 8 * 1024 * 1024;
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, limit + 1, 0);
    if (bytesRead > limit) throw new Error('Report too large');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

const run = (file: string, args: string[], cwd = '/') =>
  execute(file, args, { cwd, env, timeout: 40 * 60_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });

async function lynis(dir: string): Promise<AuditSource> {
  const file = join(dir, 'lynis.dat');
  // Exit codes vary with findings. A complete report file is the success signal.
  await run('/usr/sbin/lynis', [
    'audit',
    'system',
    '--cronjob',
    '--report-file',
    file,
    '--logfile',
    join(dir, 'lynis.log'),
  ]).catch(() => undefined);
  return { tool: 'lynis', ...parseLynis(await report(file)) };
}

async function dockerBench(dir: string): Promise<AuditSource> {
  const log = join(dir, 'bench.log');
  // The script exits non-zero when checks warn. Only a missing JSON report counts as failure.
  // At Docker Bench 154869da6418, check 5.7 runs each container's own `ps`. Recheck this exclusion on upgrades.
  await run(
    '/bin/bash',
    [join(bench, 'docker-bench-security.sh'), '-b', '-n', '10', '-e', 'check_5_7', '-l', log],
    bench,
  ).catch(() => undefined);
  return { tool: 'docker-bench', ...parseDockerBench(await report(`${log}.json`)) };
}

if (import.meta.main) {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-audit-'));
  const sources = await Promise.all(
    [
      { tool: 'lynis', check: lynis, error: 'Lynis audit failed. Check that Lynis is installed.' },
      { tool: 'docker-bench', check: dockerBench, error: 'Docker Bench failed. Check the install and Docker.' },
    ]
      .filter(
        ({ tool }) =>
          tool !== 'docker-bench' || (process.env.KEEPWATCH_AUDIT_DOCKER !== '0' && existsSync('/var/run/docker.sock')),
      )
      .map(({ tool, check, error }) =>
        check(dir).catch((): AuditSource => ({ tool: tool as AuditSource['tool'], error, checks: [] })),
      ),
  );
  await Bun.write(Bun.stdout, JSON.stringify({ sources }));
}
