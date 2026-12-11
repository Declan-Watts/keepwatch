/** Findings from the network model: doors opened by UPnP, public sites without a login, and spikes in blocked traffic. */
import type { Finding, NetworkView } from '@keepwatch/shared';

/** Blocked attempts per kind on a typical day (e.g. the 7-day median), to tell a spike from the usual noise. */
export type BlockedBaseline = Record<string, number>;

const SPIKE_FACTOR = 3;
const SPIKE_MIN = 100;

export function networkFindings(view: NetworkView, baseline: BlockedBaseline = {}): Finding[] {
  const findings: Finding[] = [];
  const add = (id: string, title: string, basedOn: string[], hostId?: string, linkId?: string) =>
    findings.push({
      id: `network:${id}`,
      severity: 'warn',
      title,
      hostId,
      source: 'rule',
      basedOn,
      link: { page: 'network', id: linkId },
    });
  // One finding per device that opened doors through UPnP, not one per port.
  const upnp = new Map<string, typeof view.forwards>();
  for (const f of view.forwards) {
    if (f.source !== 'upnp') continue;
    const key = f.targetHostId ?? f.targetIp ?? 'unknown';
    upnp.set(key, [...(upnp.get(key) ?? []), f]);
  }
  const label = (ref: string) => view.nodes.find((n) => n.id === ref)?.label ?? ref;
  for (const [target, doors] of upnp) {
    const [first] = doors;
    if (!first) continue;
    const ports = doors.map((f) => f.externalPort).sort((a, b) => a - b);
    add(
      `upnp:${target}`,
      doors.length === 1 ? `UPnP opened port ${first.externalPort}` : `UPnP opened ${doors.length} ports`,
      [label(target), ports.join(', '), `Added by ${first.addedBy ?? 'UPnP'}`],
      first.targetHostId,
      first.id,
    );
  }
  for (const f of view.forwards) {
    const door = `${f.externalPort}/${f.protocol}`;
    const open = (f.vhosts ?? []).filter((v) => !v.login && !v.publicOk);
    for (const v of open) {
      add(
        `nologin:${f.id}:${v.host}`,
        `${v.host} public, no login`,
        [door, `${v.host} → ${v.upstream}`],
        f.targetHostId,
        f.id,
      );
    }
    if (!f.vhosts?.length && f.auth === 'none') {
      add(
        `nologin:${f.id}`,
        `Port ${f.externalPort} open, no login`,
        [door, f.service ?? 'No login seen'],
        f.targetHostId,
        f.id,
      );
    }
  }
  for (const { kind, count } of view.traffic.blocked) {
    const usual = baseline[kind];
    if (usual === undefined || count < SPIKE_MIN || count < usual * SPIKE_FACTOR) continue;
    add(`blocked:${kind}`, `${kind} spiking`, [`${count} blocked in 24 h`, `Usually about ${Math.round(usual)}`]);
  }
  return findings;
}
