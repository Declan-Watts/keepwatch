/**
 * Proxmox firewall (GET only): cluster, node and guest rules and options become `network.firewall` rules
 * (`where: 'hypervisor'`). Security groups are expanded in place. Drops in the firewall logs over the last 24 h are
 * counted against each scope's default inbound policy, the only rule a log line can be tied to reliably.
 */
import type { FirewallRule } from '@keepwatch/shared';
import { z } from 'zod';
import { readSecret } from '../config';
import { DAY, epoch } from '../time';
import { batch, type Fetch, flag, num, type RecordData, record, records, sourceJson, str } from './http';
import type { ProxmoxConfig, PveGet } from './proxmox';
import { type Collector, CollectorError } from './types';

const segment = encodeURIComponent;
const lines = z.array(z.object({ n: z.number().optional(), t: z.string() }));

interface Scope {
  kind: 'cluster' | 'node' | 'guest';
  /** API path of the scope's firewall ("/cluster/firewall", "/nodes/a/firewall", "/nodes/a/qemu/101/firewall"). */
  path: string;
  /** Host id the rules protect; undefined for cluster-wide rules. */
  hostId?: string;
  label: string;
}

const ACTIONS: Record<string, FirewallRule['action']> = { ACCEPT: 'allow', DROP: 'deny', REJECT: 'deny' };

function port(row: RecordData) {
  const dport = str(row.dport);
  const proto = str(row.proto);
  return [str(row.macro), dport ? (proto ? `${dport}/${proto}` : dport) : undefined].filter(Boolean).join(' ') || 'any';
}

/** Maps enabled rule rows to FirewallRules. Security-group rows are expanded from `groups`. */
export function mapRules(scope: Scope, rows: RecordData[], groups: Map<string, RecordData[]>): FirewallRule[] {
  const self = scope.hostId ?? 'any';
  const out: FirewallRule[] = [];
  const visit = (rows: RecordData[], prefix: string, group?: string) => {
    for (const row of rows) {
      if (row.enable !== undefined && !flag(row.enable)) continue;
      const pos = num(row.pos) ?? out.length;
      const type = str(row.type);
      const action = str(row.action) ?? '';
      if (type === 'group') {
        if (!group) visit(groups.get(action) ?? [], `${prefix}${pos}.`, action);
        continue;
      }
      if (type !== 'in' && type !== 'out') continue;
      const verdict = ACTIONS[action.toUpperCase()];
      if (!verdict) continue;
      const comment = str(row.comment)?.slice(0, 80);
      out.push({
        id: `pve:${scope.label}:${prefix}${pos}`,
        where: 'hypervisor',
        hostId: scope.hostId,
        direction: type,
        action: verdict,
        from: str(row.source) ?? (type === 'out' ? self : 'any'),
        to: str(row.dest) ?? (type === 'in' ? self : 'any'),
        port: port(row),
        note: [group && `group ${group}`, comment].filter(Boolean).join(' · ') || undefined,
      });
    }
  };
  visit(rows, '');
  return out;
}

