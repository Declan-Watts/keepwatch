/** Daily software checks. A scanner result contains package metadata only. */
export type Risk = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export interface PackageRisk {
  name: string;
  installed: string;
  fixed?: string;
  severity: Risk;
  /** Countable vulnerability ids, such as CVEs. */
  advisories: string[];
  /** Related advisory groups (Arch AVG ids). Linked for context, never counted. */
  references?: string[];
  /** Newly reported advisories, severity changes or new fixes since the previous usable scan. */
  changed?: string[];
}

export interface PackageUpdate {
  name: string;
  installed: string;
  candidate: string;
  security: boolean;
}

export interface ScanTarget {
  kind: 'host' | 'image' | 'app';
  /** For images, the immutable Docker image ID. */
  id: string;
  label: string;
  containers?: string[];
  checkedAt?: string;
  packages: number;
  /** Host release or the OS package family identified inside this image. */
  os?: string;
  eol?: boolean;
  /** When set, any retained results are from a previous check. */
  error?: string;
  risks: PackageRisk[];
}

/** Host hardening (Lynis, Docker Bench) and network exposure (nmap, Nuclei) checks. */
export type AuditTool = 'lynis' | 'docker-bench' | 'nmap' | 'nuclei';

export interface AuditCheck {
  /** Stable per tool, for example a Lynis test ID or `tcp/5432@192.0.2.10`. */
  id: string;
  title: string;
  severity: Risk;
  detail?: string;
  /** New since the previous successful check. */
  changed?: boolean;
}

export interface AuditSource {
  tool: AuditTool;
  checkedAt?: string;
  /** When set, any retained checks are from a previous run. */
  error?: string;
  /** Lynis hardening index, 0 to 100. */
  score?: number;
  checks: AuditCheck[];
}

export interface SecurityScan {
  hostId: string;
  attemptedAt: string;
  os?: string;
  kernel?: string;
  /** Installed kernel referenced by /boot/vmlinuz, when available. */
  bootKernel?: string;
  docker?: string;
  reboot?: boolean;
  /** Source of host package updates. Older reports omit it and used APT. */
  packageManager?: 'apt' | 'pacman';
  databaseAt?: string;
  updatesAt?: string;
  updates: PackageUpdate[];
  targets: ScanTarget[];
  audits?: AuditSource[];
  warnings: string[];
}

/** Older results have no per-target OS. Only a successful check in this scan can use its host release. */
export function scanTargetOs(scan: SecurityScan, target: ScanTarget) {
  if (target.os) return target.os;
  if (target.kind === 'host' && !target.error && target.checkedAt === scan.attemptedAt) return scan.os;
  return undefined;
}

export interface SecurityView {
  enabled: boolean;
  running: boolean;
  intervalSeconds: number;
  nextRunAt?: string;
  /** Hosts explicitly included in the scan, including those still awaiting their first run. */
  hosts: { hostId: string; scan?: SecurityScan }[];
}
