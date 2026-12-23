/**
 * Cloud backup (phase 3): rclone on a runner guest copies each enabled backup item's source folder into Keepwatch's
 * own remote prefix (`<remote>/<item folder>`). Owner: Builder P.
 *
 * This file holds the config block, the item switches and run history (`cloud.db`), and the daily schedule. The
 * `cloud-backup` runbook (actions/runbooks/cloud.ts) does the work through the action engine, so every sync is a plan
 * the owner approved: their own click, or enabling the item, which pre-approves its scheduled runs. Turning an item
 * off only stops future syncs; Keepwatch never deletes or purges anything remote.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionPlan, ActionRun, BackupJob, BackupsView } from '@keepwatch/shared';
import { z } from 'zod';
import type { PlanInput } from './actions/engine';
import { ActionError } from './actions/types';
import { calendarDay } from './time';

/* ------------------------------------------------------------------------------------------------ config */

const segment = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** `name:path` with a non-empty path, so syncs never land in the remote's root. */
const remote = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_-]*:[^:]+$/)
  .refine((value) => (value.split(':')[1] ?? '').split('/').every((part) => segment.test(part) && part !== '..'), {
    message: 'Expected remote:path with a folder Keepwatch owns',
  });
/** An absolute folder on the runner, no `.`/`..` parts, not `/` itself. */
const source = z
  .string()
  .regex(/^\/[^\0\n\r]+$/)
  .refine((value) => value.split('/').every((part, index) => index === 0 || (part !== '.' && part !== '..')), {
    message: 'Expected an absolute folder',
  });

/** Folder under the remote prefix for one backup item ("backup:pve:qemu:101" → "backup-pve-qemu-101"). */
export function itemFolder(id: string) {
  return id
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '');
}

/**
 * `cloud_backup` in keepwatch.yaml. Lead wiring: `cloud_backup: cloudBackupSchema.prefault({})` in config.ts.
 * `items` is the complete list of what can ever be synced: the runbook refuses any other item or source.
 */
export const cloudBackupSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Host id of a Proxmox QEMU guest with the guest agent and rclone installed ("pve:qemu:120"). */
    runner: z.string().min(1).optional(),
    remote: remote.default('gdrive:keepwatch'),
    items: z.array(z.object({ id: z.string().min(1), source })).default([]),
    /** Lab timezone. */
    schedule: z
      .string()
      .regex(/^daily ([01]\d|2[0-3]):[0-5]\d$/)
      .default('daily 02:00'),
    /** rclone `--bwlimit` ("20M"). */
    bandwidth: z
      .string()
      .regex(/^\d+(?:\.\d+)?[BKMGT]?$/)
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && !value.runner) ctx.addIssue({ code: 'custom', path: ['runner'], message: 'Pick a runner' });
    const folders = new Set<string>();
    for (const [index, item] of value.items.entries()) {
      const folder = itemFolder(item.id);
      if (!segment.test(folder) || folders.has(folder) || folder === '_removed') {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'id'], message: 'Duplicate or unusable item id' });
      }
      folders.add(folder);
    }
  });

export type CloudConfig = z.infer<typeof cloudBackupSchema>;
export type CloudItem = CloudConfig['items'][number];

/** Where an item's copy lives: always inside Keepwatch's prefix. */
export const destination = (config: CloudConfig, item: CloudItem) => `${config.remote}/${itemFolder(item.id)}`;

/** Where a sync moves files that are gone from the source: a sibling of the copy, inside Keepwatch's prefix. */
export const removedFolder = (config: CloudConfig, item: CloudItem) =>
  `${config.remote}/_removed/${itemFolder(item.id)}`;

/** The exact rclone argv. The dry run is the same sync plus `--dry-run`, so the preview matches what runs. */
export function syncArgv(config: CloudConfig, item: CloudItem, dryRun = false) {
  return [
    'rclone',
    'sync',
    item.source,
    destination(config, item),
    // Files gone from the source are moved aside on the remote, never deleted.
    '--backup-dir',
    removedFolder(config, item),
    '--fast-list',
    '--transfers',
    '4',
    ...(config.bandwidth ? ['--bwlimit', config.bandwidth] : []),
    ...(dryRun ? ['--dry-run'] : []),
    // rclone logs its final stats at INFO; NOTICE prints them without -v so we can read bytes.
    '--stats-one-line',
    '--stats-log-level',
    'NOTICE',
  ];
}

