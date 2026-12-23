/**
 * Outside probe collector. Asks the Keepwatch probe Worker (apps/probe-worker) to check, from outside, which forwarded
 * ports answer on the lab's public IP. The Worker only ever probes the IP the request comes from, so the body carries
 * ports and hostnames, never a target.
 */
import type { Finding, NetworkView, PortForward, ProbeResult } from '@keepwatch/shared';
import { z } from 'zod';
import { type Config, readSecret } from '../config';
import type { Fetch } from './http';
import { type Collector, CollectorError, type NetworkPart } from './types';

export type ProbeConfig = Extract<Config['collectors']['probe'], { enabled: true }>;

/** Worker caps (see apps/probe-worker/src/probe.ts). */
export const PROBE_LIMITS = { ports: 20, hosts: 30 } as const;
const TIMEOUT_MS = 90_000;
const TLS_PORTS = new Set([443, 8443]);
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export interface ProbeRequestPort {
  port: number;
  tls?: boolean;
  hosts?: string[];
}

const response = z.object({
  ip: z.string(),
  at: z.string(),
  ports: z.array(
    z.object({
      port: z.number().int(),
      open: z.boolean(),
      tls: z.boolean().optional(),
      note: z.string().optional(),
      hosts: z.array(z.object({ host: z.string(), status: z.number().int(), login: z.boolean() })).optional(),
    }),
  ),
});
export type ProbeResponse = z.infer<typeof response>;

/** TCP forwards to probe, with hostnames for TLS ports, within the Worker's caps. */
export function probePorts(forwards: PortForward[]): { ports: ProbeRequestPort[]; skipped: number } {
  const byPort = new Map<number, ProbeRequestPort>();
  for (const f of forwards) {
    if (f.protocol !== 'tcp') continue;
    const entry = byPort.get(f.externalPort) ?? { port: f.externalPort };
    const hosts = (f.vhosts ?? []).map((v) => v.host.toLowerCase()).filter((h) => HOSTNAME.test(h));
    if (hosts.length || TLS_PORTS.has(f.externalPort) || f.targetPort === 443) entry.tls = true;
    if (hosts.length) entry.hosts = [...new Set([...(entry.hosts ?? []), ...hosts])];
    byPort.set(f.externalPort, entry);
  }
  const all = [...byPort.values()].sort((a, b) => a.port - b.port);
  const ports = all.slice(0, PROBE_LIMITS.ports);
  let budget = PROBE_LIMITS.hosts;
  for (const p of ports) {
    if (!p.hosts) continue;
    p.hosts = p.hosts.slice(0, Math.max(0, budget));
    budget -= p.hosts.length;
    if (!p.hosts.length) delete p.hosts;
  }
  return { ports, skipped: all.length - ports.length };
}

/** Worker result → per-port ProbeResult with short evidence lines. */
export function probeResults(result: ProbeResponse): Record<number, ProbeResult> {
  const probes: Record<number, ProbeResult> = {};
  for (const p of result.ports) {
    const detail: string[] = [];
    if (!p.open) detail.push('No answer from outside');
    else {
      detail.push('TCP open');
      if (p.tls === true) detail.push('TLS ok');
      if (p.tls === false) detail.push('TLS failed');
      if (p.note) detail.push(p.note);
      const hosts = p.hosts ?? [];
      const answering = hosts.filter((h) => h.status > 0);
      const open = answering.filter((h) => !h.login && h.status >= 200 && h.status < 300);
      if (hosts.length) detail.push(`${answering.length} of ${hosts.length} hostnames answer`);
      if (open.length) detail.push(`${open.length} without a login`);
      for (const h of open.slice(0, 3)) detail.push(`${h.host}: ${h.status}, no login`);
    }
    // Every probed port is a forward, so "closed from outside" means nothing answers behind it.
    probes[p.port] = { state: p.open ? 'open' : 'no-answer', at: result.at, detail };
  }
  return probes;
}

export function probeCollector(config: ProbeConfig, fetcher: Fetch = fetch): Collector {
  const endpoint = `${config.url.replace(/\/$/, '')}/probe`;
  return {
    id: 'probe',
    name: 'Outside probe',
    kind: 'probe',
    intervalSeconds: config.interval,
    async run(ctx) {
      const view = ctx.network?.();
      if (!view) throw new CollectorError('Network view is not available yet');
      const { ports, skipped } = probePorts(view.forwards);
      if (!ports.length) return { network: { probes: {} }, items: 'No TCP forwards to probe' };
      let secret: string;
      try {
        secret = await readSecret(config.secret_file);
      } catch {
        throw new CollectorError('Cannot read the probe secret');
      }
      const result = await callWorker(fetcher, endpoint, secret, ports, ctx.signal);
      const network: NetworkPart = { probes: probeResults(result) };
      const warnings: string[] = [];
      if (skipped) warnings.push(`${skipped} forwarded ports over the probe cap were skipped`);
      const wan = view.traffic.wan.ip;
      if (wan && wan !== result.ip) warnings.push('Probe saw a different public IP than the router reports');
      const open = result.ports.filter((p) => p.open).length;
      return {
        network,
        items: `${ports.length} ports probed · ${open} open`,
        ...(warnings.length ? { warning: warnings.join('; ') } : {}),
      };
    },
  };
}

async function callWorker(
  fetcher: Fetch,
  url: string,
  secret: string,
  ports: ProbeRequestPort[],
  signal: AbortSignal,
): Promise<ProbeResponse> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ports }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      redirect: 'error',
    });
  } catch {
    throw new CollectorError('Probe worker request failed');
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new CollectorError(
      res.status === 401 ? 'Probe worker rejected the secret' : `Probe worker returned HTTP ${res.status}`,
    );
  }
  try {
    const parsed = response.safeParse(await res.json());
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new CollectorError('Probe worker returned unexpected data');
}

/** Findings from outside evidence: sites served without a login, and forwards nothing answers behind. */
export function probeFindings(view: NetworkView): Finding[] {
  const findings: Finding[] = [];
  const quiet = new Map<number, (typeof view.forwards)[number]>();
  const seen = new Set<number>();
  for (const f of view.forwards) {
    const probe = f.probe;
    // Only TCP has outside evidence. A stale UDP result must never claim a shared port.
    if (f.protocol !== 'tcp' || !probe || seen.has(f.externalPort)) continue;
    seen.add(f.externalPort);
    const noLogin = probe.detail.find((line) => /^\d+ without a login$/.test(line));
    if (probe.state === 'open' && noLogin)
      findings.push({
        source: 'probe',
        since: probe.at,
        link: { page: 'network', id: f.id },
        ...(f.targetHostId ? { hostId: f.targetHostId } : {}),
        id: `probe:${f.id}:no-login`,
        severity: 'warn',
        title: `Port ${f.externalPort} open without login`,
        basedOn: ['Outside probe', ...probe.detail.filter((line) => line === noLogin || line.endsWith(', no login'))],
      });
    if (probe.state === 'no-answer') quiet.set(f.externalPort, f);
  }
  // Forwards with nothing behind them: one finding listing the ports.
  const [first] = quiet.values();
  if (first?.probe) {
    const ports = [...quiet.keys()].sort((a, b) => a - b);
    findings.push({
      source: 'probe',
      since: first.probe.at,
      link: { page: 'network', id: first.id },
      id: 'probe:no-answer',
      severity: 'info',
      title: ports.length === 1 ? `Forward ${ports[0]} answers nothing` : `${ports.length} forwards answer nothing`,
      basedOn: ['Outside probe', ports.join(', ')],
    });
  }
  return findings;
}
