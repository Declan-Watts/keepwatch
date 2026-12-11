/**
 * UPnP IGD reader. Finds the LAN's Internet Gateway Device with one SSDP M-SEARCH, then lists its port mappings with
 * SOAP GetGenericPortMappingEntry by index until the device answers with a fault. Read-only and bounded: 3 s per
 * request, at most `maxEntries` mappings, and only a private-address device description is followed.
 */
import { createSocket } from 'node:dgram';
import { isIP } from 'node:net';
import type { PortForward } from '@keepwatch/shared';
import type { Fetch } from './http';
import { CollectorError } from './types';

/** Sends one M-SEARCH and resolves with the raw SSDP responses received before the timeout. */
export type SsdpSearch = (timeoutMs: number, signal: AbortSignal) => Promise<string[]>;

export interface IgdOptions {
  signal: AbortSignal;
  search?: SsdpSearch;
  fetcher?: Fetch;
  /** Prefer the device at this address (the router's LAN IP) when several answer. */
  preferHost?: string;
  maxEntries?: number;
  timeoutMs?: number;
}

export interface IgdMapping {
  externalPort: number;
  protocol: 'tcp' | 'udp';
  internalClient: string;
  internalPort: number;
  enabled: boolean;
  description?: string;
  remoteHost?: string;
  leaseSeconds?: number;
}

const SSDP_HOST = '239.255.255.250';
const SSDP_PORT = 1900;
const IGD_TYPE = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';
const MSEARCH = [
  'M-SEARCH * HTTP/1.1',
  `HOST: ${SSDP_HOST}:${SSDP_PORT}`,
  'MAN: "ssdp:discover"',
  'MX: 2',
  `ST: ${IGD_TYPE}`,
  '',
  '',
].join('\r\n');

export const ssdpSearch: SsdpSearch = (timeoutMs, signal) =>
  new Promise((resolve) => {
    const socket = createSocket('udp4');
    const found: string[] = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(found);
    };
    const timer = setTimeout(finish, timeoutMs);
    signal.addEventListener('abort', finish, { once: true });
    socket.on('message', (message) => {
      if (found.length < 16) found.push(message.toString('utf8', 0, 4096));
    });
    socket.on('error', finish);
    socket.send(MSEARCH, SSDP_PORT, SSDP_HOST, (error) => {
      if (error) finish();
    });
  });

const privateIpv4 = /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/;

/** LOCATION URLs of IGD answers that point at a private IPv4 address over http(s). */
export function igdLocations(responses: string[]): URL[] {
  const urls: URL[] = [];
  for (const response of responses) {
    const headers = new Map<string, string>();
    for (const line of response.split(/\r?\n/).slice(1)) {
      const at = line.indexOf(':');
      if (at > 0) headers.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
    }
    const kind = `${headers.get('st') ?? ''} ${headers.get('usn') ?? ''}`;
    if (!/InternetGatewayDevice|WAN(?:IP|PPP)Connection/i.test(kind)) continue;
    const url = URL.parse(headers.get('location') ?? '');
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) continue;
    if (isIP(url.hostname) !== 4 || !privateIpv4.test(url.hostname)) continue;
    if (!urls.some((known) => known.href === url.href)) urls.push(url);
  }
  return urls;
}