/* -------------------------------------------------------------------------------------- rclone output */

const UNITS: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
  PiB: 1024 ** 5,
};

/** "1.431 GiB" → bytes. */
export function rcloneBytes(text: string) {
  const match = /^(\d+(?:\.\d+)?)\s*(B|[KMGTP]iB)$/.exec(text.trim());
  const unit = match ? UNITS[match[2] ?? ''] : undefined;
  return match && unit ? Math.round(Number(match[1]) * unit) : undefined;
}

export interface SyncStats {
  /** Total bytes the sync copies (or would copy, in a dry run). */
  bytes?: number;
  /** Files copied/deleted, from dry-run lines. Unknown when the output was cut. */
  files?: number;
  deletes?: number;
}

/** Read rclone's `--stats-one-line` summary ("NOTICE:  1.431 MiB / 1.431 MiB, 100%, …") and dry-run lines. */
export function parseSync(output: string, truncated = false): SyncStats {
  const lines = output.split('\n');
  const stats = lines.map((line) => /NOTICE:\s+[\d.]+\s*\S+\s*\/\s*([\d.]+\s*\S+),/.exec(line)?.[1]).findLast(Boolean);
  const count = (what: string) =>
    truncated ? undefined : lines.filter((line) => line.includes(`Skipped ${what} as --dry-run is set`)).length;
  // With --backup-dir a file gone from the source is moved aside ("move"); older rclone may still log "delete".
  const removed = [count('delete'), count('move')];
  const deletes = removed.some((n) => n === undefined) ? undefined : removed.reduce((a = 0, b = 0) => a + b, 0);
  return { bytes: stats ? rcloneBytes(stats) : undefined, files: count('copy'), deletes };
}

/* ----------------------------------------------------------------------------------------------- store */

export interface CloudRun {
  item: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  bytes?: number;
  /** Short reason when it failed. */
  note?: string;
}

export interface CloudStatus {
  enabled: boolean;
  lastRun?: CloudRun;
  lastGood?: string;
}

/** What the scheduler and the toggle route need from the action engine (ActionEngine satisfies it). */
export interface CloudEngine {
  plan(input: PlanInput, createdBy?: 'owner' | 'assistant'): Promise<ActionPlan>;
  run(planId: string, requestedBy?: ActionRun['requestedBy']): Promise<ActionRun>;
  get(runId: string): ActionRun | undefined;
}

const KEEP = 500;
const TICK_MS = 60_000;

const migrations = [
  `
    CREATE TABLE items (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, changed_at TEXT NOT NULL, scheduled_day TEXT);
    CREATE TABLE runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
      ok INTEGER NOT NULL, bytes INTEGER, note TEXT
    );
    CREATE INDEX runs_item ON runs (item, id);
  `,
];

interface RunRow {
  item: string;
  started_at: string;
  finished_at: string;
  ok: number;
  bytes: number | null;
  note: string | null;
}

const fromRow = (row: RunRow): CloudRun => ({
  item: row.item,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  ok: row.ok === 1,
  bytes: row.bytes ?? undefined,
  note: row.note ?? undefined,
});

/** Minutes past midnight in the lab's timezone. */
function minuteOfDay(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return get('hour') * 60 + get('minute');
}

export interface CloudOptions {
  dataDir: string;
  memory?: boolean;
  timezone: string;
  now?: () => Date;
}

export class CloudBackup {
  private readonly db: Database;
  private readonly now: () => Date;
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  /** The scheduled run in flight: the next item waits for it (the runner runs one thing at a time). */
  private scheduledRun?: string;
  private closed = false;

