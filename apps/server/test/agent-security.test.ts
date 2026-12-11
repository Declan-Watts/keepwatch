/**
 * keepwatch-agent intake treats every reporting host as possibly compromised: it may only describe itself, can't
 * crowd out or overwrite other hosts' data, can't exhaust the server, and its token works nowhere else.
 * One test per fix (items from the p4 agent security brief). Invented hosts and documentation addresses only.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogLine } from '@keepwatch/shared';
import { loadConfig as loadAgentConfig } from '../../agent/src/config';
import { addAgentToken, agentHost, listAgentTokens, revokeAgentToken } from '../src/agent-tokens';
import {
  bearerName,
  credentialHash,
  listTokens,
  newCredential,
  tokenName,
  updateTokens,
  writePrivate,
} from '../src/auth';
import {
  AgentInbox,
  type AgentReport,
  agentCollector,
  handleAgentReport,
  mapAgentReports,
  maxHosts,
  maxInFlight,
} from '../src/collectors/agent';
import { parseConfig } from '../src/config';
import { LogStore } from '../src/store/logs';

const dir = mkdtempSync(join(tmpdir(), 'kw-agent-sec-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const now = Date.parse('2026-10-15T11:00:00Z');
const base = (hostId: string, extra: Partial<AgentReport> = {}): AgentReport => ({
  hostId,
  at: '2026-10-15T11:00:00Z',
  agent: '0.1.0',
  intervalSeconds: 60,
  ...extra,
});
const ctx = (hosts: { id: string; ip?: string }[] = []) => ({
  now: new Date(now),
  signal: new AbortController().signal,
  hosts: () => hosts.map((h) => ({ ...h, name: h.id, kind: 'device' as const, status: 'ok' as const })),
  apps: () => [],
});
const known = [
  { id: 'web-01', ip: '192.0.2.20' },
  { id: 'desk', ip: '192.0.2.10' },
  { id: 'nas', ip: '192.0.2.30' },
];

test('1. a host only describes itself: rules pinned to it, rules naming another host dropped, edges end at it', () => {
  const report = base('web-01', {
    firewall: {
      backend: 'nft',
      rules: [
        { chain: 'in', direction: 'in', action: 'allow', from: '192.0.2.0/24', to: 'any', port: '22/tcp' },
        // Inbound rule "for" another host's address: not this host's to describe.
        { chain: 'in', direction: 'in', action: 'deny', from: 'any', to: '192.0.2.10', port: 'any' },
        { chain: 'in', direction: 'in', action: 'deny', from: 'any', to: '!nas', port: 'any' },
        { chain: 'out', direction: 'out', action: 'allow', from: 'any', to: '192.0.2.30', port: '445/tcp' },
        { chain: 'out', direction: 'out', action: 'deny', from: '192.0.2.10', to: 'any', port: 'any' },
      ],
    },
    listening: [{ protocol: 'tcp', port: 22, loopback: false, peers: ['192.0.2.10', '192.0.2.30', '192.0.2.20'] }],
    containers: [{ id: 'c1', name: 'web', state: 'running', ports: [] }],
  });
  const part = mapAgentReports([{ report, receivedAt: now }], known, now);
  expect(part.network?.firewall?.map((r) => [r.direction, r.hostId, r.from, r.to, r.port])).toEqual([
    ['in', 'web-01', '192.0.2.0/24', 'web-01', '22/tcp'],
    ['out', 'web-01', 'web-01', '192.0.2.30', '445/tcp'],
  ]);
  const edges = part.network?.edges ?? [];
  expect(edges.map((e) => [e.from, e.to, e.via])).toEqual([
    ['desk', 'web-01', 'agent'],
    ['nas', 'web-01', 'agent'],
  ]);
  expect(part.services?.every((s) => s.hostId === 'web-01')).toBe(true);
});

const tokens = join(dir, 'agent-tokens.json');
const post = (token: string, body: string | ReadableStream<Uint8Array>) =>
  new Request('http://keepwatch.example.test/api/agent/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body,
  });
/** A body that sends one byte and then stalls, counting how often the server pulled from it. */
const stalled = () => {
  const reads = { n: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        reads.n++;
        if (reads.n === 1) controller.enqueue(new TextEncoder().encode('{'));
        return new Promise(() => {});
      },
    },
    { highWaterMark: 0 },
  );
  return { body, reads };
};

