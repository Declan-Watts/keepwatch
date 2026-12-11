/**
 * NAS findings from Synology host details. Volume redundancy and fullness come from `ruleFindings` (it covers every
 * host with `volumes`); this adds what only the NAS collector knows: failing disks, bad sectors and Hyper Backup runs.
 */
import type { Finding, HostDetail } from '@keepwatch/shared';
import { HYPER_BACKUP_FAILED } from './collectors/synology';

/** Earlier bad-sector count for a disk (e.g. a week ago from the `badSectors:<diskId>` metric), when known. */
export type BadSectorBaseline = (hostId: string, diskId: string) => number | undefined;

export function nasFindings(details: HostDetail[], baseline?: BadSectorBaseline): Finding[] {
  const findings: Finding[] = [];
  for (const host of details) {
    if (host.kind !== 'nas') continue;
    const add = (rule: string, severity: Finding['severity'], title: string, basedOn: string[], backup?: string) =>
      findings.push({
        id: `${host.id}:${rule}`,
        severity,
        title,
        hostId: host.id,
        source: 'rule',
        basedOn,
        link: backup ? { page: 'backups', id: backup } : { page: 'host', id: host.id },
      });

    for (const disk of host.disks ?? []) {
      if (disk.empty) continue;
      const name = disk.slot ?? disk.id;
      const bad = disk.badSectors ?? 0;
      const before = baseline?.(host.id, disk.id);
      if (disk.status === 'crit') {
        add(`disk-failing:${disk.id}`, 'crit', `${name} failing`, [host.name, `${name} health critical`]);
      } else if (before !== undefined && bad > before) {
        add(`bad-sectors:${disk.id}`, 'crit', `${name} bad sectors rising`, [
          host.name,
          `${name} bad sectors ${before} → ${bad}`,
        ]);
      } else if (bad > 0) {
        add(`bad-sectors:${disk.id}`, 'warn', `${name} has bad sectors`, [host.name, `${name} ${bad} bad sectors`]);
      }
    }

    for (const item of host.backups ?? []) {
      if (item.group !== 'Hyper Backup' || item.note !== HYPER_BACKUP_FAILED) continue;
      add(
        `hyper-backup:${item.id}`,
        'warn',
        `${item.name} backup failed`,
        [item.name, item.lastGood ? `Last good ${item.lastGood.slice(0, 10)}` : 'No successful run recorded'],
        item.id,
      );
    }
  }
  return findings;
}
