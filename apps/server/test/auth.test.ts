import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../src/api';
import { credentialHash, newCredential, readPasswordHash, sessionSeconds, writePrivate } from '../src/auth';
import { parseConfig } from '../src/config';
import { Keepwatch } from '../src/store/snapshot';

const cli = `../src/cli.ts`;
const entry = (relative: string) => new URL(relative, import.meta.url).pathname;
const sessionMs = sessionSeconds * 1000;

async function run(file: string, script: string, args: string[] = [], input?: string) {
  const process = Bun.spawn({
    cmd: [Bun.which('bun') ?? 'bun', entry(script), ...args],
    env: { ...Bun.env, KEEPWATCH_CONFIG: file },
    stdin: input === undefined ? 'ignore' : new Blob([input]),
    stdout: 'pipe',
    stderr: 'pipe',
    signal: AbortSignal.timeout(5000),
  });
  const [exit, stdout, stderr] = await Promise.all([process.exited, process.stdout.text(), process.stderr.text()]);
  return { exit, stdout, stderr };
}

function ownerConfig(dir: string, host = 'localhost') {
  return `server: {host: ${JSON.stringify(host)}, data_dir: ${dir}}
auth: {password_hash_file: ${join(dir, 'password.hash')}}
mcp: {tokens_file: ${join(dir, 'mcp.json')}}`;
}

async function passwordFile(dir: string) {
  const password = newCredential();
  const hash = await Bun.password.hash(password, { algorithm: 'argon2id', memoryCost: 1024, timeCost: 2 });
  writePrivate(join(dir, 'password.hash'), hash);
  return password;
}

function loginPayload(password: string, headers?: RequestInit['headers']): RequestInit {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  return { method: 'POST', headers: requestHeaders, body: JSON.stringify({ password }) };
}

