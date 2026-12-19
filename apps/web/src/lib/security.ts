import type { Risk, SecurityScan } from '@keepwatch/shared';

const priorities: Risk[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

export function packageRows(scan: SecurityScan) {
  return scan.targets
    .flatMap((target) => target.risks.map((risk) => ({ target, risk })))
    .sort(
      (a, b) =>
        Number(!a.risk.fixed) - Number(!b.risk.fixed) ||
        priorities.indexOf(a.risk.severity) - priorities.indexOf(b.risk.severity) ||
        a.risk.name.localeCompare(b.risk.name),
    );
}

export function coverageWarnings(scan: SecurityScan, now = Date.now()) {
  return [
    ...(now - Date.parse(scan.attemptedAt) > 25 * 3600_000 ? ['Daily scan overdue. Showing the last report.'] : []),
    ...scan.warnings,
    ...scan.targets.flatMap((t) => [
      ...(t.error ? [`${t.label} · ${t.error}${t.checkedAt ? '. Showing earlier results.' : ''}`] : []),
      ...(t.eol
        ? [
            `${t.label} · Support ended for ${t.os ?? (t.kind === 'host' ? scan.os : undefined) ?? 'an unidentified OS'}.`,
          ]
        : []),
    ]),
  ];
}
