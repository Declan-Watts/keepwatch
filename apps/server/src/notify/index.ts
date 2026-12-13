/**
 * Notifications (wave 4): tell the owner when something needs them. Owner: Builder W.
 *
 * The store calls `onSnapshot` after every publish. A finding at or above `min_severity` is sent once per id (again
 * if severity rises or its revision changes), a waiting approval once per id, and a finding gone for 15 minutes counts as resolved.
 * Quiet hours hold everything but crit and send one digest afterwards. At most 10 messages go out per 10 minutes;
 * the overflow becomes one summary. Sent ids and held messages live in `notify.db` so a restart doesn't resend.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Approval, Finding, NotifyResult, NotifyView, Severity } from '@keepwatch/shared';
import { type ChannelResult, channelHost, type Fetch, type Message, type MessageType, send } from './channels';
import type { NotifyConfig } from './config';

export type { NotifyResult, NotifyView } from '@keepwatch/shared';
export { type NotifyConfig, notifySchema } from './config';

export interface NotifierDeps {
  dataDir: string;
  memory?: boolean;
  /** Lab timezone, for quiet hours. */
  timezone: string;
  /** `server.public_url`: links point here. No link when unset. */
  publicUrl?: string;
  /** Demo mode: deliveries are simulated and nothing is contacted. */
  demo?: boolean;
  fetch?: Fetch;
  now?: () => Date;
  /** Receives one short line per failed send (kind, host, error code). Never a secret. */
  log?: (line: string) => void;
}

export interface Notifier {
  onSnapshot(findings: readonly Finding[], approvals: readonly Approval[]): Promise<void>;
  /** Owner's "Send test": every channel, now, ignoring quiet hours and the rate limit. */
  test(): Promise<NotifyResult>;
  view(): NotifyView;
  close(): void;
}

export const RATE_LIMIT = 10;
export const RATE_WINDOW_MS = 10 * 60_000;
export const RESOLVE_AFTER_MS = 15 * 60_000;
const KEEP_APPROVALS_MS = 30 * 86_400_000;
const RANK: Record<Severity, number> = { info: 0, warn: 1, crit: 2 };

const MIGRATIONS = [
  `CREATE TABLE findings (id TEXT PRIMARY KEY, severity TEXT NOT NULL, title TEXT NOT NULL, seen INTEGER NOT NULL);
   CREATE TABLE approvals (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
   CREATE TABLE held (id INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT NOT NULL);`,
  `ALTER TABLE findings ADD COLUMN revision TEXT;`,
];

const words = (text: string, max = 8) => text.split(/\s+/).filter(Boolean).slice(0, max).join(' ');
const worst = (messages: Message[]) =>
  messages.reduce<Severity>((top, { severity }) => (RANK[severity] > RANK[top] ? severity : top), 'info');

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

