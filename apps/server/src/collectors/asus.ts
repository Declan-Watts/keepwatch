/**
 * ASUS router collector (stock ASUSWRT). Each run: POST /login.cgi → one appGet.cgi read → GET /Logout.asp, never
 * more often than the interval. ASUSWRT allows one admin session, so when the router reports another session the run
 * backs off (warn, last data kept) until the next interval. UPnP mappings come from the LAN's IGD (collectors/igd.ts),
 * which needs no login and also covers runs where the router read fails.
 */
import { isIP } from 'node:net';
import type { HostDetail, PortForward, SecurityEvent, TrafficView } from '@keepwatch/shared';
import { z } from 'zod';
import { type Config, readSecret } from '../config';
import type { MetricSample } from '../store/db';
import { bucket, DAY, epoch, HOUR, iso } from '../time';
import { type Fetch, flag, num, obj, type RecordData, record, str } from './http';
import { readUpnpForwards } from './igd';
import { type Collection, type Collector, CollectorError, type NetworkPart } from './types';

export type AsusConfig = Extract<Config['collectors']['asus'], { enabled: true }>;

const USER_AGENT = 'asusrouter-Android-DUTUtil-1.0';
const HOOKS = [
  'nvram_get(productid)',
  'nvram_get(firmver)',
  'nvram_get(buildno)',
  'nvram_get(lan_ipaddr)',
  'nvram_get(wan0_ipaddr)',
  'nvram_get(vts_enable_x)',
  'nvram_get(vts_rulelist)',
  'get_clientlist()',
  'netdev(appobj)',
  'uptime()',
].join(';');
const MAC = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i;
const EVENT_DAYS = 7;
const MAX_EVENTS = 50;

/** The router reports another admin session (or a temporary login lock): back off until the next interval. */
export class AsusBusyError extends CollectorError {}

const credentials = z.object({ username: z.string().min(1), password: z.string().min(1) });

const ipv4 = (value: unknown) => {
  const address = str(value)?.trim();
  if (address && isIP(address) === 4 && address !== '0.0.0.0') return address;
};

const words = (text: string, count = 6) => text.split(/\s+/).filter(Boolean).slice(0, count).join(' ');

/** Stock firmware returns `uptime()` unquoted: `"uptime":Fri, 11 Dec 2026 06:20:00 +1300(86400 secs since boot)`. */
const quoteUptime = (body: string) =>
  body.replace(
    /"uptime":\s*([^"{\n][^\n]*?\(\d+ secs since boot\))/,
    (_m, v: string) => `"uptime":${JSON.stringify(v)}`,
  );

/** Lenient appGet.cgi body parse: some firmware leaves trailing commas or an unquoted uptime. */
export function parseAppGet(body: string): RecordData | undefined {
  const quoted = quoteUptime(body);
  for (const candidate of [body, quoted, quoted.replace(/,(\s*[}\]])/g, '$1')]) {
    try {
      const parsed = record.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // try the next candidate
    }
  }
}

