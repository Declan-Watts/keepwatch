import { mkdtemp, rm } from 'node:fs/promises';
import { isIPv6 } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AuditCheck, AuditSource, AuditTool, Risk } from '@keepwatch/shared';
import { Glob } from 'bun';
import { parse } from 'yaml';
import { z } from 'zod';
import type { ScanHost } from './config';
import type { Run } from './runner';

type Audit = NonNullable<ScanHost['audit']> & { docker?: ScanHost['docker']; signal?: AbortSignal };

function helperTools(audit: Audit): AuditTool[] {
  return audit.docker === false ? ['lynis'] : ['lynis', 'docker-bench'];
}
const maxChecks = 400;
const clip = (text: string, max = 300) => text.replace(/\s+/g, ' ').trim().slice(0, max);
const risks = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const;
const rank = (r: Risk) => risks.indexOf(r);
const sorted = (checks: AuditCheck[]) =>
  checks.sort((a, b) => rank(a.severity) - rank(b.severity) || a.id.localeCompare(b.id)).slice(0, maxChecks);

/** Lynis `report.dat`: warnings need attention, suggestions are hardening ideas. */
export function parseLynis(report: string): Pick<AuditSource, 'score' | 'checks'> {
  const checks = new Map<string, AuditCheck>();
  let score: number | undefined;
  for (const line of report.split('\n')) {
    const index = /^hardening_index=(\d{1,3})$/.exec(line);
    if (index) score = Math.min(100, Number(index[1]));
    const item = /^(warning|suggestion)\[\]=([A-Z0-9-]{3,20})\|([^|]*)\|([^|]*)\|/.exec(line);
    if (!item?.[2] || !item[3]) continue;
    const [, kind, test, text, details] = item;
    const id = `${test}:${clip(text, 80)}`;
    if (checks.has(id)) continue;
    checks.set(id, {
      id,
      title: clip(text, 160),
      severity: kind === 'warning' ? 'MEDIUM' : 'LOW',
      detail: [test, details && details !== '-' ? clip(details, 200) : ''].filter(Boolean).join(' · '),
    });
  }
  if (score === undefined) throw new Error('Incomplete Lynis report');
  return { score, checks: sorted([...checks.values()]) };
}

/** CIS Docker Benchmark warnings. Most are hygiene. A few allow a container to take over the host. */
const benchSeverity: [RegExp, Risk][] = [
  [
    /privileged containers|docker socket is not mounted|sensitive host system directories|host's (process|IPC) namespace/i,
    'HIGH',
  ],
  [
    /host's network namespace|insecure registries|acquiring (new|additional) privileges|AppArmor|SELinux|seccomp/i,
    'MEDIUM',
  ],
];
const benchSchema = z.object({
  tests: z.array(
    z.object({
      results: z.array(
        z.object({ id: z.string(), desc: z.string(), result: z.string(), items: z.array(z.string()).optional() }),
      ),
    }),
  ),
});

export function parseDockerBench(json: string): Pick<AuditSource, 'checks'> {
  const { tests } = benchSchema.parse(JSON.parse(json));
  const checks = tests
    .flatMap((t) => t.results)
    .filter((r) => r.result === 'WARN')
    .map(
      (r): AuditCheck => ({
        id: clip(r.id, 20),
        title: clip(r.desc.replace(/\s*\((Automated|Manual|Scored|Not Scored)\)$/, ''), 160),
        severity: benchSeverity.find(([pattern]) => pattern.test(r.desc))?.[1] ?? 'LOW',
        detail: r.items?.length ? clip(r.items.join(', ')) : undefined,
      }),
    );
  return { checks: sorted(checks) };
}

export interface OpenPort {
  address: string;
  port: number;
  service: string;
  product?: string;
  tls: boolean;
}