/** True inside `HH:MM-HH:MM` (lab time). The range may wrap midnight. */
export function inQuietHours(range: string | undefined, date: Date, timeZone: string) {
  if (!range) return false;
  const [from = 0, to = 0] = range.split('-').map((part) => {
    const [hour, minute] = part.split(':').map(Number);
    return (hour ?? 0) * 60 + (minute ?? 0);
  });
  const now = minuteOfDay(date, timeZone);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

function findingPath(link: Finding['link']) {
  if (!link) return '/';
  if (link.page === 'security') return link.id ? `/security?host=${encodeURIComponent(link.id)}` : '/security';
  if (link.page === 'host') return link.id ? `/hosts/${encodeURIComponent(link.id)}` : '/hosts';
  return link.page === 'app' ? '/apps' : `/${link.page}`;
}

export function createNotifier(config: NotifyConfig, deps: NotifierDeps): Notifier {
  const fetcher: Fetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? (() => new Date());
  const base = deps.publicUrl?.replace(/\/+$/, '');
  const link = (path: string) => (base ? `${base}${path}` : undefined);

  if (!deps.memory) mkdirSync(deps.dataDir, { recursive: true });
  const db = new Database(deps.memory ? ':memory:' : join(deps.dataDir, 'notify.db'), { strict: true });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.transaction(() => {
    const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
    for (const [index, sql] of MIGRATIONS.entries()) {
      if (index < version) continue;
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${index + 1}`);
    }
  })();
  // Collectors start empty: count downtime as "still seen" so a restart doesn't resolve and resend everything.
  db.query('UPDATE findings SET seen = max(seen, ?)').run(now().getTime());

  /** Messages waiting for room in the rate window, and send times inside it. */
  let queue: Message[] = [];
  let sentAt: number[] = [];
  let last: NotifyResult | undefined;
  let closed = false;

  const bundle = (type: MessageType, title: string, messages: Message[], at: string): Message => ({
    type,
    severity: worst(messages),
    title,
    basedOn:
      messages.length > 3
        ? [...messages.slice(0, 2).map((m) => m.title), `+${messages.length - 2} more`]
        : messages.map((m) => m.title),
    link: link('/'),
    at,
  });

  /** Changes since the last snapshot, recorded so each one is only sent once. */
  const detect = db.transaction((findings: readonly Finding[], approvals: readonly Approval[], at: Date) => {
    const t = at.getTime();
    const iso = at.toISOString();
    const fresh: Message[] = [];
    for (const finding of findings) {
      if (RANK[finding.severity] < RANK[config.min_severity]) continue;
      const row = db
        .query<{ severity: Severity; revision: string | null }, [string]>(
          'SELECT severity, revision FROM findings WHERE id = ?',
        )
        .get(finding.id);
      const revision = finding.notificationRevision ?? null;
      const rises = !row || RANK[finding.severity] > RANK[row.severity] || revision !== row.revision;
      if (rises) {
        fresh.push({
          type: 'finding',
          severity: finding.severity,
          title: words(finding.title),
          basedOn: finding.basedOn.slice(0, 3),
          link: link(findingPath(finding.link)),
          at: iso,
        });
      }
      db.query(
        'INSERT INTO findings (id, severity, title, seen, revision) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET severity = excluded.severity, title = excluded.title, seen = excluded.seen, revision = excluded.revision',
      ).run(finding.id, rises ? finding.severity : (row?.severity ?? finding.severity), finding.title, t, revision);
    }
    const gone = db
      .query<{ id: string; title: string }, [number]>('SELECT id, title FROM findings WHERE seen < ?')
      .all(t - RESOLVE_AFTER_MS);
    for (const { id, title } of gone) {
      db.query('DELETE FROM findings WHERE id = ?').run(id);
      if (config.resolved) {
        fresh.push({ type: 'resolved', severity: 'info', title: words(`Resolved: ${title}`), basedOn: [], at: iso });
      }
    }
    if (config.approvals) {
      for (const approval of approvals) {
        if (approval.status !== 'pending') continue;
        if (db.query('SELECT 1 FROM approvals WHERE id = ?').get(approval.id)) continue;
        db.query('INSERT INTO approvals (id, at) VALUES (?, ?)').run(approval.id, t);
        const { by, client } = approval.requestedBy;
        const what = approval.plan
          ? `${approval.plan.runbookId} on ${approval.plan.hostId}`
          : (approval.tool ?? approval.kind);
        fresh.push({
          type: 'approval',
          severity: 'warn',
          title: 'Approval waiting',
          basedOn: [what, `Asked by ${client ? `${by} (${client})` : by}`],
          link: link('/assistant'),
          at: iso,
        });
      }
    }
    db.query('DELETE FROM approvals WHERE at < ?').run(t - KEEP_APPROVALS_MS);
    return fresh;
  });

  const deliver = async (message: Message, test: boolean) => {
    const channels = await Promise.all(
      config.channels.map(
        (channel): Promise<ChannelResult> =>
          deps.demo
            ? Promise.resolve({ kind: channel.kind, host: channelHost(channel), ok: true })
            : send(channel, message, fetcher),
      ),
    );
    for (const { kind, host, ok, error } of channels) {
      if (!ok) deps.log?.(`notify: ${kind}${host ? ` ${host}` : ''} failed (${error})`);
    }
    last = { at: message.at, test, ok: channels.length > 0 && channels.every(({ ok }) => ok), channels };
    return last;
  };

  /** Sends what fits in the rate window; the rest becomes one summary in the last free slot. */
  const flush = async (at: Date) => {
    const t = at.getTime();
    sentAt = sentAt.filter((time) => time > t - RATE_WINDOW_MS);
    const room = RATE_LIMIT - sentAt.length;
    if (!queue.length || room <= 0) return;
    const rest = queue.slice(room - 1);
    const batch =
      queue.length <= room
        ? queue
        : [...queue.slice(0, room - 1), bundle('summary', `${rest.length} more alerts`, rest, at.toISOString())];
    queue = [];
    sentAt.push(...batch.map(() => t));
    for (const message of batch) await deliver(message, false);
  };

  return {
    async onSnapshot(findings, approvals) {
      if (closed || !config.enabled || !config.channels.length) return;
      const at = now();
      const fresh = detect(findings, approvals, at);
      const quiet = inQuietHours(config.quiet_hours, at, deps.timezone);
      for (const message of fresh) {
        if (quiet && message.severity !== 'crit') {
          db.query('INSERT INTO held (message) VALUES (?)').run(JSON.stringify(message));
        } else queue.push(message);
      }
      if (!quiet) {
        const held = db
          .query<{ message: string }, []>('DELETE FROM held RETURNING message')
          .all()
          .map(({ message }) => JSON.parse(message) as Message);
        if (held.length) {
          const count = held.length === 1 ? '1 alert' : `${held.length} alerts`;
          queue.push(bundle('digest', `${count} during quiet hours`, held, at.toISOString()));
        }
      }
      await flush(at);
    },
    async test() {
      const at = now().toISOString();
      if (!config.channels.length) return { at, test: true, ok: false, channels: [] };
      return deliver(
        {
          type: 'test',
          severity: 'info',
          title: 'Keepwatch test message',
          basedOn: ['Notifications reach this channel'],
          link: link('/settings'),
          at,
        },
        true,
      );
    },
    view: () => ({
      enabled: config.enabled,
      minSeverity: config.min_severity,
      approvals: config.approvals,
      resolved: config.resolved,
      ...(config.quiet_hours ? { quietHours: config.quiet_hours } : {}),
      channels: config.channels.map((channel) => ({ kind: channel.kind, host: channelHost(channel) })),
      ...(last ? { last } : {}),
    }),
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
