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
  for (const f of view.forwards) {
    const door = `${f.externalPort}/${f.protocol}`;
    if (f.source === 'upnp') {
      add(
        `upnp:${f.id}`,
        `UPnP opened port ${f.externalPort}`,
        [door, `Added by ${f.addedBy ?? 'UPnP'}`],
        f.targetHostId,
        f.id,
      );
    }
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
