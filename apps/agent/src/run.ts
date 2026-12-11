/**
 * Runs read-only commands with a deadline, an output cap and a minimal environment (no inherited env reaches them).
 * Tools come only from fixed system directories, never from `PATH`, so a writable directory on `PATH` can't swap one.
 */
import { existsSync } from 'node:fs';

export type RunResult = { ok: true; code: number; stdout: string } | { ok: false; reason: string };
export type Run = (argv: string[]) => Promise<RunResult>;

export const trustedDirs = ['/usr/bin', '/usr/sbin', '/bin', '/sbin'];
const env = { PATH: trustedDirs.join(':'), LANG: 'C', LC_ALL: 'C' };
const killGraceMs = 2000;

/** First `dir/command` that exists. `exists` is swappable for tests. */
export function resolveTool(command: string, exists: (file: string) => boolean = existsSync) {
  if (!/^[\w.+-]+$/.test(command)) return;
  return trustedDirs.map((dir) => `${dir}/${command}`).find(exists);
}

/**
 * On the deadline the command gets SIGTERM, then SIGKILL after 2 s, and its output is no longer read: a run never
 * waits past the deadline + 3 s, even if the process ignores both signals.
 */
export function commandRunner(
  timeoutMs = 10_000,
  maxBytes = 4 * 1024 * 1024,
  resolve: (command: string) => string | undefined = resolveTool,
): Run {
  return async ([command = '', ...args]) => {
    const file = resolve(command);
    if (!file) return { ok: false, reason: 'not installed' };
    const proc = Bun.spawn([file, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env });
    const reader = proc.stdout.getReader();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const { promise: backstop, resolve: giveUp } = Promise.withResolvers<RunResult>();
    let timedOut = false;
    timers.push(
      setTimeout(() => {
        timedOut = true;
        proc.kill('SIGTERM');
        reader.cancel().catch(() => {});
        timers.push(setTimeout(() => proc.kill('SIGKILL'), killGraceMs));
        timers.push(setTimeout(() => giveUp({ ok: false, reason: 'timed out' }), killGraceMs + 1000));
      }, timeoutMs),
    );
    const read = async (): Promise<RunResult> => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done || timedOut) break;
        size += value.byteLength;
        if (size > maxBytes) {
          proc.kill('SIGKILL');
          reader.cancel().catch(() => {});
          return { ok: false, reason: 'output too large' };
        }
        chunks.push(value);
      }
      const code = await proc.exited;
      if (timedOut) return { ok: false, reason: 'timed out' };
      return { ok: true, code, stdout: Buffer.concat(chunks).toString('utf8') };
    };
    try {
      return await Promise.race([read(), backstop]);
    } finally {
      for (const timer of timers) clearTimeout(timer);
    }
  };
}
