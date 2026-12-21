import { expect, test } from 'bun:test';
import type { NetworkView, PortForward } from '@keepwatch/shared';
import type { Fetch } from '../src/collectors/http';
import {
  type ProbeConfig,
  type ProbeResponse,
  probeCollector,
  probeFindings,
  probePorts,
  probeResults,
} from '../src/collectors/probe';
import type { CollectorContext } from '../src/collectors/types';

const SECRET = 'synthetic-probe-secret';
const config: ProbeConfig = {
  enabled: true,
  url: 'https://probe.example.test/',
  secret_file: 'env:KEEPWATCH_TEST_PROBE_SECRET',
  interval: 3600,
};

const forward = (f: Partial<PortForward> & Pick<PortForward, 'id' | 'externalPort'>): PortForward => ({
  protocol: 'tcp',
  targetPort: f.externalPort,
  source: 'router',
  risk: 'ok',
  ...f,
});

const view = (forwards: PortForward[], wanIp?: string): NetworkView => ({
  nodes: [],
  edges: [],
  forwards,
  firewall: [],
  traffic: { wan: wanIp ? { ip: wanIp } : {}, talkers: [], blocked: [], events: [] },
});

const context = (network?: NetworkView): CollectorContext => ({
  now: new Date('2026-10-15T11:00:00Z'),
  signal: new AbortController().signal,
  hosts: () => [],
  apps: () => [],
  ...(network ? { network: () => network } : {}),
});

const forwards = [
  forward({
    id: 'fw-https',
    externalPort: 443,
    targetHostId: 'proxy',
    vhosts: [
      { host: 'Files.example.test', upstream: 'files:80', login: true },
      { host: 'preview.example.test', upstream: 'preview:5173', login: false },
      { host: '*.example.test', upstream: 'wild:80', login: false },
    ],
  }),
  forward({ id: 'fw-game', externalPort: 25565, targetHostId: 'game' }),
  forward({ id: 'fw-voice', externalPort: 9987, protocol: 'udp' }),
  forward({ id: 'fw-alt', externalPort: 8443, targetPort: 443 }),
];

test('probePorts builds TCP ports with valid hostnames for TLS ports and skips UDP', () => {
  expect(probePorts(forwards)).toEqual({
    ports: [
      { port: 443, tls: true, hosts: ['files.example.test', 'preview.example.test'] },
      { port: 8443, tls: true },
      { port: 25565 },
    ],
    skipped: 0,
  });
});

test('probePorts respects the Worker caps on ports and hostnames', () => {
  const many = Array.from({ length: 25 }, (_, i) =>
    forward({
      id: `fw-${i}`,
      externalPort: 10_000 + i,
      vhosts: Array.from({ length: 4 }, (_, j) => ({ host: `s${i}-${j}.example.test`, upstream: 'x:80', login: true })),
    }),
  );
  const { ports, skipped } = probePorts(many);
  expect(ports).toHaveLength(20);
  expect(skipped).toBe(5);
  expect(ports.flatMap((p) => p.hosts ?? [])).toHaveLength(30);
  expect(ports.every((p) => p.tls)).toBe(true);
});

const workerResult: ProbeResponse = {
  ip: '198.51.100.7',
  at: '2026-10-15T11:00:01.000Z',
  ports: [
    {
      port: 443,
      open: true,
      tls: true,
      hosts: [
        { host: 'files.example.test', status: 401, login: true },
        { host: 'preview.example.test', status: 200, login: false },
      ],
    },
    { port: 8443, open: true, note: 'TLS not checked: no hostnames' },
    { port: 25565, open: false },
  ],
};

test('probeResults turns Worker output into short evidence lines', () => {
  expect(probeResults(workerResult)).toEqual({
    443: {
      state: 'open',
      at: workerResult.at,
      detail: [
        'TCP open',
        'TLS ok',
        '2 of 2 hostnames answer',
        '1 without a login',
        'preview.example.test: 200, no login',
      ],
    },
    8443: { state: 'open', at: workerResult.at, detail: ['TCP open', 'TLS not checked: no hostnames'] },
    25565: { state: 'no-answer', at: workerResult.at, detail: ['No answer from outside'] },
  });
});