  constructor(
    readonly config: CloudConfig,
    private readonly options: CloudOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    if (!options.memory) mkdirSync(options.dataDir, { recursive: true });
    this.db = new Database(options.memory ? ':memory:' : join(options.dataDir, 'cloud.db'), { strict: true });
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db
      .transaction(() => {
        const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
        if (version > migrations.length) throw new Error('Keepwatch cloud database was created by a newer version');
        for (const [index, sql] of migrations.entries()) {
          if (index < version) continue;
          this.db.exec(sql);
          this.db.exec(`PRAGMA user_version = ${index + 1}`);
        }
      })
      .immediate();
  }

  /** The configured item, or undefined: nothing outside `cloud_backup.items` is ever synced. */
  item(id: string): CloudItem | undefined {
    return this.config.items.find((item) => item.id === id);
  }

  enabled(id: string): boolean {
    if (this.closed || !this.item(id)) return false;
    return (
      this.db.query<{ enabled: number }, [string]>('SELECT enabled FROM items WHERE id = ?').get(id)?.enabled === 1
    );
  }

  setEnabled(id: string, enabled: boolean) {
    if (this.closed) return;
    if (!this.item(id)) throw new ActionError('Not a cloud backup item', 404);
    this.db
      .query(
        `INSERT INTO items (id, enabled, changed_at) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at`,
      )
      .run(id, enabled ? 1 : 0, this.now().toISOString());
  }

  record(run: CloudRun) {
    if (this.closed) return;
    this.db
      .query('INSERT INTO runs (item, started_at, finished_at, ok, bytes, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(run.item, run.startedAt, run.finishedAt, run.ok ? 1 : 0, run.bytes ?? null, run.note ?? null);
    // Each item's last success outlives the bounded history: it is the evidence that a copy was made.
    this.db
      .query(
        `DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT ?)
         AND id NOT IN (SELECT MAX(id) FROM runs WHERE ok = 1 GROUP BY item)`,
      )
      .run(KEEP);
  }

  /** Newest first. */
  runs(item?: string, limit = 50): CloudRun[] {
    if (this.closed) return [];
    const rows = item
      ? this.db
          .query<RunRow, [string, number]>('SELECT * FROM runs WHERE item = ? ORDER BY id DESC LIMIT ?')
          .all(item, limit)
      : this.db.query<RunRow, [number]>('SELECT * FROM runs ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map(fromRow);
  }

  status(id: string): CloudStatus {
    const good = this.closed
      ? undefined
      : this.db
          .query<{ finished_at: string }, [string]>(
            'SELECT finished_at FROM runs WHERE item = ? AND ok = 1 ORDER BY id DESC LIMIT 1',
          )
          .get(id);
    return { enabled: this.enabled(id), lastRun: this.runs(id, 1)[0], lastGood: good?.finished_at };
  }

  /** A sync switch controls future transfers. Only a successful sync or a collector can report a copy. */
  apply(view: BackupsView): BackupsView {
    const switches = new Map(
      this.closed
        ? []
        : this.db
            .query<{ id: string; enabled: number; changed_at: string }, []>('SELECT id, enabled, changed_at FROM items')
            .all()
            .map((row) => [row.id, { enabled: row.enabled === 1, changedAt: row.changed_at }] as const),
    );
    const lastGood = new Map<string, string>();
    if (!this.closed) {
      const successes = this.db.query<{ item: string; finished_at: string }, []>(
        'SELECT item, finished_at FROM runs WHERE id IN (SELECT MAX(id) FROM runs WHERE ok = 1 GROUP BY item)',
      );
      for (const row of successes.all()) lastGood.set(row.item, row.finished_at);
    }
    const jobs = this.runs(undefined, 50).map(
      (run, index): BackupJob => ({
        id: `cloud:${run.startedAt}:${index}`,
        time: run.startedAt,
        item: view.items.find((item) => item.id === run.item)?.name ?? run.item,
        destination: this.config.remote,
        sizeBytes: run.bytes,
        durationSeconds: Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000)),
        status: run.ok ? 'ok' : 'failed',
        note: run.note,
      }),
    );
    return {
      ...view,
      items: view.items.map((item) => {
        const ready = Boolean(this.config.enabled && this.config.runner && this.item(item.id));
        const sync = switches.get(item.id);
        const cloudSync = ready && sync?.enabled === true;
        const cloudLastGood = lastGood.get(item.id);
        // Stopping sync leaves the remote alone. We cannot verify that an old copy is still there, so turning sync
        // back on needs a fresh success. Both times are ISO UTC, so they compare as text.
        let cloud = item.cloud;
        if (cloudSync && cloudLastGood && cloudLastGood >= sync.changedAt) cloud = true;
        // A switch that is off with no success behind it (a failed first enable) is no evidence of a copy.
        else if (!cloud && (cloudSync || cloudLastGood)) cloud = null;
        return { ...item, cloud, cloudSync, cloudLastGood, ...(ready ? { cloudReady: true } : {}) };
      }),
      jobs: [...jobs, ...view.jobs],
    };
  }