test('creates a private Argon2id hash and refuses to start a non-loopback server without a usable hash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-auth-'));
  const configPath = join(dir, 'keepwatch.yaml');
  try {
    await writeFile(configPath, `server: {host: '::', data_dir: ${dir}}`);
    const missing = await run(configPath, '../src/index.ts');
    expect(missing.exit).toBe(1);
    expect(missing.stderr).toContain('server.host requires auth.password_hash_file');
    expect(readPasswordHash(parseConfig('server: {host: "::1"}'))).toBeUndefined();
    expect(readPasswordHash(parseConfig('server: {host: 127.0.0.2}'))).toBeUndefined();

    const source = ownerConfig(dir, '0.0.0.0');
    await writeFile(configPath, source);
    const config = parseConfig(source);
    const path = join(dir, 'password.hash');
    expect(() => readPasswordHash(config)).toThrow('Cannot read Keepwatch password hash');
    const password = newCredential();
    const created = await run(configPath, cli, ['set-password'], `${password}\n`);
    expect(created.exit).toBe(0);
    expect(created.stdout).toBe('');
    expect(created.stderr).not.toContain(password);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const saved = readPasswordHash(config);
    expect(saved?.startsWith('$argon2id$')).toBe(true);
    expect(saved && (await Bun.password.verify(password, saved))).toBe(true);
    await chmod(path, 0o644);
    expect(() => readPasswordHash(config)).toThrow('mode 0600');
    writePrivate(path, '$argon2id$invalid');
    expect(() => readPasswordHash(config)).toThrow('Invalid Keepwatch password hash');
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('protects dashboard routes, stores only a session hash, renews expiry, and invalidates on logout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-sessions-'));
  const password = await passwordFile(dir);
  const watch = new Keepwatch(parseConfig(ownerConfig(dir, 'keepwatch.example.test')));
  const host = 'https://keepwatch.example.test';
  let now = Date.now();
  const api = createApi(watch, undefined, () => now);
  const request = (path: string, init?: RequestInit) => api.request(`${host}${path}`, init);
  try {
    for (const route of ['/api/auth/me', '/api/health', '/api/apps', '/api/events', '/api/unknown']) {
      const denied = await request(route);
      expect(denied.status).toBe(401);
      expect(await denied.json()).toEqual({ error: 'Authentication required' });
    }
    expect((await request('/api/apps', { method: 'POST' })).status).toBe(401);
    expect(
      (await request('/api/auth/login', loginPayload(password, { Origin: 'https://foreign.example.test' }))).status,
    ).toBe(403);
    expect((await request('/api/auth/login', loginPayload(newCredential()))).status).toBe(401);
    const login = await request(
      '/api/auth/login',
      loginPayload(password, { Origin: host, 'User-Agent': 'Synthetic Client' }),
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^kw_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain(`Max-Age=${sessionSeconds}`);
    const session = cookie.split(';')[0] ?? '';
    const credential = session.slice('kw_session='.length);
    const db = new Database(join(dir, 'demo', 'keepwatch.db'), { readonly: true });
    try {
      expect(db.query('SELECT * FROM sessions').get()).toEqual({
        id_hash: credentialHash(credential),
        created: now,
        last_seen: now,
        expires: now + sessionMs,
        user_agent: 'Synthetic Client',
      });
      now += sessionMs - 5;
      const mySession = await request('/api/auth/me', { headers: { Cookie: session } });
      expect(await mySession.json()).toEqual({ configured: true, authenticated: true });
      expect(mySession.headers.get('set-cookie')).toContain(`Max-Age=${sessionSeconds}`);
      expect(db.query('SELECT last_seen, expires FROM sessions').get()).toEqual({
        last_seen: now,
        expires: now + sessionMs,
      });
      now += 10;
      const headers = { Cookie: session };
      expect((await request('/api/health', { headers })).status).toBe(200);
      expect(
        (await request('/api/apps', { method: 'POST', headers: { ...headers, Host: 'untrusted.example.test' } }))
          .status,
      ).toBe(403);
      expect(
        (
          await request('/api/auth/logout', {
            method: 'POST',
            headers: { ...headers, Origin: 'https://foreign.example.test' },
          })
        ).status,
      ).toBe(403);

      const stream = await request('/api/events', { headers });
      const reader = stream.body?.getReader();
      try {
        expect(stream.headers.get('cache-control')).toBe('no-store');
        await reader?.read();
        const logout = await request('/api/auth/logout', { method: 'POST', headers });
        expect(await logout.json()).toEqual({ ok: true });
        expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
        expect((await request('/api/auth/me', { headers })).status).toBe(401);
        expect(db.query('SELECT * FROM sessions').get()).toBeNull();
        watch.switchDemo('incident');
        expect((await reader?.read())?.done).toBe(true);
      } finally {
        await reader?.cancel();
      }

      const loginAgain = await request('/api/auth/login', loginPayload(password));
      const newer = loginAgain.headers.get('set-cookie')?.split(';')[0] ?? '';
      expect(newer).not.toBe(session);
      now += sessionMs;
      expect((await request('/api/auth/me', { headers: { Cookie: newer } })).status).toBe(401);
    } finally {
      db.close();
    }
  } finally {
    await watch.close();
    await rm(dir, { recursive: true });
  }
});

