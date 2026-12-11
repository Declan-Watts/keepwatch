import { expect, test } from 'bun:test';
import type { PortForward } from '@keepwatch/shared';
import { asusCollector, parseAppGet, parseRuleList, WanCounters } from '../src/collectors/asus';
import type { Fetch } from '../src/collectors/http';
import { CollectorError } from '../src/collectors/types';
import { parseConfig } from '../src/config';
import { HOUR } from '../src/time';

const recorded = await Bun.file(new URL('./fixtures/asus-appget.json', import.meta.url)).text();
const SECRET = 'fixture-placeholder-password';
process.env.KEEPWATCH_FAKE_ASUS = JSON.stringify({ username: 'observer', password: SECRET });

function config(upnp = false) {
  const { asus } = parseConfig(`
    collectors:
      asus:
        enabled: true
        url: https://router.example.test:8443
        credentials_file: env:KEEPWATCH_FAKE_ASUS
        insecure_tls: true
        upnp: ${upnp}
  `).collectors;
  if (!asus.enabled) throw new Error('Invalid fixture config');
  return asus;
}

type Call = { method: string; path: string; headers: Headers; body?: string };

/** A fake router: `login` and `appGet` answers can be swapped per test. */
function router(options: { login?: () => Response; appGet?: () => Response } = {}) {
  const calls: Call[] = [];
  let body = recorded;
  const fetcher: Fetch = async (target, init) => {
    const url = new URL(target);
    expect(url.hostname).toBe('router.example.test');
    expect(init?.tls?.rejectUnauthorized).toBe(false);
    const headers = new Headers(init?.headers);
    expect(headers.get('User-Agent')).toBe('asusrouter-Android-DUTUtil-1.0');
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, headers, body: init?.body?.toString() });
    if (url.pathname === '/login.cgi') return options.login?.() ?? Response.json({ asus_token: 'tok123' });
    if (url.pathname === '/appGet.cgi') return options.appGet?.() ?? new Response(body);
    if (url.pathname === '/Logout.asp') return new Response('<html></html>');
    throw new Error(`Unexpected ${url.pathname}`);
  };
  return {
    calls,
    fetcher,
    setData(patch: Record<string, unknown>) {
      body = JSON.stringify({ ...JSON.parse(recorded), ...patch });
    },
  };
}

const ctx = (now: Date) => ({ now, signal: new AbortController().signal, hosts: () => [], apps: () => [] });
const start = new Date('2026-12-10T09:00:00Z');
const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);

test('parses vts_rulelist entries, ranges, BOTH and encoded separators', () => {
  const forwards = parseRuleList(JSON.parse(recorded).vts_rulelist);
  expect(forwards.map((f) => [f.id, f.targetIp, f.targetPort, f.service])).toEqual([
    ['router:tcp:443', '10.77.0.20', 443, 'web'],
    ['router:tcp:27015', '10.77.0.31', 27015, 'game (27015–27020)'],
    ['router:udp:27015', '10.77.0.31', 27015, 'game (27015–27020)'],
    ['router:udp:51820', '10.77.0.20', 51820, 'vpn'],
  ]);
  expect(forwards.every((f) => f.source === 'router')).toBe(true);
  expect(parseRuleList('')).toEqual([]);
  expect(parseRuleList('<a>22>10.0.0.5>2222>TCP>203.0.113.9')).toMatchObject([{ externalPort: 22, targetPort: 2222 }]);
});

test('parses appGet bodies leniently', () => {
  expect(parseAppGet('{"a":"1","b":{"c":"2",},}')).toEqual({ a: '1', b: { c: '2' } });
  expect(parseAppGet('<html>login</html>')).toBeUndefined();
});

test('logs in, reads once, logs out and maps the router', async () => {
  const fake = router();
  const result = await asusCollector(config(), { fetcher: fake.fetcher }).run(ctx(start));
  expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
    'POST /login.cgi',
    'GET /appGet.cgi',
    'GET /Logout.asp',
  ]);
  const [login, read, logout] = fake.calls;
  const auth = new URLSearchParams(login?.body).get('login_authorization') ?? '';
  expect(Buffer.from(auth, 'base64').toString()).toBe(`observer:${SECRET}`);
  expect(read?.headers.get('Cookie')).toBe('asus_token=tok123');
  expect(logout?.headers.get('Cookie')).toBe('asus_token=tok123');
  expect(result.warning).toBeUndefined();
  expect(result.hosts).toEqual([
    {
      id: 'router:rt-example',
      name: 'ASUS RT-EXAMPLE',
      kind: 'router',
      status: 'ok',
      ip: '10.77.0.1',
      model: 'RT-EXAMPLE',
      os: 'ASUSWRT 3.0.0.4.388_99999',
      uptimeSeconds: 86400,
    },
  ]);
  expect(result.network?.forwards).toHaveLength(4);
  expect(result.network?.wan).toEqual({ ip: '203.0.113.45' });
  expect(result.network?.events).toEqual([]);
  expect(result.metrics).toContainEqual({
    hostId: 'router:rt-example',
    metric: 'wanInBytesTotal',
    ts: start.getTime() / 1000,
    value: 1_000_000_000,
  });
  expect(result.items).toBe('4 forwards, 1 clients online');
  expect(JSON.stringify(result)).not.toContain(SECRET);
});

