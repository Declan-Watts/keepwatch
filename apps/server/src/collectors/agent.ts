/**
 * keepwatch-agent reports (phase 2b). Agents push `POST /api/agent/report` with a per-host bearer token
 * (agent-tokens.ts). The server validates the report, keeps the latest one per host in memory, and the `agent`
 * collector maps them to a Collection: services (containers + listening sockets), host firewall rules, journal lines,
 * SMART disks and edges from known peers. Reports hold summaries only: no env, command lines or secret values.
 */
import type {
  Disk,
  FirewallRule,
  HostDetail,
  LogLine,
  PortBinding,
  ServiceSummary,
  Status,
  TopologyEdge,
} from '@keepwatch/shared';
import { z } from 'zod';
import { agentHost } from '../agent-tokens';
import { tokenName } from '../auth';
import type { Collection, Collector } from './types';

export const maxReportBytes = 256 * 1024;

const text = (max: number) => z.string().max(max);
const port = z.number().int().min(1).max(65535);
const protocol = z.enum(['tcp', 'udp']);
const address = text(64);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const agentReport = z.object({
  hostId: tokenName,
  hostname: text(128).optional(),
  at: z.iso.datetime({ offset: true }),
  agent: text(40),
  intervalSeconds: z.number().int().min(10).max(86_400),
  containers: z
    .array(
      z.object({
        id: text(64),
        name: text(128),
        image: text(256).optional(),
        state: text(20),
        ports: z.array(z.object({ port, protocol, ip: address.optional() })).max(100),
      }),
    )
    .max(300)
    .optional(),
  listening: z
    .array(
      z.object({
        protocol,
        port,
        process: text(32).optional(),
        loopback: z.boolean(),
        /** Distinct remote addresses with an established connection to this port. */
        peers: z.array(address).max(32).optional(),
      }),
    )
    .max(500)
    .optional(),
  firewall: z
    .object({
      backend: z.enum(['nft', 'iptables']),
      rules: z
        .array(
          z.object({
            chain: text(64),
            direction: z.enum(['in', 'out']),
            action: z.enum(['allow', 'deny']),
            from: address,
            to: address,
            port: text(64),
            note: text(80).optional(),
          }),
        )
        .max(300),
    })
    .optional(),
  journal: z
    .array(
      z.object({
        id: text(64),
        time: z.iso.datetime({ offset: true }),
        priority: z.number().int().min(0).max(7),
        unit: text(128).optional(),
        message: text(500),
      }),
    )
    .max(200)
    .optional(),
  disks: z
    .array(
      z.object({
        device: text(64),
        model: text(128).optional(),
        sizeBytes: count.optional(),
        passed: z.boolean().optional(),
        reallocated: count.optional(),
        pending: count.optional(),
        mediaErrors: count.optional(),
        tempC: z.number().min(-40).max(150).optional(),
        powerOnHours: count.optional(),
      }),
    )
    .max(64)
    .optional(),
  /** Sources the agent could not read this round, with a short reason ("not installed", "permission denied"). */
  skipped: z
    .array(z.object({ source: z.enum(['docker', 'sockets', 'firewall', 'journal', 'smart']), reason: text(120) }))
    .max(10)
    .optional(),
});

export type AgentReport = z.infer<typeof agentReport>;

interface Entry {
  report: AgentReport;
  receivedAt: number;
  /** Journal lines not yet handed to the log store. */
  logs: AgentReport['journal'];
}

/** Latest report per host, with a per-host rate limit. In memory: a restart waits for the next push. */
export class AgentInbox {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly minGapMs = 10_000) {}

  accept(report: AgentReport, now = Date.now()): 'ok' | 'rate-limited' {
    const previous = this.entries.get(report.hostId);
    if (previous && now - previous.receivedAt < this.minGapMs) return 'rate-limited';
    this.entries.set(report.hostId, { report, receivedAt: now, logs: report.journal });
    return 'ok';
  }

  latest() {
    return [...this.entries.values()].map(({ report, receivedAt }) => ({ report, receivedAt }));
  }

  /** Journal lines received since the last call (the log store dedupes by id, so a resend is harmless). */
  takeLogs() {
    return [...this.entries.values()].flatMap((entry) => {
      const lines = (entry.logs ?? []).map((line) => ({ hostId: entry.report.hostId, line }));
      entry.logs = undefined;
      return lines;
    });
  }
}