test('collector posts ports with the bearer secret and writes probes keyed by external port', async () => {
  process.env.KEEPWATCH_TEST_PROBE_SECRET = SECRET;
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher: Fetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json(workerResult);
  };
  const result = await probeCollector(config, fetcher).run(context(view(forwards, '198.51.100.7')));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('https://probe.example.test/probe');
  expect(calls[0]?.init?.method).toBe('POST');
  expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe(`Bearer ${SECRET}`);
  const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(['ports']);
  expect(result.network?.probes?.[443]?.state).toBe('open');
  expect(result.network?.probes?.[25565]?.state).toBe('no-answer');
  expect(result.items).toBe('3 ports probed · 2 open');
  expect(result.warning).toBeUndefined();
});

test('collector warns when the Worker sees another public IP than the router', async () => {
  process.env.KEEPWATCH_TEST_PROBE_SECRET = SECRET;
  const fetcher: Fetch = async () => Response.json(workerResult);
  const result = await probeCollector(config, fetcher).run(context(view(forwards, '203.0.113.20')));
  expect(result.warning).toBe('Probe saw a different public IP than the router reports');
  expect(result.warning).not.toContain('203.0.113');
});

test('collector skips the Worker when there is nothing to probe', async () => {
  let called = false;
  const fetcher: Fetch = async () => {
    called = true;
    return Response.json(workerResult);
  };
  const result = await probeCollector(config, fetcher).run(context(view([forwards[2] as PortForward])));
  expect(called).toBe(false);
  expect(result.network?.probes).toEqual({});
  await expect(probeCollector(config, fetcher).run(context())).rejects.toThrow('Network view is not available yet');
});

test('collector reports Worker failures without leaking details', async () => {
  process.env.KEEPWATCH_TEST_PROBE_SECRET = SECRET;
  const run = (fetcher: Fetch) => probeCollector(config, fetcher).run(context(view(forwards)));
  await expect(run(async () => new Response('nope', { status: 401 }))).rejects.toThrow(
    'Probe worker rejected the secret',
  );
  await expect(run(async () => new Response('boom', { status: 502 }))).rejects.toThrow(
    'Probe worker returned HTTP 502',
  );
  await expect(run(async () => Response.json({ ip: 1 }))).rejects.toThrow('Probe worker returned unexpected data');
  await expect(
    run(async () => {
      throw new Error(`connect failed to ${SECRET}`);
    }),
  ).rejects.toThrow('Probe worker request failed');
  delete process.env.KEEPWATCH_TEST_PROBE_SECRET;
  await expect(run(async () => Response.json(workerResult))).rejects.toThrow('Cannot read the probe secret');
});

test('probeFindings flags open sites without a login and forwards nothing answers', () => {
  const probes = probeResults(workerResult);
  const probed = view(forwards.map((f) => ({ ...f, probe: probes[f.externalPort] })));
  const findings = probeFindings(probed);
  expect(findings.map((f) => [f.id, f.severity, f.title, f.hostId])).toEqual([
    ['probe:fw-https:no-login', 'warn', 'Port 443 open without login', 'proxy'],
    // Quiet forwards come as one finding listing the ports (no single host).
    ['probe:no-answer', 'info', 'Forward 25565 answers nothing', undefined],
  ]);
  expect(findings[0]?.basedOn).toEqual(['Outside probe', '1 without a login', 'preview.example.test: 200, no login']);
  expect(findings.every((f) => f.source === 'probe' && f.link?.page === 'network')).toBe(true);
});

test('probeFindings ignores stale UDP results and groups only quiet TCP forwards', () => {
  const quiet = { state: 'no-answer' as const, at: '2026-10-15T11:00:00.000Z', detail: ['No answer from outside'] };
  const findings = probeFindings(
    view([
      forward({ id: 'udp-only', externalPort: 9987, protocol: 'udp', probe: quiet }),
      forward({ id: 'a-udp', externalPort: 27015, protocol: 'udp', probe: probeResults(workerResult)[443] }),
      forward({ id: 'a-tcp', externalPort: 27015, probe: quiet }),
      forward({ id: 'b', externalPort: 25565, probe: quiet }),
    ]),
  );
  expect(findings[0]?.link?.id).toBe('a-tcp');
  expect(findings.map((f) => [f.id, f.title, f.basedOn])).toEqual([
    ['probe:no-answer', '2 forwards answer nothing', ['Outside probe', '25565, 27015']],
  ]);
});