  /**
   * The engine rule: a scheduled `run-now` for an item the owner enabled is pre-approved (enabling it was the
   * approval). Everything else a schedule asks for waits as an Approval.
   */
  preApproved(plan: ActionPlan): boolean {
    const { item, mode } = plan.params;
    return (
      plan.runbookId === 'cloud-backup' &&
      mode === 'run-now' &&
      plan.hostId === this.config.runner &&
      typeof item === 'string' &&
      this.enabled(item) &&
      !plan.blockers?.length
    );
  }

  /* ---------------------------------------------------------------------------------------- schedule */

  /** Check every minute; one scheduled run at a time. Lead wiring: live mode only. */
  start(engine: CloudEngine) {
    if (this.timer || !this.config.enabled) return;
    this.timer = setInterval(() => void this.tick(engine), TICK_MS);
    this.timer.unref?.();
  }

  /**
   * Past today's time, start the next enabled item that hasn't had its run today. A 409 (runner busy or not running)
   * is retried next minute; any other refusal is recorded and that item waits for tomorrow.
   */
  async tick(engine: CloudEngine) {
    const runner = this.config.runner;
    if (this.closed || this.ticking || !this.config.enabled || !runner) return;
    if (this.scheduledRun) {
      const status = engine.get(this.scheduledRun)?.status;
      if (status === 'running' || status === 'awaiting-approval') return;
      this.scheduledRun = undefined;
    }
    const now = this.now();
    const [hour, minute] = this.config.schedule.slice('daily '.length).split(':').map(Number);
    if (minuteOfDay(now, this.options.timezone) < (hour ?? 0) * 60 + (minute ?? 0)) return;
    const day = calendarDay(now, this.options.timezone);
    const item = this.config.items.find((i) => this.enabled(i.id) && this.scheduledDay(i.id) !== day);
    if (!item) return;
    this.ticking = true;
    const startedAt = now.toISOString();
    try {
      const plan = await engine.plan({
        runbookId: 'cloud-backup',
        hostId: runner,
        params: { item: item.id, mode: 'run-now' },
      });
      const blocker = plan.blockers?.[0];
      if (blocker) throw new ActionError(blocker, 400);
      this.scheduledRun = (await engine.run(plan.id, 'schedule')).id;
      this.markScheduled(item.id, day);
    } catch (error) {
      if (error instanceof ActionError && error.status === 409) return;
      this.markScheduled(item.id, day);
      const note = error instanceof Error ? error.message : 'Schedule failed';
      this.record({ item: item.id, startedAt, finishedAt: this.now().toISOString(), ok: false, note });
    } finally {
      this.ticking = false;
    }
  }

  private scheduledDay(id: string) {
    return this.db
      .query<{ scheduled_day: string | null }, [string]>('SELECT scheduled_day FROM items WHERE id = ?')
      .get(id)?.scheduled_day;
  }

  private markScheduled(id: string, day: string) {
    if (!this.closed) this.db.query('UPDATE items SET scheduled_day = ? WHERE id = ?').run(day, id);
  }

  close() {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed = true;
    this.db.close();
  }
}