test('3. intake: rate check before the body, one in flight per host, 8 overall, 10 s read deadline', async () => {
  const hosts = Array.from({ length: maxInFlight + 1 }, (_, i) => `slot-${i}`);
  const tokenFor = new Map(hosts.map((h) => [h, addAgentToken(tokens, h)]));
  const inbox = new AgentInbox(0);
  const call = (host: string, body: string | ReadableStream<Uint8Array>, at = now) =>
    handleAgentReport(post(tokenFor.get(host) ?? '', body), { inbox, tokensFile: tokens, now: at, readDeadlineMs: 80 });

  // Fill every global slot with a stalled upload.
  const pending = hosts.slice(0, maxInFlight).map((h) => call(h, stalled().body));
  await Bun.sleep(10);
  const same = await call('slot-0', '{}');
  expect(same.status).toBe(429);
  const extra = stalled();
  const full = await call(`slot-${maxInFlight}`, extra.body);
  expect(full.status).toBe(503);
  expect(extra.reads.n).toBe(0);

  // The deadline frees every slot.
  expect((await Promise.all(pending)).map((r) => r.status)).toEqual(Array(maxInFlight).fill(408));
  expect((await call(`slot-${maxInFlight}`, '{')).status).toBe(400);

  // Rate check comes before reading the body.
  const limited = new AgentInbox(30_000);
  const quick = (body: string | ReadableStream<Uint8Array>, at: number) =>
    handleAgentReport(post(tokenFor.get('slot-0') ?? '', body), { inbox: limited, tokensFile: tokens, now: at });
  expect((await quick('{', now)).status).toBe(400);
  const unread = stalled();
  const refused = await quick(unread.body, now + 1000);
  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('29');
  expect(unread.reads.n).toBe(0);
});

test("4. one host can't crowd out others' logs: time window, server-set source, per-host agent cap", () => {
  const line = (id: string, minutes: number, unit?: string) => ({
    id,
    time: new Date(now + minutes * 60_000).toISOString(),
    priority: 3,
    unit,
    message: id,
  });
  const lines = [line('ok', -1, 'keepwatch'), line('plain', -2), line('future', 10), line('old', -25 * 60)];
  const part = mapAgentReports(
    [],
    [],
    now,
    lines.map((l) => ({ hostId: 'web-01', line: l })),
  );
  expect(part.logs?.map((l) => [l.message, l.source])).toEqual([
    ['ok', 'agent/keepwatch'],
    ['plain', 'agent/journal'],
  ]);

  const store = new LogStore(dir, true, 50_000, 14, 3);
  try {
    const log = (hostId: string, i: number, source: string): LogLine => ({
      id: `${hostId}:${source}:${i}`,
      time: new Date(now - i * 1000).toISOString(),
      hostId,
      source,
      level: 'error',
      message: `${source} ${i}`,
    });
    store.add(
      [
        ...Array.from({ length: 6 }, (_, i) => log('noisy', i, 'agent/spam')),
        log('noisy', 9, 'pve'),
        log('quiet', 20, 'agent/sshd'),
      ],
      now,
    );
    const view = store.query({ limit: 500 }, now);
    expect(view.lines.map((l) => l.message)).toEqual([
      'agent/spam 0',
      'agent/spam 1',
      'agent/spam 2',
      'pve 9',
      'agent/sshd 20',
    ]);
  } finally {
    store.close();
  }
});