const reply = (status: number, body?: object, headers?: Record<string, string>) =>
  body ? Response.json(body, { status, headers }) : new Response(null, { status, headers });

async function readCapped(request: Request, max: number): Promise<string | undefined> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > max) return;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** `POST /api/agent/report`. Bearer token → host id; the report must be for that host. */
export async function handleAgentReport(
  request: Request,
  options: { inbox: AgentInbox; tokensFile?: string; now?: number },
): Promise<Response> {
  const hostId = agentHost(options.tokensFile, request.headers.get('authorization') ?? undefined);
  if (!hostId) return reply(401, { error: 'Authentication required' }, { 'WWW-Authenticate': 'Bearer' });
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return reply(415, { error: 'Send application/json' });
  const body = await readCapped(request, maxReportBytes);
  if (body === undefined) return reply(413, { error: 'Report is larger than 256 KB' });
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return reply(400, { error: 'Invalid report' });
  }
  const report = agentReport.safeParse(value);
  if (!report.success) return reply(400, { error: 'Invalid report' });
  if (report.data.hostId !== hostId) return reply(403, { error: 'Token is for another host' });
  if (options.inbox.accept(report.data, options.now) === 'rate-limited')
    return reply(429, { error: 'Too many reports' }, { 'Retry-After': '10' });
  return reply(204);
}

/* ---------------------------------------------------------------- mapping */

const loopbackIp = (ip: string) => /^127\./.test(ip) || ip === '::1' || ip === 'localhost';

const containerState: Record<string, ServiceSummary['state']> = {
  running: 'running',
  exited: 'exited',
  dead: 'exited',
  created: 'exited',
  restarting: 'restarting',
  paused: 'paused',
};

function bindings(ports: { port: number; protocol: 'tcp' | 'udp'; ip?: string }[]): PortBinding[] {
  const seen = new Map<string, PortBinding>();
  for (const p of ports) {
    if (p.ip && loopbackIp(p.ip)) continue;
    seen.set(`${p.port}/${p.protocol}`, { port: p.port, protocol: p.protocol });
  }
  return [...seen.values()];
}

function services(report: AgentReport): ServiceSummary[] {
  const { hostId } = report;
  const containers = (report.containers ?? []).map(
    (c): ServiceSummary => ({
      id: `agent:${hostId}:${c.name}`,
      hostId,
      name: c.name,
      image: c.image,
      state: containerState[c.state.toLowerCase()] ?? 'unknown',
      ports: bindings(c.ports),
      source: 'agent',
    }),
  );
  // Ports docker already publishes belong to the container, not to docker-proxy.
  const published = new Set(containers.flatMap((c) => c.ports.map((p) => `${p.port}/${p.protocol}`)));
  const byProcess = new Map<string, PortBinding[]>();
  for (const socket of report.listening ?? []) {
    const key = `${socket.port}/${socket.protocol}`;
    if (socket.loopback || published.has(key) || socket.process === 'docker-proxy') continue;
    const name = socket.process || 'unknown';
    const list = byProcess.get(name) ?? [];
    if (!list.some((p) => p.port === socket.port && p.protocol === socket.protocol))
      list.push({ port: socket.port, protocol: socket.protocol });
    byProcess.set(name, list);
  }
  const daemons = [...byProcess].map(
    ([name, ports]): ServiceSummary => ({
      id: `agent:${hostId}:proc:${name}`,
      hostId,
      name,
      state: 'running',
      ports: ports.sort((a, b) => a.port - b.port),
      source: 'agent',
    }),
  );
  return [...containers, ...daemons];
}