/** Reachable services an attacker on the network would try first. */
const exposed: { pattern: RegExp; severity: Risk; why: string }[] = [
  {
    pattern: /mysql|postgres|redis|mongo|memcache|elastic|couchdb|ms-sql|oracle|cassandra|influx|clickhouse/i,
    severity: 'HIGH',
    why: 'Database reachable on the network',
  },
  { pattern: /^(docker|telnet|kubernetes)$/i, severity: 'HIGH', why: 'Remote administration service reachable' },
  {
    pattern: /vnc|ms-wbt-server|rdp|ftp|microsoft-ds|netbios|rpcbind|nfs|x11|snmp/i,
    severity: 'MEDIUM',
    why: 'Legacy or remote desktop service reachable',
  },
];
const dockerApi = { severity: 'HIGH', why: 'Docker API reachable on the network' } as const;
const open = { severity: 'LOW', why: 'Open port' } as const;

export function parseNmap(xml: string): OpenPort[] {
  // A timed-out host exits 0 with no ports. Only a finished, up host may replace earlier results.
  if (!/<finished [^>]*exit="success"/.test(xml) || /timedout="true"/.test(xml) || !/<status state="up"/.test(xml))
    throw new Error('Incomplete nmap report');
  const address = /<address addr="([^"]{1,255})" addrtype="ipv[46]"/.exec(xml)?.[1] ?? '';
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]{0,200})"`).exec(tag)?.[1];
  const ports: OpenPort[] = [];
  for (const [, protocol, port, body] of xml.matchAll(
    /<port protocol="(tcp|udp)" portid="(\d{1,5})">(.*?)<\/port>/gs,
  )) {
    if (protocol !== 'tcp' || !/<state state="open"/.test(body ?? '')) continue;
    const service = /<service [^>]*>/.exec(body ?? '')?.[0] ?? '';
    const product = [attr(service, 'product'), attr(service, 'version')].filter(Boolean).join(' ');
    ports.push({
      address,
      port: Number(port),
      service: attr(service, 'name') ?? 'unknown',
      product: product || undefined,
      tls: attr(service, 'tunnel') === 'ssl' || /https|ssl/.test(attr(service, 'name') ?? ''),
    });
  }
  // A host assumed up can still be unreachable. Only an explicit closed result can clear an empty inventory.
  if (!ports.length && !/<(?:extraports|state)\b[^>]*\bstate="closed"/.test(xml))
    throw new Error('Inconclusive port report');
  return ports;
}

export function portChecks(ports: OpenPort[]): AuditCheck[] {
  return sorted(
    ports.map(({ address, port, service, product }) => {
      const { severity, why } = [2375, 2376].includes(port)
        ? dockerApi
        : (exposed.find(({ pattern }) => pattern.test(service)) ?? open);
      return {
        id: `tcp/${port}@${address}`,
        title: `${why} · ${address}:${port}`,
        severity,
        detail: [service, product].filter(Boolean).join(' · '),
      };
    }),
  );
}

const webServices = /^(http|https|http-proxy|http-alt|ssl|websocket)/;
export const webTargets = (ports: OpenPort[]) =>
  ports
    .filter((p) => webServices.test(p.service) || p.tls)
    .slice(0, 128)
    .map(
      (p) =>
        `${p.tls || p.service.startsWith('https') ? 'https' : 'http'}://${p.address.includes(':') ? `[${p.address}]` : p.address}:${p.port}`,
    );

const nucleiSchema = z.object({
  'template-id': z.string(),
  'matched-at': z.string().optional(),
  host: z.string().optional(),
  info: z.object({ name: z.string(), severity: z.string() }),
});

export function parseNuclei(jsonl: string): AuditCheck[] {
  const checks = new Map<string, AuditCheck>();
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = nucleiSchema.safeParse(json);
    if (!parsed.success) continue;
    const { info, ...hit } = parsed.data;
    const severity = info.severity.toUpperCase();
    if (!(risks as readonly string[]).includes(severity)) continue;
    const at = clip(hit['matched-at'] ?? hit.host ?? '', 200);
    const id = `${clip(hit['template-id'], 100)}@${at}`;
    checks.set(id, { id, title: clip(info.name, 160), severity: severity as Risk, detail: at });
  }
  return sorted([...checks.values()]);
}

/**
 * Known exploited CVEs, exposed files and panels, misconfiguration and takeovers, limited to the reviewed
 * `safeTemplates` list. Tags alone are not enough: templates mislabel themselves (`instrusive`).
 */