/** Counts dropped or rejected packets logged within the last 24 h. Lines carry "dd/Mon/yyyy:HH:MM:SS ±zzzz". */
export function countDrops(rows: { t: string }[], now: Date) {
  const since = epoch(now) - DAY;
  let drops = 0;
  for (const { t } of rows) {
    if (!/\b(?:DROP|REJECT):/.test(t)) continue;
    const m = /(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/.exec(t);
    const at = m ? Date.parse(`${m[2]} ${m[1]} ${m[3]} ${m[4]} GMT${m[5]}${m[6]}`) / 1000 : Number.NaN;
    if (Number.isFinite(at) && at >= since) drops++;
  }
  return drops;
}

export function proxmoxFirewallCollector(config: ProxmoxConfig, fetcher: Fetch = fetch): Collector {
  const base = config.url.replace(/\/$/, '').replace(/\/api2\/json$/, '');
  return {
    id: 'proxmox-firewall',
    name: 'Proxmox firewall',
    kind: 'proxmox',
    intervalSeconds: Math.max(300, config.interval),
    async run(ctx) {
      const token = await readSecret(config.token_file);
      if (!/^[^\s!=]+![^\s!=]+=[^\s]+$/.test(token)) throw new CollectorError('Invalid Proxmox token format');
      const get: PveGet = (path, schema) =>
        sourceJson(
          'Proxmox',
          fetcher,
          `${base}/api2/json${path}`,
          z.object({ data: schema }).transform(({ data }) => data),
          ctx.signal,
          {
            method: 'GET',
            headers: { Authorization: `PVEAPIToken=${token}` },
            tls: config.insecure_tls ? { rejectUnauthorized: false } : undefined,
          },
        );
      const cluster = await get('/cluster/firewall/options', record);
      if (!flag(cluster.enable)) {
        return { network: { firewall: [] }, warning: 'The Proxmox firewall is off for the cluster', items: '0 rules' };
      }
      const groupNames = (await get('/cluster/firewall/groups', records)).flatMap((g) => str(g.group) ?? []);
      const groups = new Map(
        await batch(
          groupNames,
          4,
          async (name) => [name, await get(`/cluster/firewall/groups/${segment(name)}`, records)] as const,
        ),
      );
      const nodes = (await get('/nodes', records))
        .filter((n) => n.status === 'online')
        .flatMap((n) => str(n.node) ?? []);
      const guests = await get('/cluster/resources?type=vm', records);
      const scopes: Scope[] = [
        ...nodes.map(
          (node): Scope => ({
            kind: 'node',
            path: `/nodes/${segment(node)}/firewall`,
            hostId: `pve:node:${node}`,
            label: node,
          }),
        ),
        ...guests.flatMap((g) => {
          const node = str(g.node);
          const vmid = num(g.vmid);
          const kind = g.type === 'lxc' ? 'lxc' : g.type === 'qemu' ? 'qemu' : undefined;
          if (!node || vmid === undefined || !kind || flag(g.template) || !nodes.includes(node)) return [];
          return [
            {
              kind: 'guest' as const,
              path: `/nodes/${segment(node)}/${kind}/${vmid}/firewall`,
              hostId: `pve:${kind}:${vmid}`,
              label: String(vmid),
            },
          ];
        }),
      ];
      const clusterPolicy = str(cluster.policy_in) ?? 'DROP';
      const since = epoch(ctx.now) - DAY;
      const scoped = await batch(scopes, 4, async (scope) => {
        const options = await get(`${scope.path}/options`, record);
        // Nodes default to enabled, guests to disabled.
        const enabled = options.enable === undefined ? scope.kind === 'node' : flag(options.enable);
        if (!enabled) return { rules: [], drops: 0 };
        const rules = mapRules(scope, await get(`${scope.path}/rules`, records), groups);
        const log = await get(`${scope.path}/log?limit=1000&since=${since}`, lines).catch(() => []);
        const drops = countDrops(log, ctx.now);
        const policy = str(options.policy_in) ?? clusterPolicy;
        if (scope.kind === 'guest' && ACTIONS[policy.toUpperCase()] === 'deny') {
          rules.push({
            id: `pve:${scope.label}:policy-in`,
            where: 'hypervisor',
            hostId: scope.hostId,
            direction: 'in',
            action: 'deny',
            from: 'any',
            to: scope.hostId ?? 'any',
            port: 'any',
            hits24h: drops,
            note: 'default policy',
          });
        }
        return { rules, drops };
      });
      const clusterRules = mapRules(
        { kind: 'cluster', path: '/cluster/firewall', label: 'cluster' },
        await get('/cluster/firewall/rules', records),
        groups,
      );
      const firewall = [...clusterRules, ...scoped.flatMap(({ rules }) => rules)];
      const drops = scoped.reduce((sum, { drops }) => sum + drops, 0);
      return {
        network: { firewall, blocked: drops ? [{ kind: 'Hypervisor firewall', count: drops }] : [] },
        items: `${firewall.length} rules`,
      };
    },
  };
}