function firewall(report: AgentReport): FirewallRule[] {
  const fw = report.firewall;
  if (!fw) return [];
  return fw.rules.map((rule, i) => ({
    id: `agent:${report.hostId}:${fw.backend}:${i}`,
    where: 'host',
    hostId: report.hostId,
    direction: rule.direction,
    action: rule.action,
    from: rule.from,
    to: rule.to,
    port: rule.port,
    note: [rule.chain, rule.note].filter(Boolean).join(' · ') || undefined,
  }));
}

function disk(d: NonNullable<AgentReport['disks']>[number]): Disk {
  const bad =
    d.reallocated !== undefined || d.pending !== undefined ? (d.reallocated ?? 0) + (d.pending ?? 0) : undefined;
  const status: Status =
    d.passed === false
      ? 'crit'
      : (bad ?? 0) > 0 || (d.mediaErrors ?? 0) > 0 || (d.tempC ?? 0) >= 60
        ? 'warn'
        : d.passed
          ? 'ok'
          : 'unknown';
  return {
    id: d.device.replace(/^\/dev\//, ''),
    model: d.model,
    sizeBytes: d.sizeBytes,
    status,
    tempC: d.tempC,
    powerOnHours: d.powerOnHours,
    badSectors: bad ?? d.mediaErrors,
  };
}

const level = (priority: number): LogLine['level'] => (priority <= 3 ? 'error' : priority === 4 ? 'warn' : 'info');

/**
 * Maps agent reports to a Collection. `knownHosts` resolves peer addresses to host ids: edges are only drawn to
 * peers Keepwatch already knows. A report older than three intervals marks its host `unknown`.
 */
export function mapAgentReports(
  entries: { report: AgentReport; receivedAt: number }[],
  knownHosts: Pick<HostDetail, 'id' | 'ip'>[],
  now: number,
  logs: { hostId: string; line: NonNullable<AgentReport['journal']>[number] }[] = [],
): Collection {
  const byIp = new Map(knownHosts.flatMap((h) => (h.ip ? [[h.ip, h.id] as const] : [])));
  const hosts: HostDetail[] = [];
  const edges: TopologyEdge[] = [];
  const stale: string[] = [];
  for (const { report, receivedAt } of entries) {
    const fresh = now - receivedAt <= report.intervalSeconds * 3000;
    if (!fresh) stale.push(report.hostId);
    hosts.push({
      id: report.hostId,
      name: report.hostname ?? report.hostId,
      kind: 'device',
      status: fresh ? 'ok' : 'unknown',
      disks: report.disks?.map(disk),
    });
    for (const socket of report.listening ?? []) {
      if (socket.loopback) continue;
      for (const peer of new Set(socket.peers ?? [])) {
        const from = byIp.get(peer);
        if (!from || from === report.hostId) continue;
        edges.push({
          id: `agent:${from}>${report.hostId}:${socket.protocol}/${socket.port}`,
          from,
          to: report.hostId,
          ports: String(socket.port),
          allowed: true,
          via: 'LAN',
        });
      }
    }
  }
  const reports = entries.map(({ report }) => report);
  return {
    hosts,
    services: reports.flatMap(services),
    network: { firewall: reports.flatMap(firewall), edges },
    logs: logs.map(({ hostId, line }) => ({
      id: `agent:${hostId}:${line.id}`,
      time: new Date(line.time).toISOString(),
      hostId,
      source: line.unit ?? 'journal',
      level: level(line.priority),
      message: line.message,
    })),
    warning: stale.length ? `No recent report from ${stale.join(', ')}` : undefined,
    items: `${entries.length} agent${entries.length === 1 ? '' : 's'}`,
  };
}

export function agentCollector(inbox: AgentInbox, intervalSeconds = 30): Collector {
  return {
    id: 'agent',
    name: 'Keepwatch agents',
    kind: 'agent',
    intervalSeconds,
    run: async (ctx) => mapAgentReports(inbox.latest(), ctx.hosts(), ctx.now.getTime(), inbox.takeLogs()),
  };
}
