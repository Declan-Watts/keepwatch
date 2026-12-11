import type { BackupItem, Drift, Finding, HostDetail, Monitor, Series, Status, Usage } from '@keepwatch/shared';
import { DAY } from './time';

export function usagePct(usage: Usage | undefined) {
  if (usage && usage.total > 0) return percent((usage.used / usage.total) * 100);
}

export function percent(value: number) {
  return Math.max(0, Math.min(100, value));
}

export function diskStatus(pct: number | undefined): Status {
  if (pct === undefined) return 'unknown';
  if (pct > 95) return 'crit';
  if (pct > 90) return 'warn';
  return 'ok';
}

export function ruleFindings(hosts: HostDetail[], monitors: Monitor[], backups: BackupItem[]) {
  const findings: Finding[] = [];
  for (const host of hosts) {
    const link = { page: 'host' as const, id: host.id };
    const add = (rule: string, severity: Finding['severity'], title: string, basedOn: string[]) => {
      findings.push({ id: `${host.id}:${rule}`, severity, title, hostId: host.id, source: 'rule', basedOn, link });
    };
    if (host.status === 'down')
      add('down', 'crit', `${host.name} down`, [host.name, host.reason ?? 'Host reported offline']);
    const filesystems = [
      { id: 'disk', name: 'Disk', usage: host.disk },
      ...(host.pools ?? []),
      ...(host.volumes ?? []),
    ];
    for (const { id, name, usage } of filesystems) {
      const pct = usagePct(usage);
      const status = diskStatus(pct);
      if (pct !== undefined && (status === 'warn' || status === 'crit')) {
        const label = id === 'disk' ? `${host.name} disk` : `${host.name} / ${name}`;
        add(`disk:${id}`, status, `${label} ${Math.round(pct)}% full`, [host.name, `${name} ${pct.toFixed(1)}% used`]);
      }
    }
    if (host.pending?.length)
      add(
        'pending',
        'warn',
        `${host.name} changes pending`,
        host.pending.map(({ label }) => label),
      );
    for (const volume of host.volumes ?? []) {
      if (!volume.redundancy)
        add(`redundancy:${volume.id}`, 'warn', `${volume.name} lacks redundancy`, [
          volume.name,
          volume.layout ?? 'Volume has no redundancy',
        ]);
    }
  }
  for (const monitor of monitors) {
    if (monitor.status !== 'down') continue;
    findings.push({
      id: `check:${monitor.id}:down`,
      severity: 'crit',
      title: `${monitor.name} down`,
      hostId: monitor.hostId,
      source: 'rule',
      basedOn: [monitor.name, `${monitor.kind.toUpperCase()} check failed`],
      link: { page: 'monitors', id: monitor.id },
    });
  }
  for (const backup of backups) {
    const add = (suffix: string, title: string, evidence: string) =>
      findings.push({
        id: `backup:${backup.id}:${suffix}`,
        severity: 'warn',
        title,
        hostId: backup.hostId,
        source: 'rule',
        basedOn: [backup.name, evidence],
        link: { page: 'backups', id: backup.id },
      });
    if (!backup.lastGood && !backup.cloud && backup.localCopies.length === 0 && backup.status !== 'unknown') {
      add('missing', `${backup.name} never backed up`, 'No successful backup recorded');
    }
    if (backup.noRedundancy) add('redundancy', `${backup.name} backup lacks redundancy`, 'Storage has no redundancy');
  }
  return findings;
}

export function linearDrift(
  hostId: string,
  key: string,
  metric: string,
  unit: string,
  series: Series,
  threshold?: number,
): Drift | undefined {
  const points = series.values.flatMap((value, i) =>
    value === null ? [] : [{ x: (i * series.stepSeconds) / DAY, y: value }],
  );
  const last = points.at(-1);
  if (!last || points.length < 3) return undefined;
  const xMean = points.reduce((sum, { x }) => sum + x, 0) / points.length;
  const yMean = points.reduce((sum, { y }) => sum + y, 0) / points.length;
  const covariance = points.reduce((sum, { x, y }) => sum + (x - xMean) * (y - yMean), 0);
  const variance = points.reduce((sum, { x }) => sum + (x - xMean) ** 2, 0);
  const slope = covariance / variance;
  if (!Number.isFinite(slope) || Math.abs(slope) < 0.01) return undefined;
  const fittedToday = yMean + slope * (((series.values.length - 1) * series.stepSeconds) / DAY - xMean);
  const etaDays =
    threshold !== undefined && slope > 0
      ? last.y >= threshold
        ? 0
        : Math.max(0, (threshold - fittedToday) / slope)
      : undefined;
  return {
    id: `${hostId}:${key}`,
    hostId,
    metric,
    unit,
    direction: slope > 0 ? 'worse' : 'better',
    now: last.y,
    series,
    etaDays,
    threshold,
    label: `${slope > 0 ? '+' : ''}${slope.toFixed(2)}${unit} per day`,
  };
}
