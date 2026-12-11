import { expect, test } from 'bun:test';
import type { Socket } from 'cloudflare:sockets';
import { type Connect, handle, LIMITS, type ProbeResponse, parseHead, sameSecret } from '../src/probe';

const SECRET = 'synthetic-secret-for-tests';
const CALLER = '198.51.100.7';

interface Behaviour {
  /** Ports that accept TCP. */
  open: number[];
  /** Response head per hostname for TLS requests; missing = handshake fails. */
  heads?: Record<string, string>;
}

function fakeConnect(behaviour: Behaviour) {
  const calls: { hostname: string; port: number; sni?: string }[] = [];
  const connect: Connect = (address, options) => {
    const call: { hostname: string; port: number; sni?: string } = { ...address };
    calls.push(call);
    const accepts = behaviour.open.includes(address.port);
    const socket = (sni?: string): Socket => {
      const head = sni === undefined ? undefined : behaviour.heads?.[sni];
      return {
        opened: accepts ? Promise.resolve({}) : Promise.reject(new Error('refused')),
        readable: new ReadableStream<Uint8Array>({
          start(controller) {
            if (head === undefined) controller.error(new Error('handshake failed'));
            else {
              controller.enqueue(new TextEncoder().encode(`${head}\r\n\r\n<html>secret body</html>`));
              controller.close();
            }
          },
        }),
        writable: new WritableStream<Uint8Array>(),
        close: async () => {},
        startTls: (tlsOptions) => {
          call.sni = tlsOptions?.expectedServerHostname;
          return socket(tlsOptions?.expectedServerHostname);
        },
      };
    };
    if (options?.secureTransport === 'on') throw new Error('test expects starttls');
    return socket();
  };
  return { connect, calls };
}

const probe = (body: unknown, init: { secret?: string; ip?: string | null; method?: string; path?: string } = {}) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (init.secret !== '') headers.set('authorization', `Bearer ${init.secret ?? SECRET}`);
  if (init.ip !== null) headers.set('cf-connecting-ip', init.ip ?? CALLER);
  return new Request(`https://probe.example.test${init.path ?? '/probe'}`, {
    method: init.method ?? 'POST',
    headers,
    body: init.method === 'GET' ? undefined : JSON.stringify(body),
  });
};

test('probes only the caller IP, even when the body names other targets', async () => {
  const { connect, calls } = fakeConnect({ open: [443, 8443] });
  const body = {
    target: '203.0.113.9',
    ip: '203.0.113.9',
    ports: [{ port: 443, hostname: '203.0.113.9' }, { port: 8443 }, { port: 22 }],
  };
  const response = await handle(probe(body), { PROBE_SECRET: SECRET }, connect);
  expect(response.status).toBe(200);
  const result = (await response.json()) as ProbeResponse;
  expect(result.ip).toBe(CALLER);
  expect(result.ports).toEqual([
    { port: 443, open: true },
    { port: 8443, open: true },
    { port: 22, open: false },
  ]);
  expect(calls.length).toBe(3);
  expect(calls.every((c) => c.hostname === CALLER)).toBe(true);
});

test('TLS ports send one request per hostname with SNI to the caller IP and report login prompts', async () => {
  const { connect, calls } = fakeConnect({
    open: [443],
    heads: {
      'files.example.test': 'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="x"',
      'preview.example.test': 'HTTP/1.1 200 OK\r\nContent-Type: text/html',
      'sso.example.test': 'HTTP/1.1 302 Found\r\nLocation: https://auth.example.test/login?rd=x',
    },
  });
  const body = {
    ports: [
      { port: 443, tls: true, hosts: ['files.example.test', 'Preview.example.test', 'sso.example.test', 'bad.test'] },
    ],
  };
  const result = (await (await handle(probe(body), { PROBE_SECRET: SECRET }, connect)).json()) as ProbeResponse;
  expect(result.ports[0]).toEqual({
    port: 443,
    open: true,
    tls: true,
    hosts: [
      { host: 'files.example.test', status: 401, login: true },
      { host: 'preview.example.test', status: 200, login: false },
      { host: 'sso.example.test', status: 302, login: true },
      { host: 'bad.test', status: 0, login: false },
    ],
  });
  expect(calls.every((c) => c.hostname === CALLER)).toBe(true);
  expect(calls.filter((c) => c.sni).map((c) => c.sni)).toEqual([
    'files.example.test',
    'preview.example.test',
    'sso.example.test',
    'bad.test',
  ]);
  expect(JSON.stringify(result)).not.toContain('secret body');
});

