import { createHash } from 'node:crypto';
import { readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { batch } from '../collectors/http';

const runtimes =
  /^(?:node|bun|deno|python[\d.]*|java|ruby|php(?:-fpm)?[\d.]*|dotnet|gunicorn|uvicorn|npm|next-server.*)$/;
const manifests = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'poetry.lock',
  'Pipfile.lock',
  'uv.lock',
  'requirements.txt',
  'go.mod',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'pom.xml',
  'packages.lock.json',
]);

/** Look only at process names and cwd links. Never read arguments, environment or open files. */
async function workingDirectories() {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  return batch(pids, 12, async (pid) => {
    try {
      const name = (await readFile(`/proc/${pid}/comm`, 'utf8')).trim();
      if (runtimes.test(name)) return await readlink(`/proc/${pid}/cwd`);
    } catch {
      // Processes exit while walking /proc, and other users' cwd links can be private.
    }
  });
}

/** Walk up from a running app to its nearest dependency manifest, stopping before the configured boundary. */
export async function runningApps(roots: string[], directories = workingDirectories()) {
  const allowed = await Promise.all(roots.map((r) => realpath(r)));
  const found = new Set<string>();
  for (const cwd of new Set(await directories)) {
    if (!cwd) continue;
    const root = allowed.find((r) => cwd.startsWith(`${r}/`));
    if (!root) continue;
    for (let path = cwd; path !== root && path !== '/'; path = dirname(path)) {
      if (found.has(path)) break;
      const files = await readdir(path, { withFileTypes: true }).catch(() => []);
      if (!files.some((f) => f.isFile() && manifests.has(f.name))) continue;
      if ((await realpath(path)) !== path || relative(root, path).startsWith('..')) break;
      found.add(path);
      break;
    }
  }
  return [...found].sort().map((path) => ({
    kind: 'app' as const,
    id: `running:${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
    label: basename(path)
      .replace(/[^\w.-]/g, '_')
      .slice(0, 80),
    path,
  }));
}