export const nucleiArgs = (urls: string[], templates: string) => [
  'nuclei',
  '-u',
  urls.join(','),
  '-t',
  templates,
  '-jsonl',
  '-silent',
  '-nc',
  '-duc',
  '-ni',
  '-dr',
  '-pt',
  'http',
  '-tags',
  'kev,exposure,misconfig,config,unauth,takeover',
  '-severity',
  'medium,high,critical',
  '-etags',
  'intrusive,instrusive,dos,fuzz,bruteforce,brute-force,default-login,osint,oast,rce,sqli,ssrf,file-upload,deserialization',
  '-rl',
  '150',
  '-c',
  '25',
  '-timeout',
  '5',
  '-retries',
  '0',
];

// The scanned origin only. `{{BaseURL}}:80/...` would reach another port.
const anchored = /^\{\{(BaseURL|RootURL)\}\}(\/|\?|$)/;
const unsafeRequest = [
  'payloads',
  'attack',
  'fuzzing',
  'body',
  'race',
  'race_count',
  'pipeline',
  'unsafe',
  'threads',
  'port',
];
const credential = /^(authorization|proxy-authorization|cookie|x-api-key|x-auth-token)$/i;
const credentialLine = /^(authorization|proxy-authorization|cookie|x-api-key|x-auth-token):/im;

/**
 * Read-only on the target: GET or HEAD to the scanned host only, no payload lists, bodies, raw sockets, scripts,
 * workflows or out-of-band callbacks. Anything the structure cannot prove safe is left out.
 */
