/** Runs read-only commands with a timeout, an output cap and a minimal environment (no inherited env reaches them). */

export type RunResult = { ok: true; code: number; stdout: string } | { ok: false; reason: string };
export type Run = (argv: string[]) => Promise<RunResult>;

const defaultPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

export function commandRunner(timeoutMs = 10_000, maxBytes = 4 * 1024 * 1024): Run {
  const PATH = process.env.PATH ? `${process.env.PATH}:${defaultPath}` : defaultPath;
  return async ([command = '', ...args]) => {
    const file = Bun.which(command, { PATH });
    if (!file) return { ok: false, reason: 'not installed' };
    const proc = Bun.spawn([file, ...args], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      env: { PATH, LANG: 'C', LC_ALL: 'C' },
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, timeoutMs);
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of proc.stdout) {
        size += chunk.byteLength;
        if (size > maxBytes) {
          proc.kill();
          return { ok: false, reason: 'output too large' };
        }
        chunks.push(chunk);
      }
      const code = await proc.exited;
      if (timedOut) return { ok: false, reason: 'timed out' };
      return { ok: true, code, stdout: Buffer.concat(chunks).toString('utf8') };
    } finally {
      clearTimeout(timer);
    }
  };
}