test("5. agent and MCP tokens can't be confused; one file can't serve both; legacy MCP entries stay MCP", () => {
  const file = join(dir, 'mixed.json');
  const mcp = newCredential();
  const legacy = newCredential();
  writePrivate(file, JSON.stringify([{ name: 'legacy-client', hash: credentialHash(legacy) }]));
  updateTokens(file, (t) => [...t, { name: 'assistant', hash: credentialHash(mcp), purpose: 'mcp' }]);
  const agent = addAgentToken(file, 'web-01');

  expect(bearerName(file, `Bearer ${legacy}`)).toBe('legacy-client');
  expect(bearerName(file, `Bearer ${mcp}`)).toBe('assistant');
  expect(bearerName(file, `Bearer ${agent}`)).toBeUndefined();
  expect(agentHost(file, `Bearer ${agent}`)).toBe('web-01');
  expect(agentHost(file, `Bearer ${mcp}`)).toBeUndefined();
  expect(agentHost(file, `Bearer ${legacy}`)).toBeUndefined();
  expect(listTokens(file)).toEqual(['legacy-client', 'assistant']);
  expect(listAgentTokens(file)).toEqual(['web-01']);

  // Revocation still lands on the next request (the parsed file is cached by inode, size and times).
  revokeAgentToken(file, 'web-01');
  expect(agentHost(file, `Bearer ${agent}`)).toBeUndefined();

  const same = join(dir, 'tokens.json');
  expect(() =>
    parseConfig(
      `mcp: { tokens_file: ${same} }\ncollectors: { keepwatch_agent: { enabled: true, tokens_file: ${same} } }`,
    ),
  ).toThrow('collectors.keepwatch_agent.tokens_file');
});

test('7. revoked or long-silent hosts disappear; at most 256 hosts are kept', async () => {
  const file = join(dir, 'prune.json');
  addAgentToken(file, 'kept');
  addAgentToken(file, 'revoked');
  addAgentToken(file, 'silent');
  const inbox = new AgentInbox(0);
  inbox.accept('kept', base('kept'), now);
  inbox.accept('revoked', base('revoked'), now);
  inbox.accept('silent', base('silent', { intervalSeconds: 60 }), now - 11 * 60_000);
  revokeAgentToken(file, 'revoked');
  const part = await agentCollector(inbox, { tokensFile: file }).run(ctx());
  expect(part.hosts?.map((h) => h.id)).toEqual(['kept']);

  const full = new AgentInbox(0);
  for (let i = 0; i < maxHosts; i++) full.accept(`h-${i}`, base(`h-${i}`), now);
  expect(full.admit('one-more', now)).toMatchObject({ status: 429 });
  expect('release' in full.admit('h-0', now)).toBe(true);
});

test('8. agent host ids are the ids Keepwatch shows, colons included; MCP names keep their pattern', async () => {
  const file = join(dir, 'guest.json');
  const token = addAgentToken(file, 'pve:qemu:122');
  expect(agentHost(file, `Bearer ${token}`)).toBe('pve:qemu:122');
  expect(tokenName.safeParse('pve:qemu:122').success).toBe(false);
  expect(() => addAgentToken(file, ':bad')).toThrow();

  const inbox = new AgentInbox(0);
  const body = JSON.stringify(base('pve:qemu:122', { disks: [{ device: '/dev/sda', passed: true }] }));
  expect((await handleAgentReport(post(token, body), { inbox, tokensFile: file, now })).status).toBe(204);
  const part = mapAgentReports(inbox.latest(), [], now);
  expect(part.hosts?.[0]).toMatchObject({ id: 'pve:qemu:122', disks: [{ id: 'sda' }] });

  const config = loadAgentConfig(
    {
      KEEPWATCH_URL: 'https://keepwatch.example.test',
      KEEPWATCH_HOST_ID: 'pve:qemu:122',
      KEEPWATCH_AGENT_TOKEN: token,
    },
    () => undefined,
  );
  expect(config.hostId).toBe('pve:qemu:122');
});

test('9. peers resolve against every known host, not only Proxmox', async () => {
  const inbox = new AgentInbox(0);
  inbox.accept(
    'web-01',
    base('web-01', { listening: [{ protocol: 'tcp', port: 443, loopback: false, peers: ['192.0.2.30'] }] }),
    now,
  );
  // ctx.hosts() is the Proxmox list; the NAS comes from another collector.
  const collector = agentCollector(inbox, { knownHosts: () => known });
  const part = await collector.run(ctx([{ id: 'web-01', ip: '192.0.2.20' }]));
  expect(part.network?.edges?.map((e) => [e.from, e.to])).toEqual([['nas', 'web-01']]);
});