test('TLS port without hostnames is connect-only and says so', async () => {
  const { connect } = fakeConnect({ open: [443] });
  const result = (await (
    await handle(probe({ ports: [{ port: 443, tls: true }] }), { PROBE_SECRET: SECRET }, connect)
  ).json()) as ProbeResponse;
  expect(result.ports[0]).toEqual({ port: 443, open: true, note: 'TLS not checked: no hostnames' });
});

test('a port that never answers times out as closed', async () => {
  const connect: Connect = () => ({
    opened: new Promise(() => {}),
    readable: new ReadableStream(),
    writable: new WritableStream(),
    close: async () => {},
    startTls: () => {
      throw new Error('unused');
    },
  });
  const response = await handle(probe({ ports: [{ port: 9 }] }), { PROBE_SECRET: SECRET }, connect, { timeoutMs: 20 });
  expect(((await response.json()) as ProbeResponse).ports).toEqual([{ port: 9, open: false }]);
});

test('rejects missing or wrong bearer secrets and an unset secret', async () => {
  const { connect, calls } = fakeConnect({ open: [443] });
  const body = { ports: [{ port: 443 }] };
  expect((await handle(probe(body, { secret: '' }), { PROBE_SECRET: SECRET }, connect)).status).toBe(401);
  expect((await handle(probe(body, { secret: 'wrong' }), { PROBE_SECRET: SECRET }, connect)).status).toBe(401);
  expect((await handle(probe(body, { secret: `${SECRET}x` }), { PROBE_SECRET: SECRET }, connect)).status).toBe(401);
  expect((await handle(probe(body), {}, connect)).status).toBe(503);
  expect((await handle(probe(body, { secret: '' }), { PROBE_SECRET: '' }, connect)).status).toBe(503);
  expect(calls.length).toBe(0);
});

test('only POST /probe with a valid caller IP is served', async () => {
  const { connect, calls } = fakeConnect({ open: [443] });
  const body = { ports: [{ port: 443 }] };
  const env = { PROBE_SECRET: SECRET };
  expect((await handle(probe(body, { path: '/' }), env, connect)).status).toBe(404);
  expect((await handle(probe(body, { method: 'GET' }), env, connect)).status).toBe(405);
  expect((await handle(probe(body, { ip: null }), env, connect)).status).toBe(400);
  expect((await handle(probe(body, { ip: 'example.test' }), env, connect)).status).toBe(400);
  expect(calls.length).toBe(0);
});

test('caps ports, hostnames and body size, and validates input', async () => {
  const { connect, calls } = fakeConnect({ open: [] });
  const env = { PROBE_SECRET: SECRET };
  const status = async (body: unknown) => (await handle(probe(body), env, connect)).status;
  const ports = (n: number) => Array.from({ length: n }, (_, i) => ({ port: 1000 + i }));
  expect(await status({ ports: ports(LIMITS.ports + 1) })).toBe(400);
  const hosts = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}.example.test`);
  expect(
    await status({
      ports: [
        { port: 443, tls: true, hosts: hosts(20, 'a') },
        { port: 8443, tls: true, hosts: hosts(LIMITS.hosts - 19, 'b') },
      ],
    }),
  ).toBe(400);
  expect(await status({ ports: [] })).toBe(400);
  expect(await status({ ports: [{ port: 0 }] })).toBe(400);
  expect(await status({ ports: [{ port: 70000 }] })).toBe(400);
  expect(await status({ ports: [{ port: 443 }, { port: 443 }] })).toBe(400);
  expect(await status({ ports: [{ port: 443, hosts: ['http://x.test/'] }] })).toBe(400);
  expect(await status({ ports: [{ port: 443, hosts: ['a.test', 'a.test'] }], pad: 'x'.repeat(LIMITS.bodyBytes) })).toBe(
    413,
  );
  expect(calls.length).toBe(0);
  expect(await status({ ports: ports(LIMITS.ports) })).toBe(200);
});

test('parseHead reads status and login hints only', () => {
  expect(parseHead('HTTP/1.1 200 OK')).toEqual({ status: 200, login: false });
  expect(parseHead('HTTP/1.1 407 Proxy Authentication Required')).toEqual({ status: 407, login: true });
  expect(parseHead('HTTP/1.1 301 Moved\r\nLocation: /signin')).toEqual({ status: 301, login: true });
  expect(parseHead('HTTP/1.1 301 Moved\r\nLocation: https://www.example.test/')).toEqual({
    status: 301,
    login: false,
  });
  expect(parseHead('HTTP/1.1 302 Found\r\nLocation: /authors/list')).toEqual({ status: 302, login: false });
  expect(parseHead('garbage')).toEqual({ status: 0, login: false });
});

test('sameSecret compares equal secrets only', async () => {
  expect(await sameSecret('abc', 'abc')).toBe(true);
  expect(await sameSecret('abc', 'abd')).toBe(false);
  expect(await sameSecret('', '')).toBe(false);
});