test('turns counters into WAN bytes and reports new LAN devices after the first read', async () => {
  const fake = router();
  const collector = asusCollector(config(), { fetcher: fake.fetcher });
  await collector.run(ctx(start));
  const clients = JSON.parse(recorded).get_clientlist;
  fake.setData({
    netdev: { INTERNET_rx: '0x3B9ACA64', INTERNET_tx: '0x1DCD6532' },
    get_clientlist: {
      ...clients,
      '02:00:00:00:00:03': { mac: '02:00:00:00:00:03', name: 'Doorbell', vendor: 'Example Labs', isOnline: '1' },
      '02:00:00:00:00:04': { mac: '02:00:00:00:00:04', name: '', vendor: '', isOnline: '1' },
    },
  });
  const result = await collector.run(ctx(later(600)));
  expect(result.network?.wan).toMatchObject({ ip: '203.0.113.45', inBytes24h: 100, outBytes24h: 50 });
  expect(result.network?.wan?.in?.values.at(-1)).toBe(100);
  expect(result.network?.events).toMatchObject([
    { kind: 'device', title: 'New device on LAN', verdict: 'Unknown device, no name', severity: 'warn' },
    { kind: 'device', title: 'New device on LAN', verdict: 'Doorbell, Example Labs', severity: 'info' },
  ]);
  // Seen devices are not reported again.
  const third = await collector.run(ctx(later(1200)));
  expect(third.network?.events).toHaveLength(2);
});

test('backs off when the router has another admin session and never logs in more often than the interval', async () => {
  let busy = true;
  const fake = router({
    login: () => (busy ? Response.json({ error_status: '2' }) : Response.json({ asus_token: 'tok123' })),
  });
  const collector = asusCollector(config(), { fetcher: fake.fetcher });
  const first = await collector.run(ctx(start));
  expect(first.warning).toContain('another admin session');
  expect(first.hosts).toBeUndefined();
  expect(first.network).toBeUndefined();
  expect(fake.calls.map((c) => c.path)).toEqual(['/login.cgi']);

  busy = false;
  expect(await collector.run(ctx(later(60)))).toEqual({});
  expect(fake.calls).toHaveLength(1);

  const next = await collector.run(ctx(later(600)));
  expect(next.hosts).toHaveLength(1);
  expect(fake.calls.map((c) => c.path)).toEqual(['/login.cgi', '/login.cgi', '/appGet.cgi', '/Logout.asp']);
});

test('always logs out when the read fails', async () => {
  for (const appGet of [() => new Response('oops', { status: 500 }), () => new Response('<html>login</html>')]) {
    const fake = router({ appGet });
    const run = asusCollector(config(), { fetcher: fake.fetcher }).run(ctx(start));
    await expect(run).rejects.toBeInstanceOf(CollectorError);
    expect(fake.calls.map((c) => c.path)).toEqual(['/login.cgi', '/appGet.cgi', '/Logout.asp']);
  }
});

test('reports wrong credentials without echoing them', async () => {
  const fake = router({ login: () => Response.json({ error_status: '3' }) });
  const run = asusCollector(config(), { fetcher: fake.fetcher }).run(ctx(start));
  await expect(run).rejects.toThrow('ASUS router rejected the credentials');
  expect(fake.calls.map((c) => c.path)).toEqual(['/login.cgi']);
});

test('keeps UPnP mappings and the last router forwards while the router is busy', async () => {
  let busy = false;
  let mappings: PortForward[] = [];
  const upnpForward = (port: number): PortForward => ({
    id: `upnp:tcp:${port}`,
    externalPort: port,
    protocol: 'tcp',
    targetIp: '10.77.0.31',
    targetPort: port,
    service: 'Game client',
    source: 'upnp',
    addedBy: 'UPnP',
    risk: 'warn',
  });
  const fake = router({
    login: () => (busy ? Response.json({ error_status: '2' }) : Response.json({ asus_token: 'tok123' })),
  });
  const preferred: (string | undefined)[] = [];
  const collector = asusCollector(config(true), {
    fetcher: fake.fetcher,
    upnp: async (_signal, preferHost) => {
      preferred.push(preferHost);
      return mappings;
    },
  });
  await collector.run(ctx(start));
  busy = true;
  mappings = [upnpForward(3074)];
  const result = await collector.run(ctx(later(600)));
  expect(preferred).toEqual(['10.77.0.1', '10.77.0.1']);
  expect(result.warning).toContain('another admin session');
  expect(result.hosts).toBeUndefined();
  expect(result.network?.forwards?.map((f) => f.id)).toEqual([
    'router:tcp:443',
    'router:tcp:27015',
    'router:udp:27015',
    'router:udp:51820',
    'upnp:tcp:3074',
  ]);
  expect(result.network?.events).toMatchObject([
    { kind: 'upnp', title: 'UPnP opened port 3074', verdict: 'Game client on 10.77.0.31', severity: 'warn' },
  ]);
});

test('WAN counters survive a counter reset and fill hourly series', () => {
  const wan = new WanCounters();
  const t0 = 1_800_000_000 - (1_800_000_000 % HOUR);
  expect(wan.view(t0)).toEqual({});
  wan.add(t0, 1000, 500);
  wan.add(t0 + 600, 1600, 700);
  wan.add(t0 + HOUR, 200, 100); // reboot: counters restart
  const view = wan.view(t0 + HOUR);
  expect(view.inBytes24h).toBe(800);
  expect(view.outBytes24h).toBe(300);
  expect(view.in?.values.slice(-2)).toEqual([600, 200]);
  expect(view.in?.values.filter((v) => v === null)).toHaveLength(22);
});
