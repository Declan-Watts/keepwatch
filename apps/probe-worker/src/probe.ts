/**
 * Keepwatch outside probe. Checks, from outside the lab, which forwarded ports answer on the caller's own public IP.
 * The target is always the caller (CF-Connecting-IP); the request body only picks ports and hostnames, never a target.
 * Nothing from responses is logged or returned beyond the status code and whether a login is asked for.
 */
import type { Socket, connect as socketConnect } from 'cloudflare:sockets';

export interface Env {
  PROBE_SECRET?: string;
}

export type Connect = typeof socketConnect;

export interface HostResult {
  host: string;
  /** HTTP status code; 0 when the TLS handshake or the HTTP exchange failed. */
  status: number;
  login: boolean;
}

export interface PortResult {
  port: number;
  open: boolean;
  /** TLS ports only: at least one hostname completed a verified TLS handshake. */
  tls?: boolean;
  hosts?: HostResult[];
  /** Why the result is limited (e.g. "TLS not checked: no hostnames"). */
  note?: string;
}

export interface ProbeResponse {
  ip: string;
  at: string;
  ports: PortResult[];
}

export const LIMITS = { ports: 20, hosts: 30, bodyBytes: 16_384, headerBytes: 16_384, timeoutMs: 5_000 } as const;

interface PortRequest {
  port: number;
  tls: boolean;
  hosts: string[];
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6 = /^[0-9a-f:.]{2,45}$/i;
const LOGIN_PATH =
  /(?:^|[/.?=&_-])(?:log-?in|sign-?in|sso|oauth2?|auth|authorize|authelia|authentik|cas)(?:[/.?=&_-]|$)/i;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export async function handle(
  request: Request,
  env: Env,
  connect: Connect,
  options: { timeoutMs?: number; now?: () => Date } = {},
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== '/probe') return json({ error: 'not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!env.PROBE_SECRET) return json({ error: 'probe secret not set' }, 503);
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!(await sameSecret(token, env.PROBE_SECRET))) return json({ error: 'unauthorized' }, 401);

  const ip = callerIp(request.headers.get('cf-connecting-ip'));
  if (!ip) return json({ error: 'caller IP unknown' }, 400);

  const text = await request.text();
  if (new TextEncoder().encode(text).length > LIMITS.bodyBytes) return json({ error: 'body too large' }, 413);
  const ports = parsePorts(text);
  if (typeof ports === 'string') return json({ error: ports }, 400);

  const timeoutMs = options.timeoutMs ?? LIMITS.timeoutMs;
  const at = (options.now?.() ?? new Date()).toISOString();
  const results = await Promise.all(ports.map((p) => probePort(connect, ip, p, timeoutMs)));
  return json({ ip, at, ports: results } satisfies ProbeResponse);
}

/** Constant-time comparison: hash both sides to equal-length digests, then compare every byte. */
export async function sameSecret(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all(
    [given, expected].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(s)))),
  );
  if (!a || !b) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0 && given.length > 0;
}

function callerIp(value: string | null): string | undefined {
  const ip = value?.trim();
  if (!ip) return;
  if (IPV4.test(ip) || (ip.includes(':') && IPV6.test(ip))) return ip;
}

/** Validates the body. Returns the port list or an error message. */
export function parsePorts(text: string): PortRequest[] | string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return 'body must be JSON';
  }
  if (!isRecord(body) || !Array.isArray(body.ports) || body.ports.length === 0) return 'ports must be a non-empty list';
  if (body.ports.length > LIMITS.ports) return `at most ${LIMITS.ports} ports`;
  const ports: PortRequest[] = [];
  let hostCount = 0;
  for (const entry of body.ports) {
    if (!isRecord(entry)) return 'each port must be an object';
    const { port, tls, hosts } = entry;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return 'invalid port';
    if (tls !== undefined && typeof tls !== 'boolean') return 'tls must be a boolean';
    if (hosts !== undefined && !Array.isArray(hosts)) return 'hosts must be a list';
    const names: string[] = [];
    for (const host of hosts ?? []) {
      if (typeof host !== 'string' || !HOSTNAME.test(host)) return 'invalid hostname';
      const name = host.toLowerCase();
      if (!names.includes(name)) names.push(name);
    }
    hostCount += names.length;
    if (hostCount > LIMITS.hosts) return `at most ${LIMITS.hosts} hostnames`;
    if (ports.some((p) => p.port === port)) return 'duplicate port';
    ports.push({ port, tls: tls === true, hosts: names });
  }
  return ports;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function probePort(connect: Connect, ip: string, request: PortRequest, timeoutMs: number): Promise<PortResult> {
  const open = await reachable(connect, ip, request.port, timeoutMs);
  const result: PortResult = { port: request.port, open };
  if (!request.tls || !open) return result;
  if (request.hosts.length === 0) return { ...result, note: 'TLS not checked: no hostnames' };
  const hosts = await Promise.all(request.hosts.map((host) => httpsHead(connect, ip, request.port, host, timeoutMs)));
  return { ...result, tls: hosts.some((h) => h.tls), hosts: hosts.map(({ tls: _, ...h }) => h) };
}

async function reachable(connect: Connect, ip: string, port: number, timeoutMs: number): Promise<boolean> {
  let socket: Socket | undefined;
  try {
    socket = connect({ hostname: ip, port });
    await within(socket.opened, timeoutMs);
    return true;
  } catch {
    return false;
  } finally {
    socket?.close().catch(() => {});
  }
}

/**
 * Opens TCP to the caller IP, upgrades to TLS with SNI = host (the runtime verifies the certificate for that name),
 * sends one GET / and reads only the status line and headers.
 */
async function httpsHead(
  connect: Connect,
  ip: string,
  port: number,
  host: string,
  timeoutMs: number,
): Promise<HostResult & { tls: boolean }> {
  let socket: Socket | undefined;
  let tls = false;
  try {
    const plain = connect({ hostname: ip, port }, { secureTransport: 'starttls' });
    socket = plain;
    await within(plain.opened, timeoutMs);
    socket = plain.startTls({ expectedServerHostname: host });
    const secure = socket;
    const writer = secure.writable.getWriter();
    const request = `GET / HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: keepwatch-probe\r\nAccept: */*\r\nConnection: close\r\n\r\n`;
    await within(writer.write(new TextEncoder().encode(request)), timeoutMs);
    writer.releaseLock();
    const head = await within(readHead(secure.readable), timeoutMs);
    // Bytes came back through the TLS layer, so the handshake (and certificate check for this name) succeeded.
    tls = head.length > 0;
    return { host, tls, ...parseHead(head) };
  } catch {
    return { host, tls, status: 0, login: false };
  } finally {
    socket?.close().catch(() => {});
  }
}

async function readHead(readable: ReadableStream<Uint8Array>): Promise<string> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < LIMITS.headerBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const end = text.indexOf('\r\n\r\n');
      if (end >= 0) return text.slice(0, end);
    }
    return text.slice(0, LIMITS.headerBytes);
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Status code and login hint from a response head. Header values other than the auth signals are discarded. */
export function parseHead(head: string): { status: number; login: boolean } {
  const [statusLine = '', ...lines] = head.split('\r\n');
  const status = Number(/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(statusLine)?.[1] ?? 0);
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const location = headers.get('location') ?? '';
  const login =
    status === 401 ||
    status === 407 ||
    headers.has('www-authenticate') ||
    (status >= 300 && status < 400 && LOGIN_PATH.test(location));
  return { status, login };
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
