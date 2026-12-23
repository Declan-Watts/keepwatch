import type { AuditTool, Finding, PackageRisk, Risk, ScanTarget, SecurityScan, Severity } from '@keepwatch/shared';
import { scanTargetOs } from '@keepwatch/shared';

export const toolName: Record<AuditTool, string> = {
  lynis: 'Lynis',
  'docker-bench': 'Docker Bench',
  nmap: 'Open ports',
  nuclei: 'Web check',
};

export function incomplete(scan: SecurityScan) {
  return (
    scan.warnings.length > 0 ||
    scan.targets.some((target) => target.error) ||
    !!scan.audits?.some((source) => source.error)
  );
}

const alertKey = (t: ScanTarget, r: PackageRisk, id: string) =>
  [t.kind, t.label, r.name, r.severity, id, r.fixed].join('\0');

/** Mark new evidence even if other issues keep the same host finding open. */
export function markChanges(scan: SecurityScan, previous: SecurityScan) {
  const known = new Set<string>();
  for (const t of previous.targets)
    for (const r of t.risks) for (const id of r.advisories) known.add(alertKey(t, r, id));

  const security = previous.updates.filter((u) => u.security);
  let notify = scan.updates.some(
    (u) => u.security && !security.some((p) => p.name === u.name && p.candidate === u.candidate),
  );
  for (const target of scan.targets) {
    if (target.error) continue;
    for (const risk of target.risks) {
      const changed = risk.advisories.filter((id) => !known.has(alertKey(target, risk, id)));
      if (!changed.length) continue;
      risk.changed = changed;
      if (risk.severity === 'HIGH' || risk.severity === 'CRITICAL' || risk.fixed) notify = true;
    }
  }
  return notify;
}

const risks: Risk[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

/** New or more severe hardening results since the last successful run of each tool. Failed runs keep that baseline. */
export function markAuditChanges(scan: SecurityScan, previous: SecurityScan) {
  let notify = false;
  for (const source of scan.audits ?? []) {
    const last = previous.audits?.find((s) => s.tool === source.tool);
    if (source.error) continue;
    // First success: no baseline to mark against, but serious results still notify.
    if (!last?.checkedAt) {
      if (source.checks.some((c) => c.severity === 'HIGH' || c.severity === 'CRITICAL')) notify = true;
      continue;
    }
    const seen = new Map(last.checks.map((c) => [c.id, risks.indexOf(c.severity)]));
    for (const check of source.checks) {
      const before = seen.get(check.id);
      if (before !== undefined && risks.indexOf(check.severity) >= before) continue;
      check.changed = true;
      if (check.severity === 'HIGH' || check.severity === 'CRITICAL') notify = true;
    }
  }
  return notify;
}

/** Build this once per scan. The normal snapshot loop must not repeatedly walk the advisory inventory. */
export function scanFindings(scan: SecurityScan, revision: string, auditRevision = revision) {
  const { hostId } = scan;
  const findings: Finding[] = [];
  const add = (suffix: string, severity: Severity, title: string, basedOn: string[]) =>
    findings.push({
      id: `security:${encodeURIComponent(hostId)}:${suffix}`,
      hostId,
      notificationRevision: suffix === 'advisories' ? revision : suffix === 'hardening' ? auditRevision : undefined,
      title,
      severity,
      basedOn,
      source: 'rule',
      link: { page: 'security', id: hostId },
    });
  const errors = [
    ...scan.targets.filter((t) => t.error).map((t) => `${t.label} · ${t.error}`),
    ...(scan.audits ?? []).filter((s) => s.error).map((s) => `${toolName[s.tool]} · ${s.error}`),
  ];
  if (incomplete(scan)) add('coverage', 'warn', 'Security scan incomplete', [...scan.warnings, ...errors.slice(0, 3)]);
  const eol = scan.targets.filter((t) => t.eol);
  if (eol.length) {
    const os = (t: ScanTarget) => scanTargetOs(scan, t) ?? 'OS not reported';
    const names = [...new Set(eol.map(os))];
    const scope = eol.every((t) => t.kind === 'image') ? ' in container images' : '';
    const label = names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
    add(
      'eol',
      'warn',
      `Support ended${scope} · ${label}`,
      eol.slice(0, 3).map((t) => `${os(t)} · ${t.kind} · ${t.label}`),
    );
  }
  if (scan.reboot)
    add('reboot', 'warn', 'Reboot required after updates', [
      scan.os ?? hostId,
      scan.kernel ? `Running kernel ${scan.kernel}` : 'Last reported reboot still unconfirmed',
      ...(scan.bootKernel && scan.bootKernel !== scan.kernel ? [`Installed kernel in /boot · ${scan.bootKernel}`] : []),
    ]);

  const critical = new Set<string>();
  const high = new Set<string>();
  const fixes = new Set<string>();
  let example = '';
  let priority = -1;
  for (const target of scan.targets) {
    for (const r of target.risks) {
      const score = r.severity === 'CRITICAL' ? 3 : r.severity === 'HIGH' ? 2 : 1;
      const rank = score + (r.fixed ? 3 : 0) + (r.changed?.length && !target.error ? 6 : 0);
      if (rank > priority) {
        priority = rank;
        example = `${target.label} · ${r.name} ${r.installed}${r.fixed ? ` → ${r.fixed}` : ''} · ${r.changed?.[0] ?? r.advisories[0]}`;
      }
      for (const id of r.advisories) {
        if (score === 3) critical.add(id);
        if (score === 2) high.add(id);
        if (r.fixed) fixes.add(id);
      }
    }
  }
  for (const id of critical) high.delete(id);
  const security = scan.updates.filter((u) => u.security);
  if (critical.size || high.size || fixes.size || security.length) {
    add(
      'advisories',
      critical.size ? 'crit' : 'warn',
      critical.size ? 'Critical package advisories' : 'Package security issues',
      [
        `${critical.size} critical · ${high.size} high · ${fixes.size} with published fixes`,
        example,
        security.length
          ? `${security.length} ${scan.packageManager === 'pacman' ? 'pacman' : 'APT'} security updates`
          : '',
      ].filter(Boolean),
    );
  }
  // Lynis warnings and Nuclei matches (confirmed exposures) count from medium. Other tools from high.
  const fromMedium = new Set<AuditTool>(['lynis', 'nuclei']);
  const serious = (scan.audits ?? []).flatMap((source) =>
    source.checks
      .filter(
        (c) =>
          c.severity === 'CRITICAL' ||
          c.severity === 'HIGH' ||
          (fromMedium.has(source.tool) && c.severity === 'MEDIUM'),
      )
      .map((check) => ({ source, check })),
  );
  if (serious.length) {
    const lynis = scan.audits?.find((s) => s.tool === 'lynis')?.score;
    add(
      'hardening',
      serious.some(({ check }) => check.severity === 'CRITICAL') ? 'crit' : 'warn',
      'Hardening and exposure issues',
      [
        `${serious.length} ${serious.length === 1 ? 'issue' : 'issues'} to review`,
        ...serious.slice(0, 2).map(({ source, check }) => `${toolName[source.tool]} · ${check.title}`),
        lynis === undefined ? '' : `Lynis hardening index ${lynis}/100`,
      ].filter(Boolean),
    );
  }
  if (scan.updates.length > security.length)
    add('updates', 'info', 'Package updates available', [
      `${scan.updates.length - security.length} other updates`,
      ...scan.updates
        .filter((u) => !u.security)
        .slice(0, 2)
        .map((u) => `${u.name} ${u.installed} → ${u.candidate}`),
    ]);
  return findings;
}