const decode = (value: string) =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const tag = (xml: string, name: string) =>
  new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[\\w-]+:)?${name}>`).exec(xml)?.[1]?.trim();

/** The WAN connection service (type + absolute control URL) from a device description, on the same host. */
export function igdService(xml: string, location: URL): { type: string; control: URL } | undefined {
  const base = URL.parse(tag(xml, 'URLBase') ?? '') ?? location;
  for (const [, block = ''] of xml.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
    const type = tag(block, 'serviceType');
    const path = tag(block, 'controlURL');
    if (!type || !path || !/:WAN(?:IP|PPP)Connection:\d$/.test(type)) continue;
    const control = URL.parse(decode(path), base.href);
    if (control && control.host === location.host && /^https?:$/.test(control.protocol)) return { type, control };
  }
}

const isFault = (xml: string) => /<(?:[\w-]+:)?Fault>/.test(xml);

/** One GetGenericPortMappingEntry answer, or undefined for a SOAP fault / unusable entry. */
export function parseMappingEntry(xml: string): IgdMapping | undefined {
  if (isFault(xml)) return;
  const externalPort = Number(tag(xml, 'NewExternalPort'));
  const internalPort = Number(tag(xml, 'NewInternalPort'));
  const protocol = tag(xml, 'NewProtocol')?.toLowerCase();
  const internalClient = tag(xml, 'NewInternalClient') ?? '';
  if (!Number.isInteger(externalPort) || externalPort < 1 || externalPort > 65535) return;
  if (!Number.isInteger(internalPort) || internalPort < 1 || internalPort > 65535) return;
  if ((protocol !== 'tcp' && protocol !== 'udp') || isIP(internalClient) === 0) return;
  const description = decode(tag(xml, 'NewPortMappingDescription') ?? '').slice(0, 80) || undefined;
  const remoteHost = tag(xml, 'NewRemoteHost') || undefined;
  const lease = Number(tag(xml, 'NewLeaseDuration'));
  return {
    externalPort,
    protocol,
    internalClient,
    internalPort,
    enabled: tag(xml, 'NewEnabled') !== '0',
    description,
    remoteHost,
    leaseSeconds: Number.isFinite(lease) && lease > 0 ? lease : undefined,
  };
}

export function mappingForward(mapping: IgdMapping): PortForward {
  return {
    id: `upnp:${mapping.protocol}:${mapping.externalPort}`,
    externalPort: mapping.externalPort,
    protocol: mapping.protocol,
    targetIp: mapping.internalClient,
    targetPort: mapping.internalPort,
    service: mapping.description,
    source: 'upnp',
    addedBy: 'UPnP',
    risk: 'warn',
  };
}

const envelope = (type: string, index: number) =>
  '<?xml version="1.0"?>' +
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
  's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
  `<u:GetGenericPortMappingEntry xmlns:u="${type}"><NewPortMappingIndex>${index}</NewPortMappingIndex>` +
  '</u:GetGenericPortMappingEntry></s:Body></s:Envelope>';

async function text(fetcher: Fetch, url: string, signal: AbortSignal, timeoutMs: number, init: RequestInit = {}) {
  const response = await fetcher(url, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    redirect: 'error',
  });
  const body = (await response.text()).slice(0, 256_000);
  return { ok: response.ok, status: response.status, body };
}

/** Enabled UPnP port mappings on the LAN's gateway; [] when no IGD answers. Throws CollectorError on a broken IGD. */
export async function readUpnpForwards({
  signal,
  search = ssdpSearch,
  fetcher = fetch,
  preferHost,
  maxEntries = 128,
  timeoutMs = 3000,
}: IgdOptions): Promise<PortForward[]> {
  const locations = igdLocations(await search(timeoutMs, signal));
  const location = locations.find((url) => url.hostname === preferHost) ?? locations[0];
  if (!location) return [];
  let service: ReturnType<typeof igdService>;
  try {
    const description = await text(fetcher, location.href, signal, timeoutMs, { method: 'GET' });
    service = description.ok ? igdService(description.body, location) : undefined;
  } catch {
    throw new CollectorError('UPnP gateway did not answer');
  }
  if (!service) throw new CollectorError('UPnP gateway has no WAN connection service');
  const forwards = new Map<string, PortForward>();
  for (let index = 0; index < maxEntries; index++) {
    let answer: Awaited<ReturnType<typeof text>>;
    try {
      answer = await text(fetcher, service.control.href, signal, timeoutMs, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          SOAPAction: `"${service.type}#GetGenericPortMappingEntry"`,
        },
        body: envelope(service.type, index),
      });
    } catch {
      if (signal.aborted) throw new CollectorError('UPnP read cancelled');
      break;
    }
    // Index past the end: a SOAP fault (713 SpecifiedArrayIndexInvalid), usually HTTP 500.
    if (!answer.ok || isFault(answer.body)) break;
    const mapping = parseMappingEntry(answer.body);
    if (!mapping?.enabled) continue;
    const forward = mappingForward(mapping);
    forwards.set(forward.id, forward);
  }
  return [...forwards.values()];
}
