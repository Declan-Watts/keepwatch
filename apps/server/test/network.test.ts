import { expect, test } from 'bun:test';
import type { BackupsView, FirewallRule, HostDetail, PortForward } from '@keepwatch/shared';
import { nginxNetwork, parseNginxConfig } from '../src/collectors/nginx';
import { buildNetworkView, type NetworkFacts } from '../src/network';
import { networkFindings } from '../src/rules-network';

const host = (id: string, kind: HostDetail['kind'], extra: Partial<HostDetail> = {}): HostDetail => ({
  id,
  name: id.split(':').at(-1) ?? id,
  kind,
  status: 'ok',
  ...extra,
});

// Invented lab: documentation addresses and example.test names only.
const hosts: HostDetail[] = [
  host('router:synthetic', 'router', { name: 'gateway', ip: '192.168.77.1' }),
  host('pve:node:alpha', 'hypervisor', { name: 'alpha', ip: '192.168.77.2' }),
  host('pve:qemu:101', 'vm', { name: 'proxy', parentId: 'pve:node:alpha', ip: '192.168.77.11' }),
  host('pve:qemu:102', 'vm', { name: 'media', parentId: 'pve:node:alpha', ip: '192.168.77.12', status: 'down' }),
  host('pve:lxc:201', 'lxc', { name: 'notes', parentId: 'pve:node:alpha', ip: '192.168.77.21' }),
  host('nas:vault', 'nas', { name: 'vault', ip: '192.168.77.40' }),
  host('cam', 'device', { name: 'camera', ip: '192.168.77.50' }),
];

const backups: BackupsView = {
  items: [],
  jobs: [],
  destinations: [
    { id: 'offsite', name: 'Offsite bucket', kind: 'cloud', usage: { used: 1, total: 2 } },
    { id: 'local', name: 'local', kind: 'pve-storage', usage: { used: 1, total: 2 } },
  ],
};

const forward = (id: string, externalPort: number, extra: Partial<PortForward>): PortForward => ({
  id,
  externalPort,
  protocol: 'tcp',
  targetPort: externalPort,
  source: 'router',
  risk: 'ok',
  ...extra,
});

const nginx = parseNginxConfig(`
  server {
    listen 443 ssl;
    server_name notes.example.test;
    auth_basic "Private";
    auth_basic_user_file /etc/nginx/synthetic.htpasswd;
    location / { proxy_pass http://192.168.77.21:3000; }
  }
  server {
    listen 443 ssl;
    server_name watch.example.test;
    location /authelia { internal; proxy_pass http://192.168.77.99:9091; }
    location / { proxy_pass http://media:8096; }
  }
  server {
    listen 443 ssl;
    server_name open.example.test;
    location / { proxy_pass http://127.0.0.1:8080; }
  }
  server { listen 8443 ssl; server_name admin.example.test; location / { proxy_pass http://192.168.77.12:9000; } }
`);

const parts: NetworkFacts[] = [
  {
    forwards: [
      forward('f443', 443, { targetIp: '192.168.77.11' }),
      forward('f8096', 8096, { targetHostId: 'pve:qemu:102', source: 'upnp', addedBy: 'UPnP' }),
      forward('f25565', 25565, { targetIp: '192.168.77.250' }),
    ],
    blocked: [{ kind: 'Port scans', count: 900 }],
  },
  nginxNetwork(nginx.vhosts, '192.168.77.11'),
  {
    firewall: [
      {
        id: 'pve:102:policy-in',
        where: 'hypervisor',
        hostId: 'pve:qemu:102',
        direction: 'in',
        action: 'deny',
        from: 'any',
        to: 'pve:qemu:102',
        port: 'any',
        hits24h: 37,
      },
      {
        id: 'pve:201:0',
        where: 'hypervisor',
        hostId: 'pve:lxc:201',
        direction: 'out',
        action: 'deny',
        from: 'pve:lxc:201',
        to: '192.168.77.40',
        port: '445/tcp',
      },
      {
        id: 'pve:cluster:0',
        where: 'hypervisor',
        direction: 'in',
        action: 'deny',
        from: 'any',
        to: '+lan',
        port: 'any',
        hits24h: 5,
      },
      {
        id: 'pve:101:quiet',
        where: 'hypervisor',
        hostId: 'pve:qemu:101',
        direction: 'in',
        action: 'deny',
        from: 'any',
        to: 'pve:qemu:101',
        port: '22/tcp',
        hits24h: 0,
      },
    ] satisfies FirewallRule[],
  },
];

const view = buildNetworkView({ hosts, services: [], parts, probe: { running: false }, backups });
const nodeOf = (id: string) => view.nodes.find((n) => n.id === id);

test('nginx records upstreams and logins per hostname', () => {
  expect(nginx.vhosts).toEqual([
    { host: 'notes.example.test', upstream: '192.168.77.21:3000', login: true, port: 443 },
    { host: 'watch.example.test', upstream: 'media:8096', login: true, port: 443 },
    { host: 'open.example.test', upstream: '127.0.0.1:8080', login: false, port: 443 },
    { host: 'admin.example.test', upstream: '192.168.77.12:9000', login: false, port: 8443 },
  ]);
  expect(nginx.suggestions).toHaveLength(4);
});