export function isSafeTemplate(doc: unknown) {
  if (!doc || typeof doc !== 'object') return false;
  const template = doc as Record<string, unknown>;
  if (Object.keys(template).some((key) => !['id', 'info', 'http', 'requests', 'variables'].includes(key))) return false;
  const requests = template.http ?? template.requests;
  if (!Array.isArray(requests) || !requests.length) return false;
  // Out-of-band callbacks, other hosts and DNS lookups from DSL helpers.
  if (/interactsh|https?:\/\/|resolve\(|\bdns\(/i.test(JSON.stringify([requests, template.variables ?? null])))
    return false;
  return requests.every((request: Record<string, unknown>) => {
    if (!request || typeof request !== 'object' || unsafeRequest.some((key) => key in request)) return false;
    // Hardcoded credentials amount to a login attempt.
    if (request.headers && Object.keys(request.headers).some((name) => credential.test(name))) return false;
    if (Array.isArray(request.raw))
      return (
        !request.path &&
        request.raw.every(
          (raw: unknown) =>
            typeof raw === 'string' &&
            /^(GET|HEAD) \S+ HTTP\/1\.[01]\r?\n/.test(raw.trimStart()) &&
            /^Host: \{\{Hostname\}\}\s*$/m.test(raw) &&
            !credentialLine.test(raw) &&
            !raw.trim().split(/\r?\n\r?\n/)[1],
        )
      );
    const method = String(request.method ?? 'GET').toUpperCase();
    return (
      ['GET', 'HEAD'].includes(method) &&
      Array.isArray(request.path) &&
      request.path.length > 0 &&
      request.path.every((path: unknown) => typeof path === 'string' && anchored.test(path))
    );
  });
}

export const nmapArgs = (address: string) => [
  'nmap',
  ...(isIPv6(address) ? ['-6'] : []),
  '-sT',
  '-Pn',
  '-n',
  // No `--open`: with nothing open nmap would omit the host, which must still count as a clean result.
  '-p-',
  '-T4',
  '--max-retries',
  '1',
  '-sV',
  '--version-light',
  '--host-timeout',
  '15m',
  '-oX',
  '-',
  '--',
  address,
];

const helperSchema = z.object({
  sources: z
    .array(
      z.object({
        tool: z.enum(['lynis', 'docker-bench']),
        checkedAt: z.iso.datetime().optional(),
        error: z.string().max(200).optional(),
        score: z.number().int().min(0).max(100).optional(),
        checks: z
          .array(
            z.object({
              id: z.string().max(120),
              title: z.string().max(200),
              severity: z.enum(risks),
              detail: z.string().max(400).optional(),
            }),
          )
          .max(maxChecks),
      }),
    )
    .max(2),
});

function failed(tool: AuditTool, previous: AuditSource[] | undefined, error: string): AuditSource {
  const last = previous?.find((s) => s.tool === tool);
  return { ...last, tool, error, checks: (last?.checks ?? []).map(({ changed: _, ...c }) => c) };
}

/** Each tool can fail independently. Keep the last known checks until a successful run replaces them. */
export async function runAudits(
  audit: Audit,
  host: Run,
  local: Run,
  now: string,
  previous?: AuditSource[],
  /** Path to a file listing the reviewed Nuclei templates. */
  templates: () => Promise<string> = () => safeTemplateList(undefined, audit.signal),
) {
  const sources: AuditSource[] = [];
  const unavailable = (tool: AuditTool, error: string) =>
    failed(tool, previous, audit.signal?.aborted ? 'Security audit time limit reached' : error);
  if (audit.helper) {
    try {
      audit.signal?.throwIfAborted();
      const result = await host(['nc', '-d', '-U', '/run/keepwatch-audit.sock']);
      if (result.code !== 0) throw new Error('Helper failed');
      const report = helperSchema.parse(JSON.parse(result.stdout));
      for (const tool of helperTools(audit)) {
        const source = report.sources.find((s) => s.tool === tool);
        sources.push(
          !source || source.error
            ? unavailable(tool, source?.error ?? 'Not reported by the audit helper')
            : { ...source, checkedAt: now },
        );
      }
    } catch {
      for (const tool of helperTools(audit))
        sources.push(unavailable(tool, 'Audit helper unavailable. Check the keepwatch-audit socket.'));
    }
  }
  if (!audit.addresses.length) return sources;

  const ports: OpenPort[] = [];
  let scanned = true;
  for (const address of audit.addresses) {
    try {
      audit.signal?.throwIfAborted();
      const result = await local(nmapArgs(address));
      if (result.code !== 0) throw new Error('nmap failed');
      ports.push(...parseNmap(result.stdout));
    } catch {
      scanned = false;
    }
  }
  sources.push(
    scanned
      ? { tool: 'nmap', checkedAt: now, checks: portChecks(ports) }
      : unavailable('nmap', 'Port scan failed or was inconclusive. Check host reachability and scan coverage.'),
  );
  if (!audit.web) return sources;
  const urls = webTargets(ports);
  if (!scanned) sources.push(unavailable('nuclei', 'Skipped because the port scan failed'));
  else if (!urls.length) sources.push({ tool: 'nuclei', checkedAt: now, checks: [] });
  else
    try {
      // Template refresh is best effort. A stale set still finds known issues. New templates are filtered again.
      await local(['nuclei', '-ut', '-silent', '-nc']).catch(() => undefined);
      audit.signal?.throwIfAborted();
      const list = await templates();
      const result = await local(nucleiArgs(urls, list)).finally(() =>
        rm(dirname(list), { recursive: true, force: true }).catch(() => undefined),
      );
      if (result.code !== 0) throw new Error('nuclei failed');
      sources.push({ tool: 'nuclei', checkedAt: now, checks: parseNuclei(result.stdout) });
    } catch {
      sources.push(unavailable('nuclei', 'Web check failed. Check that Nuclei and its templates are installed.'));
    }
  return sources;
}

/** Filters the local template checkout into a list file Nuclei loads with `-t`. */
export async function safeTemplateList(root = join(homedir(), 'nuclei-templates'), signal?: AbortSignal) {
  const safe: string[] = [];
  for await (const file of new Glob('http/**/*.yaml').scan({ cwd: root, absolute: true })) {
    signal?.throwIfAborted();
    try {
      if (isSafeTemplate(parse(await Bun.file(file).text()))) safe.push(file);
    } catch {}
  }
  if (!safe.length) throw new Error('No reviewed Nuclei templates');
  const list = join(await mkdtemp(join(tmpdir(), 'keepwatch-nuclei-')), 'templates.txt');
  await Bun.write(list, `${safe.join('\n')}\n`);
  return list;
}
