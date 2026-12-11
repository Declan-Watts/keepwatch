import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../src/api';
import { credentialHash, newCredential, writePrivate } from '../src/auth';
import { parseConfig } from '../src/config';
import { Keepwatch } from '../src/store/snapshot';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;

async function run(config: string, args: string[]) {
  const child = Bun.spawn({
    cmd: [Bun.which('bun') ?? 'bun', cli, ...args],
    env: { ...Bun.env, KEEPWATCH_CONFIG: config },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: AbortSignal.timeout(5000),
  });
  const [exit, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  return { exit, stdout, stderr };
}

test('issues, lists and revokes labelled sessions that store only a hash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-cli-'));
  const configPath = join(dir, 'keepwatch.yaml');
  const source = `server: {data_dir: ${dir}}\nauth: {password_hash_file: ${join(dir, 'password.hash')}}`;
  try {
    await writeFile(configPath, 'mode: demo');
    expect((await run(configPath, ['session', 'list'])).stderr).toContain('Set auth.password_hash_file');

    await writeFile(configPath, source);
    writePrivate(
      join(dir, 'password.hash'),
      await Bun.password.hash(newCredential(), { algorithm: 'argon2id', memoryCost: 1024, timeCost: 2 }),
    );
    const before = Date.now();
    const issued = await run(configPath, ['session', 'issue', '--ttl', '2h', '--label', 'terra-check']);
    expect(issued.exit).toBe(0);
    const credential = issued.stdout.trim();
    expect(credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.stderr).toContain('Session terra-check expires');
    expect(issued.stderr).not.toContain(credential);

    // Demo mode (the default) keeps its database under data_dir/demo, like the server.
    const db = new Database(join(dir, 'demo', 'keepwatch.db'), { readonly: true });
    try {
      const row = db
        .query<{ id_hash: string; expires: number; user_agent: string }, []>(
          'SELECT id_hash, expires, user_agent FROM sessions',
        )
        .get();
      expect(row?.id_hash).toBe(credentialHash(credential));
      expect(row?.user_agent).toBe('cli:terra-check');
      expect(row?.expires).toBeGreaterThanOrEqual(before + 2 * 3_600_000);
      expect(row?.expires).toBeLessThan(Date.now() + 2 * 3_600_000 + 1000);
    } finally {
      db.close();
    }

    const watch = new Keepwatch(parseConfig(source));
    try {
      const api = createApi(watch);
      const me = await api.request('http://localhost:8762/api/auth/me', {
        headers: { Cookie: `kw_session=${credential}` },
      });
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ configured: true, authenticated: true });
    } finally {
      await watch.close();
    }

    const duplicate = await run(configPath, ['session', 'issue', '--label', 'terra-check', '--ttl', '1d']);
    expect(duplicate.exit).toBe(1);
    expect(duplicate.stderr).toContain('already exists');
    for (const args of [
      ['session', 'issue', '--ttl', '31d', '--label', 'long'],
      ['session', 'issue', '--ttl', '30s', '--label', 'short'],
      ['session', 'issue', '--ttl', '1h', '--label', '-bad'],
      ['session', 'issue', '--ttl', '1h'],
    ]) {
      const bad = await run(configPath, args);
      expect(bad.exit).toBe(1);
      expect(bad.stdout).toBe('');
    }
    for (const args of [
      ['session', 'issue', '--ttl', '1h', '--label', 'x', '--extra', 'y'],
      ['session', 'list', 'extra'],
      ['session', 'revoke'],
    ]) {
      expect((await run(configPath, args)).stderr).toContain('Usage:');
    }

    const listed = await run(configPath, ['session', 'list']);
    expect(listed.exit).toBe(0);
    expect(listed.stdout).toMatch(/^terra-check\texpires \S+Z\tlast seen \S+Z\n$/);

    expect((await run(configPath, ['session', 'revoke', 'terra-check'])).exit).toBe(0);
    expect((await run(configPath, ['session', 'list'])).stdout).toBe('');
    const missing = await run(configPath, ['session', 'revoke', 'terra-check']);
    expect(missing.exit).toBe(1);
    expect(missing.stderr).toContain('No session with that label.');
  } finally {
    await rm(dir, { recursive: true });
  }
}, 30_000);

test('adds, lists and revokes per-host agent tokens that store only a hash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-cli-'));
  const configPath = join(dir, 'keepwatch.yaml');
  const tokensFile = join(dir, 'agent-tokens.json');
  try {
    await writeFile(configPath, 'mode: demo');
    const unset = await run(configPath, ['agent-token', 'list']);
    expect(unset.exit).toBe(1);
    expect(unset.stderr).toContain('Set collectors.keepwatch_agent.tokens_file');

    await writeFile(configPath, `collectors: { keepwatch_agent: { enabled: false, tokens_file: ${tokensFile} } }`);
    const added = await run(configPath, ['agent-token', 'add', 'web-01']);
    expect(added.exit).toBe(0);
    const token = added.stdout.trim();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(added.stderr).not.toContain(token);
    const stored = await Bun.file(tokensFile).text();
    expect(stored).not.toContain(token);
    expect(stored).toContain(credentialHash(token));
    expect((await run(configPath, ['agent-token', 'add', 'nas-01'])).exit).toBe(0);

    const duplicate = await run(configPath, ['agent-token', 'add', 'web-01']);
    expect(duplicate.exit).toBe(1);
    expect(duplicate.stderr).toContain('already has an agent token');
    const bad = await run(configPath, ['agent-token', 'add', '../etc']);
    expect(bad.exit).toBe(1);
    expect(bad.stdout).toBe('');
    for (const args of [
      ['agent-token', 'list', 'extra'],
      ['agent-token', 'add'],
      ['agent-token', 'revoke', 'a', 'b'],
    ]) {
      expect((await run(configPath, args)).stderr).toContain('Usage:');
    }

    expect((await run(configPath, ['agent-token', 'list'])).stdout).toBe('web-01\nnas-01\n');
    expect((await run(configPath, ['agent-token', 'revoke', 'nas-01'])).exit).toBe(0);
    expect((await run(configPath, ['agent-token', 'list'])).stdout).toBe('web-01\n');
    const missing = await run(configPath, ['agent-token', 'revoke', 'nas-01']);
    expect(missing.exit).toBe(1);
    expect(missing.stderr).toContain('No agent token for that host.');
  } finally {
    await rm(dir, { recursive: true });
  }
}, 30_000);