test('lays out lanes: internet, router, hypervisor with guests, NAS and devices, cloud', () => {
  expect(view.nodes.map((n) => [n.id, n.lane])).toEqual([
    ['internet', 0],
    ['router:synthetic', 1],
    ['pve:node:alpha', 2],
    ['pve:qemu:101', 2],
    ['pve:qemu:102', 3],
    ['pve:lxc:201', 2],
    ['nas:vault', 4],
    ['cam', 4],
    ['cloud:offsite', 5],
  ]);
  expect(nodeOf('pve:qemu:101')?.parentId).toBe('pve:node:alpha');
  expect(nodeOf('pve:lxc:201')?.parentId).toBe('pve:node:alpha');
  expect(nodeOf('pve:node:alpha')?.parentId).toBeUndefined();
  // Guests fill rows in pairs; no two nodes share a lane and row.
  const slots = view.nodes.map((n) => `${n.lane}:${n.row}`);
  expect(new Set(slots).size).toBe(slots.length);
  expect(nodeOf('cloud:offsite')?.kind).toBe('cloud');
  expect(view.nodes.some((n) => n.label === 'local')).toBe(false);
});

test('forwards resolve to hosts by IP or id and become internet edges', () => {
  const edges = view.edges.filter((e) => e.from === 'internet' && e.allowed);
  expect(edges.map((e) => [e.to, e.ports, e.via, e.down])).toEqual([
    ['pve:qemu:101', '443', 'router forward', undefined],
    ['pve:qemu:102', '8096', 'UPnP', true],
  ]);
  const unknown = view.forwards.find((f) => f.id === 'f25565');
  expect(unknown?.targetHostId).toBeUndefined();
  expect(view.forwards.find((f) => f.id === 'f443')?.targetHostId).toBe('pve:qemu:101');
});

test('attaches vhosts to the forward that targets the proxy and port', () => {
  const door = view.forwards.find((f) => f.id === 'f443');
  expect(door?.vhosts?.map((v) => [v.host, v.login])).toEqual([
    ['notes.example.test', true],
    ['watch.example.test', true],
    ['open.example.test', false],
  ]);
  expect(door?.auth).toBe('none');
  expect(view.forwards.find((f) => f.id === 'f8096')?.vhosts).toBeUndefined();
});

test('reverse-proxy upstreams become LAN edges to the upstream hosts', () => {
  const lan = view.edges.filter((e) => e.from === 'pve:qemu:101' && e.via === 'LAN');
  expect(lan.map((e) => [e.to, e.ports, e.down])).toEqual([
    ['pve:lxc:201', '3000', undefined],
    ['pve:qemu:102', '8096, 9000', true],
  ]);
});

test('deny rules become blocked edges with hit counts', () => {
  const blocked = view.edges.filter((e) => !e.allowed);
  expect(blocked.map((e) => [e.from, e.to, e.attempts24h, e.blockedBy])).toEqual([
    ['internet', 'pve:qemu:102', 37, 'pve firewall'],
    ['pve:lxc:201', 'nas:vault', undefined, 'pve firewall'],
  ]);
});

test('a cloud backup destination links from the NAS', () => {
  expect(view.edges.find((e) => e.to === 'cloud:offsite')).toMatchObject({ from: 'nas:vault', via: 'backup' });
});

test('an empty lab still has an internet node and no edges', () => {
  const empty = buildNetworkView({ hosts: [], services: [], parts: [], probe: { running: false } });
  expect(empty.nodes.map((n) => n.id)).toEqual(['internet']);
  expect(empty.edges).toEqual([]);
});

test('network findings: UPnP doors, sites without a login, blocked spikes', () => {
  const findings = networkFindings(view, { 'Port scans': 200 });
  expect(findings.map((f) => f.title)).toEqual([
    'UPnP opened port 8096',
    'open.example.test public, no login',
    'Port scans spiking',
  ]);
  expect(findings.every((f) => f.link?.page === 'network')).toBe(true);
  expect(networkFindings(view, { 'Port scans': 600 }).some((f) => f.title.includes('spiking'))).toBe(false);
  expect(networkFindings(view).some((f) => f.title.includes('spiking'))).toBe(false);
  const door = view.forwards.find((f) => f.source === 'upnp');
  if (!door) throw new Error('fixture has a UPnP door');
  const twoDoors = { ...view, forwards: [...view.forwards, { ...door, id: 'upnp-2', externalPort: 9000 }] };
  expect(
    networkFindings(twoDoors)
      .filter((f) => f.title.startsWith('UPnP'))
      .map((f) => f.title),
  ).toEqual(['UPnP opened 2 ports']);
});

test('a TCP probe cannot confirm the UDP forward on the same number', () => {
  const probe = { state: 'open' as const, at: '2026-12-01T00:00:00Z', detail: ['TCP open'] };
  const { forwards } = buildNetworkView({
    hosts,
    services: [],
    probe: { running: false },
    parts: [
      {
        forwards: [forward('tcp', 443, {}), forward('udp', 443, { protocol: 'udp' })],
        probes: { 443: probe },
      },
    ],
  });
  expect(forwards.find((f) => f.id === 'tcp')?.probe).toEqual(probe);
  expect(forwards.find((f) => f.id === 'udp')?.probe).toBeUndefined();
});