/** `vts_rulelist` entries `<name>port>ip>lport>proto[>source]`; port may be a list or range, proto TCP/UDP/BOTH. */
export function parseRuleList(value: string): PortForward[] {
  const text = value.replace(/&#60;?|&lt;/g, '<').replace(/&#62;?|&gt;/g, '>');
  const forwards = new Map<string, PortForward>();
  for (const entry of text.split('<')) {
    const [name = '', ports = '', ip = '', localPort = '', proto = ''] = entry.split('>');
    const targetIp = ipv4(ip);
    const protocols = /^both$/i.test(proto)
      ? ['tcp', 'udp']
      : /^(?:tcp|udp)$/i.test(proto)
        ? [proto.toLowerCase()]
        : [];
    if (!targetIp || !protocols.length) continue;
    for (const item of ports.split(',')) {
      const range = /^\s*(\d{1,5})(?:\s*[:-]\s*(\d{1,5}))?\s*$/.exec(item);
      const start = Number(range?.[1]);
      const end = range?.[2] ? Number(range[2]) : start;
      if (!range || start < 1 || end > 65535 || end < start) continue;
      const local = Number(localPort.trim() || start);
      const label = name.trim().slice(0, 40);
      for (const protocol of protocols as PortForward['protocol'][]) {
        const id = `router:${protocol}:${start}`;
        forwards.set(id, {
          id,
          externalPort: start,
          protocol,
          targetIp,
          targetPort: Number.isInteger(local) && local >= 1 && local <= 65535 ? local : start,
          service: (end > start ? `${label} (${start}–${end})` : label) || undefined,
          source: 'router',
          addedBy: 'Router rule',
          risk: 'unknown',
        });
      }
    }
  }
  return [...forwards.values()];
}

/** `uptime()` answers like "Thu, 10 Dec 2026 09:00:00 +0000(86400 secs since boot)". */
export function parseUptime(value: unknown): number | undefined {
  const seconds = Number(/\((\d+) secs since boot\)/.exec(str(value) ?? '')?.[1]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

export interface LanClient {
  mac: string;
  name?: string;
  vendor?: string;
  ip?: string;
  online: boolean;
}

export function parseClients(value: unknown): LanClient[] {
  return Object.entries(obj(value))
    .filter(([key]) => MAC.test(key))
    .slice(0, 1024)
    .map(([key, raw]) => {
      const client = obj(raw);
      return {
        mac: key.toUpperCase(),
        name: str(client.nickName)?.trim() || str(client.name)?.trim() || undefined,
        vendor: str(client.vendor)?.trim() || undefined,
        ip: ipv4(client.ip),
        online: flag(client.isOnline),
      };
    });
}

/** Turns WAN byte counters into 24 h totals and hourly series. A counter that goes down (reboot) restarts from 0. */
export class WanCounters {
  private last?: { ts: number; rx: number; tx: number };
  private deltas: { ts: number; in: number; out: number }[] = [];

  add(ts: number, rx: number, tx: number) {
    const last = this.last;
    if (last && ts > last.ts && ts - last.ts <= DAY) {
      this.deltas.push({ ts, in: rx >= last.rx ? rx - last.rx : rx, out: tx >= last.tx ? tx - last.tx : tx });
    }
    this.last = { ts, rx, tx };
    this.deltas = this.deltas.filter((d) => d.ts > ts - DAY);
  }

  view(now: number): Omit<TrafficView['wan'], 'ip'> {
    const recent = this.deltas.filter((d) => d.ts > now - DAY && d.ts <= now);
    if (!recent.length) return {};
    const end = bucket(now, HOUR);
    const series = (key: 'in' | 'out') => {
      const values: (number | null)[] = Array.from({ length: 24 }, () => null);
      for (const d of recent) {
        const index = 23 - (end - bucket(d.ts, HOUR)) / HOUR;
        if (index >= 0) values[index] = (values[index] ?? 0) + d[key];
      }
      return { stepSeconds: HOUR, values };
    };
    const sum = (key: 'in' | 'out') => recent.reduce((total, d) => total + d[key], 0);
    return { inBytes24h: sum('in'), outBytes24h: sum('out'), in: series('in'), out: series('out') };
  }
}

interface RouterRead {
  model?: string;
  firmware?: string;
  lanIp?: string;
  wanIp?: string;
  forwards: PortForward[];
  clients: LanClient[];
  rx?: number;
  tx?: number;
  uptimeSeconds?: number;
}

function statusError(value: unknown) {
  const code = num(value);
  if (code === undefined) return;
  if (code === 2) return new AsusBusyError('ASUS router has another admin session; retrying next interval');
  if (code === 7) return new AsusBusyError('ASUS router login is locked for now; retrying next interval');
  if (code === 3) return new CollectorError('ASUS router rejected the credentials');
  if (code === 10) return new CollectorError('ASUS router asks for a captcha; sign in once in the web UI');
  return new CollectorError(`ASUS router refused the login (status ${code})`);
}

async function readRouter(config: AsusConfig, fetcher: Fetch, signal: AbortSignal): Promise<RouterRead> {
  let login: z.infer<typeof credentials>;
  try {
    login = credentials.parse(JSON.parse(await readSecret(config.credentials_file)));
  } catch {
    throw new CollectorError('ASUS credentials file must be JSON with username and password');
  }
  const tls = config.insecure_tls ? { rejectUnauthorized: false } : undefined;
  const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    fetcher(new URL(path, config.url).href, {
      ...init,
      headers: { 'User-Agent': USER_AGENT, ...init.headers },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'manual',
      tls,
    });
  const body = async (response: Response) => {
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new CollectorError(`ASUS router returned HTTP ${response.status}`);
    }
    const data = parseAppGet((await response.text()).slice(0, 2_000_000));
    if (!data) throw new CollectorError('ASUS router returned unexpected data');
    const error = statusError(data.error_status);
    if (error) throw error;
    return data;
  };

  let token: string | undefined;
  try {
    const response = await call('/login.cgi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        login_authorization: Buffer.from(`${login.username}:${login.password}`, 'utf8').toString('base64'),
      }).toString(),
    });
    const cookie = /(?:^|[;,]\s*)asus_token=([^;,\s]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
    token = str((await body(response)).asus_token) ?? cookie;
  } catch (error) {
    if (error instanceof CollectorError) throw error;
    throw new CollectorError('ASUS router login failed');
  }
  if (!token || !/^[\w.-]+$/.test(token)) throw new CollectorError('ASUS router returned no session token');
  const cookie = { Cookie: `asus_token=${token}` };

  try {
    const response = await call(`/appGet.cgi?${new URLSearchParams({ hook: HOOKS })}`, {
      method: 'GET',
      headers: { ...cookie, Referer: new URL('/index.asp', config.url).href },
    });
    const data = await body(response);
    const netdev = obj(data.netdev);
    return {
      model: str(data.productid)?.trim(),
      firmware: [str(data.firmver), str(data.buildno)].filter(Boolean).join('.') || undefined,
      lanIp: ipv4(data.lan_ipaddr),
      wanIp: ipv4(data.wan0_ipaddr),
      forwards: str(data.vts_enable_x) === '1' ? parseRuleList(str(data.vts_rulelist) ?? '') : [],
      clients: parseClients(data.get_clientlist),
      rx: num(netdev.INTERNET_rx),
      tx: num(netdev.INTERNET_tx),
      uptimeSeconds: parseUptime(data.uptime),
    };
  } catch (error) {
    if (error instanceof CollectorError) throw error;
    throw new CollectorError('ASUS router read failed');
  } finally {
    // Always end the single admin session, even when the read failed or was cancelled.
    try {
      const response = await fetcher(new URL('/Logout.asp', config.url).href, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, ...cookie },
        signal: AbortSignal.timeout(5_000),
        redirect: 'manual',
        tls,
      });
      await response.body?.cancel();
    } catch {
      // The session expires on its own; nothing else to do.
    }
  }
}

