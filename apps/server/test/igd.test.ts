import { expect, test } from 'bun:test';
import type { Fetch } from '../src/collectors/http';
import { igdLocations, parseMappingEntry, readUpnpForwards, type SsdpSearch } from '../src/collectors/igd';

const ssdp = (location: string, st = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1') =>
  `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=120\r\nST: ${st}\r\nLOCATION: ${location}\r\n\r\n`;

const description = (control: string) => `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceList><device><deviceList><device>
<serviceList>
  <service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType>
    <controlURL>/ctl/CmnIfCfg</controlURL></service>
  <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
    <controlURL>${control}</controlURL></service>
</serviceList></device></deviceList></device></deviceList></device></root>`;

const entry = (port: number, protocol: string, client: string, text: string, enabled = 1) => `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
<u:GetGenericPortMappingEntryResponse xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">
<NewRemoteHost></NewRemoteHost><NewExternalPort>${port}</NewExternalPort><NewProtocol>${protocol}</NewProtocol>
<NewInternalPort>${port}</NewInternalPort><NewInternalClient>${client}</NewInternalClient><NewEnabled>${enabled}</NewEnabled>
<NewPortMappingDescription>${text}</NewPortMappingDescription><NewLeaseDuration>0</NewLeaseDuration>
</u:GetGenericPortMappingEntryResponse></s:Body></s:Envelope>`;

const fault = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault>
<faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
<errorCode>713</errorCode><errorDescription>SpecifiedArrayIndexInvalid</errorDescription></UPnPError></detail>
</s:Fault></s:Body></s:Envelope>`;

const signal = new AbortController().signal;

test('only follows IGD answers that point at a private IPv4 address', () => {
  const urls = igdLocations([
    ssdp('http://10.77.0.1:5000/rootDesc.xml'),
    ssdp('http://10.77.0.1:5000/rootDesc.xml'),
    ssdp('http://203.0.113.7/desc.xml'),
    ssdp('http://10.77.0.9/desc.xml', 'urn:schemas-upnp-org:device:MediaRenderer:1'),
    ssdp('file:///etc/passwd'),
    ssdp('http://user:pw@10.77.0.2/desc.xml'),
  ]);
  expect(urls.map((u) => u.href)).toEqual(['http://10.77.0.1:5000/rootDesc.xml']);
});

test('reads mappings by index until the SOAP fault, skipping disabled ones', async () => {
  const soap: { index: string | undefined; action: string | null }[] = [];
  const fetcher: Fetch = async (target, init) => {
    expect(init?.redirect).toBe('error');
    const url = new URL(target);
    expect(url.host).toBe('10.77.0.1:5000');
    if (url.pathname === '/rootDesc.xml') return new Response(description('/ctl/IPConn'));
    expect(url.pathname).toBe('/ctl/IPConn');
    const index = /<NewPortMappingIndex>(\d+)</.exec(init?.body?.toString() ?? '')?.[1];
    soap.push({ index, action: new Headers(init?.headers).get('SOAPAction') });
    const answers = [
      entry(3074, 'TCP', '10.77.0.31', 'Game &amp; chat'),
      entry(5000, 'UDP', '10.77.0.40', 'Old app', 0),
      entry(51413, 'UDP', '10.77.0.20', 'Torrent'),
    ];
    const answer = answers[Number(index)];
    return answer ? new Response(answer) : new Response(fault, { status: 500 });
  };
  const search: SsdpSearch = async (timeoutMs) => {
    expect(timeoutMs).toBe(3000);
    return [ssdp('http://10.77.0.1:5000/rootDesc.xml')];
  };
  const forwards = await readUpnpForwards({ signal, search, fetcher, preferHost: '10.77.0.1' });
  expect(soap.map((s) => s.index)).toEqual(['0', '1', '2', '3']);
  expect(soap[0]?.action).toBe('"urn:schemas-upnp-org:service:WANIPConnection:1#GetGenericPortMappingEntry"');
  expect(forwards).toEqual([
    {
      id: 'upnp:tcp:3074',
      externalPort: 3074,
      protocol: 'tcp',
      targetIp: '10.77.0.31',
      targetPort: 3074,
      service: 'Game & chat',
      source: 'upnp',
      addedBy: 'UPnP',
      risk: 'warn',
    },
    expect.objectContaining({ id: 'upnp:udp:51413', targetIp: '10.77.0.20', service: 'Torrent' }),
  ]);
});

test('stops at the entry cap even if the gateway never faults', async () => {
  let posts = 0;
  const fetcher: Fetch = async (target) => {
    if (target.endsWith('/rootDesc.xml')) return new Response(description('/ctl/IPConn'));
    posts++;
    return new Response(entry(1000 + posts, 'TCP', '10.77.0.31', 'Loop'));
  };
  const forwards = await readUpnpForwards({
    signal,
    fetcher,
    maxEntries: 5,
    search: async () => [ssdp('http://10.77.0.1:5000/rootDesc.xml')],
  });
  expect(posts).toBe(5);
  expect(forwards).toHaveLength(5);
});

test('ignores a control URL on another host and returns nothing without an IGD', async () => {
  const fetcher: Fetch = async (target) => {
    expect(new URL(target).hostname).toBe('10.77.0.1');
    return new Response(description('http://10.77.0.99/ctl/IPConn'));
  };
  const search = async () => [ssdp('http://10.77.0.1:5000/rootDesc.xml')];
  await expect(readUpnpForwards({ signal, fetcher, search })).rejects.toThrow('no WAN connection service');
  expect(await readUpnpForwards({ signal, fetcher, search: async () => [] })).toEqual([]);
});

test('rejects malformed mapping entries', () => {
  expect(parseMappingEntry(fault)).toBeUndefined();
  expect(parseMappingEntry(entry(70000, 'TCP', '10.77.0.31', 'x'))).toBeUndefined();
  expect(parseMappingEntry(entry(80, 'ICMP', '10.77.0.31', 'x'))).toBeUndefined();
  expect(parseMappingEntry(entry(80, 'TCP', 'host', 'x'))).toBeUndefined();
});
