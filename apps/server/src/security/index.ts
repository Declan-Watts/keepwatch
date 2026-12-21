import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { CollectorStatus, Finding, HostSummary, SecurityScan, SecurityView } from '@keepwatch/shared';
import type { Collector, CollectorContext } from '../collectors/types';
import { DAY } from '../time';
import { runAudits } from './audits';
import type { ScanHost } from './config';
import { incomplete, markAuditChanges, markChanges, scanFindings } from './findings';
import { runner } from './runner';
import { scanHost } from './scan';

const dayMs = DAY * 1000;
const key = (host: ScanHost) => createHash('sha256').update(JSON.stringify(host)).digest('hex');
type Saved = { scan: SecurityScan; revision: string; auditRevision: string; findings: Finding[] };
/** Audits get their own budget so a slow package scan cannot starve them, inside a cap that keeps a run under a day. */
const auditBudget = 2 * 3600_000;
const runBudget = 22 * 3600_000;

/** Separate from metrics so normal snapshots and agent heartbeats never serialize the package lists. */
export class SecurityChecks implements Collector {
  readonly id = 'security';
  readonly kind = 'security';
  readonly name = 'Daily security scan';
  readonly intervalSeconds = DAY;
  private readonly db: Database;
  private readonly saved = new Map<string, Saved>();

  constructor(
    private readonly hosts: ScanHost[],
    dataDir: string,
    memory: boolean,
    private readonly runFor = runner,
    private readonly dailyDeadline = () => AbortSignal.timeout(runBudget),
  ) {
    this.db = new Database(memory ? ':memory:' : join(dataDir, 'security.db'), { strict: true });
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS latest (host TEXT PRIMARY KEY, config TEXT, revision TEXT, report TEXT)`);
    const columns = this.db.query<{ name: string }, []>('PRAGMA table_info(latest)').all();
    if (!columns.some((c) => c.name === 'audit_revision'))
      this.db.exec('ALTER TABLE latest ADD COLUMN audit_revision TEXT');
    for (const host of hosts) {
      const row = this.db
        .query<{ revision: string; audit_revision: string | null; report: string }, [string, string]>(
          'SELECT revision, audit_revision, report FROM latest WHERE host=? AND config=?',
        )
        .get(host.host_id, key(host));
      if (!row) continue;
      const scan = JSON.parse(row.report) as SecurityScan;
      const auditRevision = row.audit_revision ?? row.revision;
      this.saved.set(host.host_id, {
        scan,
        revision: row.revision,
        auditRevision,
        findings: scanFindings(scan, row.revision, auditRevision),
      });
    }
  }

  close() {
    this.db.close();
  }

  nextRunAt() {
    if (this.saved.size !== this.hosts.length) return 0;
    return Math.min(...[...this.saved.values()].map(({ scan }) => Date.parse(scan.attemptedAt))) + dayMs;
  }

  view(running: boolean): SecurityView {
    const next = this.nextRunAt();
    return {
      running,
      enabled: true,
      intervalSeconds: DAY,
      nextRunAt: next ? new Date(next).toISOString() : undefined,
      hosts: this.hosts.map(({ host_id }) => ({ hostId: host_id, scan: this.saved.get(host_id)?.scan })),
    };
  }

  findings(hosts: HostSummary[], now: Date): Finding[] {
    return [...this.saved.values()].flatMap(({ scan, findings }) => {
      const { hostId } = scan;
      const name = hosts.find((h) => h.id === hostId)?.name ?? hostId;
      const rows = findings.map((f) => ({ ...f, title: `${name} · ${f.title}` }));
      if (now.getTime() - Date.parse(scan.attemptedAt) > dayMs + 3600_000)
        rows.push({
          id: `security:${encodeURIComponent(hostId)}:overdue`,
          title: `${name} · Security scan overdue`,
          severity: 'warn',
          source: 'rule',
          hostId,
          link: { page: 'security', id: hostId },
          basedOn: [`Last attempt ${scan.attemptedAt}`],
        });
      return rows;
    });
  }

  private summary() {
    const scans = [...this.saved.values()].map((item) => item.scan);
    const gaps = scans.filter(incomplete).length;
    return {
      items: `${scans.length} of ${this.hosts.length} hosts checked`,
      warning: gaps ? `Incomplete checks on ${gaps} of ${this.hosts.length} hosts. See Security.` : undefined,
    };
  }

  status(): CollectorStatus {
    const { items, warning } = this.summary();
    const due = this.nextRunAt();
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      intervalSeconds: DAY,
      items,
      error: warning,
      lastRunAt: due ? new Date(due - dayMs).toISOString() : undefined,
      status: !due || warning ? 'warn' : 'ok',
    };
  }

  async run({ signal, now }: CollectorContext) {
    const started = Date.now();
    const daily = this.dailyDeadline();
    const budget = Math.min(2 * 3600_000, Math.floor((20 * 3600_000) / this.hosts.length));
    for (const [index, host] of this.hosts.entries()) {
      signal.throwIfAborted();
      const previous = this.saved.get(host.host_id);
      const at = index === 0 ? now : new Date(now.getTime() + (Date.now() - started));
      const deadline = AbortSignal.any([signal, daily, AbortSignal.timeout(budget)]);
      const result = deadline.aborted
        ? undefined
        : await scanHost(host, this.runFor(host, deadline), at, previous?.scan);
      signal.throwIfAborted();
      const scan: SecurityScan = result ?? {
        ...previous?.scan,
        hostId: host.host_id,
        attemptedAt: at.toISOString(),
        targets: previous?.scan.targets ?? [],
        warnings: [],
        updates: previous?.scan.updates ?? [],
      };
      if (deadline.aborted) {
        const reason = daily.aborted ? 'Daily security scan time limit reached' : 'Package check time limit reached';
        scan.warnings = [reason];
        scan.targets = scan.targets.map((target) => (!result || target.error ? { ...target, error: reason } : target));
      }
      if (host.audit) {
        const checks = AbortSignal.any([signal, daily, AbortSignal.timeout(auditBudget)]);
        scan.audits = await runAudits(
          { ...host.audit, docker: host.docker, signal: checks },
          this.runFor(host, checks),
          this.runFor({ ...host, ssh: undefined }, checks),
          scan.attemptedAt,
          previous?.scan.audits,
        );
      }
      signal.throwIfAborted();
      const revision = !previous || markChanges(scan, previous.scan) ? scan.attemptedAt : previous.revision;
      const auditRevision =
        !previous || markAuditChanges(scan, previous.scan) ? scan.attemptedAt : previous.auditRevision;
      this.db
        .query('INSERT OR REPLACE INTO latest (host, config, revision, report, audit_revision) VALUES (?, ?, ?, ?, ?)')
        .run(host.host_id, key(host), revision, JSON.stringify(scan), auditRevision);
      this.saved.set(host.host_id, {
        scan,
        revision,
        auditRevision,
        findings: scanFindings(scan, revision, auditRevision),
      });
    }
    return this.summary();
  }
}
