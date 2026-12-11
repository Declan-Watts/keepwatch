/** SQLite store for action runs, approvals and the `kw-` snapshots Keepwatch made. Owner: Builder G. */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionRun, Approval } from '@keepwatch/shared';

const KEEP = 500;

const migrations = [
  `
    CREATE TABLE runs (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, host_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL
    );
    CREATE INDEX runs_created ON runs (created_at);
    CREATE TABLE approvals (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX approvals_created ON approvals (created_at);
    CREATE TABLE snapshots (
      host_id TEXT NOT NULL, name TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (host_id, name)
    ) WITHOUT ROWID;
  `,
];

export interface SnapshotRow {
  hostId: string;
  name: string;
  expiresAt: string;
}

export class ActionStore {
  private readonly db: Database;
  private closed = false;

  constructor(dataDir: string, memory = false) {
    if (!memory) mkdirSync(dataDir, { recursive: true });
    this.db = new Database(memory ? ':memory:' : join(dataDir, 'actions.db'), { strict: true });
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db
      .transaction(() => {
        const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
        if (version > migrations.length) throw new Error('Keepwatch actions database was created by a newer version');
        for (const [index, sql] of migrations.entries()) {
          if (index < version) continue;
          this.db.exec(sql);
          this.db.exec(`PRAGMA user_version = ${index + 1}`);
        }
      })
      .immediate();
  }

  /** Runs and approvals left mid-flight by a restart can't continue: their steps lived in memory. */
  recover(now: string) {
    for (const run of this.runs(KEEP).filter((r) => r.status === 'running' || r.status === 'awaiting-approval')) {
      this.saveRun({
        ...run,
        status: run.status === 'running' ? 'failed' : 'cancelled',
        finishedAt: now,
        result: run.status === 'running' ? 'Interrupted by restart' : 'Expired on restart',
      });
    }
    for (const approval of this.approvals(KEEP).filter((a) => a.status === 'pending')) {
      this.saveApproval({ ...approval, status: 'expired' });
    }
  }

  saveRun(run: ActionRun) {
    if (this.closed) return;
    this.db.transaction(() => {
      this.db
        .query('INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?, ?)')
        .run(run.id, run.createdAt, run.hostId, run.status, JSON.stringify(run));
      this.db
        .query('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY created_at DESC LIMIT ?)')
        .run(KEEP);
    })();
  }

  run(id: string): ActionRun | undefined {
    if (this.closed) return;
    const row = this.db.query<{ json: string }, [string]>('SELECT json FROM runs WHERE id = ?').get(id);
    return row ? (JSON.parse(row.json) as ActionRun) : undefined;
  }

  runs(limit = 50): ActionRun[] {
    if (this.closed) return [];
    return this.db
      .query<{ json: string }, [number]>('SELECT json FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit)
      .map((row) => JSON.parse(row.json) as ActionRun);
  }

  saveApproval(approval: Approval) {
    if (this.closed) return;
    this.db.transaction(() => {
      this.db
        .query('INSERT OR REPLACE INTO approvals VALUES (?, ?, ?, ?)')
        .run(approval.id, approval.requestedBy.at, approval.status, JSON.stringify(approval));
      this.db
        .query('DELETE FROM approvals WHERE id NOT IN (SELECT id FROM approvals ORDER BY created_at DESC LIMIT ?)')
        .run(KEEP);
    })();
  }

  approval(id: string): Approval | undefined {
    if (this.closed) return;
    const row = this.db.query<{ json: string }, [string]>('SELECT json FROM approvals WHERE id = ?').get(id);
    return row ? (JSON.parse(row.json) as Approval) : undefined;
  }

  approvals(limit = 50): Approval[] {
    if (this.closed) return [];
    return this.db
      .query<{ json: string }, [number]>('SELECT json FROM approvals ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit)
      .map((row) => JSON.parse(row.json) as Approval);
  }

  addSnapshot(row: SnapshotRow) {
    if (this.closed) return;
    this.db.query('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)').run(row.hostId, row.name, row.expiresAt);
  }

  /** Only for snapshots already recorded: the owner's manual snapshots are never added here. */
  setSnapshotExpiry(hostId: string, name: string, expiresAt: string) {
    if (this.closed) return;
    this.db.query('UPDATE snapshots SET expires_at = ? WHERE host_id = ? AND name = ?').run(expiresAt, hostId, name);
  }

  expiredSnapshots(now: string): SnapshotRow[] {
    if (this.closed) return [];
    return this.db
      .query<SnapshotRow, [string]>(
        'SELECT host_id AS hostId, name, expires_at AS expiresAt FROM snapshots WHERE expires_at <= ?',
      )
      .all(now);
  }

  removeSnapshot(hostId: string, name: string) {
    if (this.closed) return;
    this.db.query('DELETE FROM snapshots WHERE host_id = ? AND name = ?').run(hostId, name);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
