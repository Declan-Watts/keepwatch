import type { AuditTool, Risk, SecurityScan } from '@keepwatch/shared';
import { scanTargetOs } from '@keepwatch/shared';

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

export const toolNames: Record<AuditTool, string> = {
  lynis: 'Lynis',
  'docker-bench': 'Docker Bench',
  nmap: 'Open ports',
  nuclei: 'Web check',
};

export function auditRows(scan: SecurityScan) {
  return (scan.audits ?? [])
    .flatMap((source) => source.checks.map((check) => ({ source, check })))
    .sort(
      (a, b) =>
        priorities.indexOf(a.check.severity) - priorities.indexOf(b.check.severity) ||
        Number(!a.check.changed) - Number(!b.check.changed) ||
        a.check.title.localeCompare(b.check.title),
    );
}

export function coverageWarnings(scan: SecurityScan, now = Date.now()) {
  return [
    ...(now - Date.parse(scan.attemptedAt) > 25 * 3600_000 ? ['Daily scan overdue. Showing the last report.'] : []),
    ...scan.warnings,
    ...scan.targets.flatMap((t) => [
      ...(t.error ? [`${t.label} · ${t.error}${t.checkedAt ? '. Showing earlier results.' : ''}`] : []),
      ...(t.eol ? [`${t.label} · Support ended for ${scanTargetOs(scan, t) ?? 'an unidentified OS'}.`] : []),
    ]),
    ...(scan.audits ?? []).flatMap((s) =>
      s.error ? [`${toolNames[s.tool]} · ${s.error}${s.checkedAt ? ' Showing earlier results.' : ''}`] : [],
    ),
  ];
}