test('uses the actual peer for a sliding five-attempt login limit and trusts HTTPS forwarding only locally', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-rate-'));
  const password = await passwordFile(dir);
  const watch = new Keepwatch(parseConfig(ownerConfig(dir)), { memory: true });
  let now = Date.now();
  const api = createApi(watch, undefined, () => now);
  const login = (clientIp: string, secret: string, headers?: RequestInit['headers'], url = 'http://localhost') =>
    api.request(`${url}/api/auth/login`, loginPayload(secret, headers), { clientIp });
  try {
    const firstClient = '192.0.2.4';
    const wrong = newCredential();
    expect((await login(firstClient, wrong)).status).toBe(401);
    now += 10_000;
    for (let i = 0; i < 4; i++) {
      expect((await login(firstClient, wrong, { 'X-Forwarded-For': `192.0.2.${10 + i}` })).status).toBe(401);
    }
    const limited = await login(firstClient, password);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('50');
    const independent = await login('192.0.2.5', password, { 'X-Forwarded-Proto': 'https' });
    expect(independent.status).toBe(200);
    expect(independent.headers.get('set-cookie')).not.toContain('Secure');
    now += 50_000;
    expect((await login(firstClient, password)).status).toBe(200);
    expect((await login(firstClient, password)).status).toBe(429);

    const proxied = await login(
      '127.0.0.1',
      password,
      { 'X-Forwarded-Proto': 'https', Origin: 'https://keepwatch.example.test' },
      'http://keepwatch.example.test',
    );
    expect(proxied.status).toBe(200);
    expect(proxied.headers.get('set-cookie')).toContain('Secure');
  } finally {
    await watch.close();
    await rm(dir, { recursive: true });
  }
});

test('manages hashed bearer tokens with the CLI and revokes HTTP MCP access immediately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-tokens-'));
  const configPath = join(dir, 'keepwatch.yaml');
  const source = ownerConfig(dir);
  await passwordFile(dir);
  await writeFile(configPath, source);
  const watch = new Keepwatch(parseConfig(source), { memory: true });
  const api = createApi(watch);
  const command = (...args: string[]) => run(configPath, cli, ['mcp-token', ...args]);
  const mcp = (bearer?: string) =>
    api.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
  try {
    expect((await command('list')).stdout).toBe('');
    const denied = await mcp();
    expect(denied.status).toBe(401);
    expect(denied.headers.get('www-authenticate')).toBe('Bearer');
    expect((await mcp(newCredential())).status).toBe(401);
    const added = await command('add', 'synthetic-client');
    expect(added.exit).toBe(0);
    const token = added.stdout.trim();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const file = join(dir, 'mcp.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const entries = await readFile(file, 'utf8');
    expect(entries).not.toContain(token);
    expect(JSON.parse(entries)).toEqual([{ name: 'synthetic-client', hash: credentialHash(token), purpose: 'mcp' }]);
    expect((await command('add', 'synthetic-client')).exit).toBe(1);
    expect((await command('list')).stdout).toBe('synthetic-client\n');

    const authorized = await mcp(token);
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toMatchObject({
      result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'hosts.list' })]) },
    });
    expect((await api.request('/api/hosts', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);

    expect((await command('revoke', 'synthetic-client')).exit).toBe(0);
    expect((await command('list')).stdout).toBe('');
    expect((await mcp(token)).status).toBe(401);
  } finally {
    await watch.close();
    await rm(dir, { recursive: true });
  }
});

test('a remote HTTPS proxy is trusted only from its listed address and only for the listed host names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-proxy-'));
  const password = await passwordFile(dir);
  const config =
    parseConfig(`server: {host: localhost, data_dir: ${dir}, trusted_proxies: [100.64.0.9], allowed_hosts: [keepwatch.example.test]}
auth: {password_hash_file: ${join(dir, 'password.hash')}}`);
  const watch = new Keepwatch(config, { memory: true });
  const api = createApi(watch);
  const login = (clientIp: string, host: string, proto = 'https') =>
    api.request(
      `http://${host}/api/auth/login`,
      loginPayload(password, {
        'X-Forwarded-Proto': proto,
        'X-Forwarded-For': '198.51.100.7',
        Origin: `https://${host}`,
      }),
      { clientIp },
    );
  try {
    const ok = await login('100.64.0.9', 'keepwatch.example.test');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toContain('Secure');
    // Wrong proxy address, an unlisted host name, or plain HTTP: refused at the origin check.
    expect((await login('100.64.0.10', 'keepwatch.example.test')).status).toBe(403);
    expect((await login('100.64.0.9', 'other.example.test')).status).toBe(403);
    expect((await login('100.64.0.9', 'keepwatch.example.test', 'http')).status).toBe(403);
  } finally {
    await watch.close();
    await rm(dir, { recursive: true });
  }
});