export interface AsusDeps {
  fetcher?: Fetch;
  upnp?: (signal: AbortSignal, preferHost?: string) => Promise<PortForward[]>;
}

export function asusCollector(config: AsusConfig, deps: AsusDeps = {}): Collector {
  const fetcher = deps.fetcher ?? fetch;
  const upnp = deps.upnp ?? ((signal, preferHost) => readUpnpForwards({ signal, preferHost }));
  const wan = new WanCounters();
  const state: {
    nextRun: number;
    routerId?: string;
    lanIp?: string;
    wanIp?: string;
    routerForwards: PortForward[];
    upnpForwards: PortForward[];
    events: SecurityEvent[];
    knownMacs?: Set<string>;
    knownUpnp?: Set<string>;
  } = { nextRun: -Infinity, routerForwards: [], upnpForwards: [], events: [] };

  const remember = (event: SecurityEvent, now: number) => {
    state.events = [event, ...state.events.filter((e) => e.id !== event.id)]
      .filter((e) => Date.parse(e.time) / 1000 > now - EVENT_DAYS * DAY)
      .slice(0, MAX_EVENTS);
  };

  return {
    id: 'asus',
    name: 'ASUS router',
    kind: 'asus',
    intervalSeconds: config.interval,
    async run({ now, signal }) {
      const ts = epoch(now);
      // One admin session per interval at most, including after a backoff.
      if (ts < state.nextRun) return {};
      state.nextRun = ts + Math.max(60, config.interval - 30);

      const warnings: string[] = [];
      const result: Collection = {};
      let read: RouterRead | undefined;
      let routerFailed = false;
      try {
        read = await readRouter(config, fetcher, signal);
      } catch (error) {
        const message = error instanceof CollectorError ? error.message : 'ASUS router read failed';
        if (!(error instanceof AsusBusyError)) {
          if (!config.upnp) throw new CollectorError(message);
          routerFailed = true;
        }
        warnings.push(message);
      }

      if (read) {
        const label = read.model ?? read.lanIp ?? URL.parse(config.url)?.hostname ?? 'asus';
        const routerId = `router:${label.toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`;
        Object.assign(state, { routerId, lanIp: read.lanIp, wanIp: read.wanIp, routerForwards: read.forwards });
        const host: HostDetail = {
          id: routerId,
          name: read.model ? `ASUS ${read.model}` : 'ASUS router',
          kind: 'router',
          status: 'ok',
          ip: read.lanIp,
          model: read.model,
          os: read.firmware ? `ASUSWRT ${read.firmware}` : 'ASUSWRT',
          uptimeSeconds: read.uptimeSeconds,
        };
        const metrics: MetricSample[] = [];
        if (read.rx !== undefined && read.tx !== undefined) {
          wan.add(ts, read.rx, read.tx);
          metrics.push(
            { hostId: routerId, metric: 'wanInBytesTotal', ts, value: read.rx },
            { hostId: routerId, metric: 'wanOutBytesTotal', ts, value: read.tx },
          );
        }
        const online = read.clients.filter((c) => c.online).length;
        metrics.push({ hostId: routerId, metric: 'lanClients', ts, value: online });

        if (state.knownMacs) {
          for (const client of read.clients) {
            if (state.knownMacs.has(client.mac)) continue;
            const known = [client.name, client.vendor].filter(Boolean).join(', ');
            remember(
              {
                id: `asus:device:${client.mac.replace(/:/g, '').toLowerCase()}`,
                time: iso(ts),
                severity: known ? 'info' : 'warn',
                kind: 'device',
                title: 'New device on LAN',
                verdict: words(known || 'Unknown device, no name'),
                hostId: routerId,
              },
              ts,
            );
          }
        }
        // The first read only learns what is already there (no flood of "new device" events after a restart).
        state.knownMacs = new Set([...(state.knownMacs ?? []), ...read.clients.map((c) => c.mac)].slice(-4096));
        Object.assign(result, {
          hosts: [host],
          metrics,
          items: `${read.forwards.length} forwards, ${online} clients online`,
        });
      }

      if (config.upnp) {
        try {
          state.upnpForwards = await upnp(signal, state.lanIp);
          if (state.knownUpnp) {
            for (const forward of state.upnpForwards) {
              if (state.knownUpnp.has(forward.id)) continue;
              remember(
                {
                  id: `asus:upnp:${forward.id}:${ts}`,
                  time: iso(ts),
                  severity: 'warn',
                  kind: 'upnp',
                  title: `UPnP opened port ${forward.externalPort}`,
                  verdict: words(`${forward.service ?? 'An app'} on ${forward.targetIp}`),
                  hostId: state.routerId,
                },
                ts,
              );
            }
          }
          state.knownUpnp = new Set(state.upnpForwards.map((f) => f.id));
        } catch (error) {
          const message = error instanceof CollectorError ? error.message : 'UPnP read failed';
          if (routerFailed) throw new CollectorError(`${warnings.join('; ')}; ${message}`);
          warnings.push(message);
        }
      }

      if (read || config.upnp) {
        const network: NetworkPart = {
          forwards: [...state.routerForwards, ...state.upnpForwards],
          wan: { ip: state.wanIp, ...wan.view(ts) },
          events: state.events,
        };
        result.network = network;
      }
      if (warnings.length) result.warning = warnings.join('; ');
      return result;
    },
  };
}
