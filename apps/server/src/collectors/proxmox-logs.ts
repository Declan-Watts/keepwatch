/** Proxmox node syslog + finished tasks as log lines (GET only). Owner: Builder D (logs). */
import { createHash } from 'node:crypto';
import type { LogLevel, LogLine } from '@keepwatch/shared';
import { z } from 'zod';
import { readSecret } from '../config';
import { type Fetch, num, type RecordData, records, sourceJson, str } from './http';
import type { ProxmoxConfig } from './proxmox';
import { type Collector, CollectorError } from './types';

const syslogLimit = 500;
const taskLimit = 50;
const firstWindowMs = 3_600_000;
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const nodeId = (name: string) => `pve:node:${name}`;
const lineId = (...parts: (string | number)[]) =>
  createHash('sha256').update(parts.join('\0')).digest('base64url').slice(0, 22);

/** Minutes the zone is ahead of UTC at `ms`. */
function offsetMinutes(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** Converts a wall-clock time in `timeZone` (given as if it were UTC) to epoch ms. */
export function zonedToEpoch(wall: number, timeZone: string) {
  const guess = wall - offsetMinutes(wall, timeZone) * 60_000;
  return wall - offsetMinutes(guess, timeZone) * 60_000;
}

/** Local wall clock for `ms` in `timeZone`: ISO with offset, and the `YYYY-MM-DD HH:MM:SS` form journalctl takes. */
export function zoned(ms: number, timeZone: string) {
  const offset = offsetMinutes(ms, timeZone);
  const local = new Date(Math.floor(ms / 1000) * 1000 + offset * 60_000).toISOString().slice(0, 19);
  const abs = Math.abs(offset);
  const sign = offset < 0 ? '-' : '+';
  const zone = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return { iso: `${local}${zone}`, journal: local.replace('T', ' ') };
}

export function levelOf(message: string): LogLevel {
  if (/\b(?:errors?|fail(?:s|ed|ure)?|oom|out of memory|panic|segfault|critical|fatal)\b/i.test(message))
    return 'error';
  if (/\bwarn(?:ing|ings)?\b/i.test(message)) return 'warn';
  return 'info';
}

const shortLine = /^([A-Z][a-z]{2})\s+(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) \S+ ([^:\s[]+)(?:\[\d+\])?: ?(.*)$/;
const isoLine = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\S* \S+ ([^:\s[]+)(?:\[\d+\])?: ?(.*)$/;

/** Parses one journalctl `short` (or `short-iso`) line. Times are the node's wall clock, assumed to be the lab zone. */
export function parseSyslogLine(text: string, now: Date, timeZone: string) {
  const short = shortLine.exec(text);
  const iso = short ? undefined : isoLine.exec(text);
  let wall: number;
  let source: string;
  let message: string;
  if (short) {
    const [, mon = '', day, h, mi, s, prog = '', rest = ''] = short;
    const month = months.indexOf(mon.toLowerCase());
    if (month < 0) return;
    // Short lines carry no year: take the lab's current year, or last year for a date in the future.
    const year = Number(zoned(now.getTime(), timeZone).iso.slice(0, 4));
    const at = (y: number) => Date.UTC(y, month, Number(day), Number(h), Number(mi), Number(s));
    wall = zonedToEpoch(at(year), timeZone) > now.getTime() + 86_400_000 ? at(year - 1) : at(year);
    [source, message] = [prog, rest];
  } else if (iso) {
    const [, y, mo, d, h, mi, s, prog = '', rest = ''] = iso;
    wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    [source, message] = [prog, rest];
  } else return;
  const ms = zonedToEpoch(wall, timeZone);
  if (!Number.isFinite(ms) || !message.trim()) return;
  return { ms, source, message: message.trim() };
}

/** Maps a syslog page to log lines. Identical lines in the same page get an occurrence index so their ids stay stable. */
export function mapSyslog(node: string, rows: RecordData[], now: Date, timeZone: string): (LogLine & { ms: number })[] {
  const seen = new Map<string, number>();
  return rows.flatMap((row) => {
    const text = str(row.t);
    const parsed = text ? parseSyslogLine(text, now, timeZone) : undefined;
    if (!text || !parsed) return [];
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return [
      {
        id: `pve-syslog:${lineId(node, text, count)}`,
        time: zoned(parsed.ms, timeZone).iso,
        hostId: nodeId(node),
        source: parsed.source,
        level: levelOf(parsed.message),
        message: parsed.message,
        ms: parsed.ms,
      },
    ];
  });
}

/** Finished tasks only: running tasks have no end time or status yet. */
export function mapTasks(node: string, rows: RecordData[], timeZone: string): LogLine[] {
  return rows.flatMap((row) => {
    const upid = str(row.upid);
    const type = str(row.type);
    const end = num(row.endtime);
    const status = str(row.status);
    if (!upid || !type || !end || !status) return [];
    const level: LogLevel = status === 'OK' ? 'info' : /^WARNINGS?\b/i.test(status) ? 'warn' : 'error';
    const target = str(row.id) ?? (num(row.id) === undefined ? undefined : String(row.id));
    return [
      {
        id: `pve-task:${lineId(upid)}`,
        time: zoned(end * 1000, timeZone).iso,
        hostId: nodeId(node),
        source: 'pve-tasks',
        level,
        message: `Task ${type}${target ? ` ${target}` : ''} finished: ${status.slice(0, 500)}`,
      },
    ];
  });
}

export function proxmoxLogsCollector(config: ProxmoxConfig, timeZone = 'UTC', fetcher: Fetch = fetch): Collector {
  const base = config.url.replace(/\/$/, '').replace(/\/api2\/json$/, '');
  /** Per node: the newest syslog time read (epoch ms) and the task ids already sent. */
  const cursors = new Map<string, { since: number; tasks: Set<string> }>();
  return {
    id: 'proxmox-logs',
    name: 'Proxmox logs',
    kind: 'proxmox',
    intervalSeconds: Math.max(60, config.interval),
    async run(ctx) {
      const token = await readSecret(config.token_file);
      if (!/^[^\s!=]+![^\s!=]+=[^\s]+$/.test(token)) throw new CollectorError('Invalid Proxmox token format');
      const get = (path: string) =>
        sourceJson(
          'Proxmox',
          fetcher,
          `${base}/api2/json${path}`,
          z.object({ data: records }).transform(({ data }) => data),
          ctx.signal,
          {
            method: 'GET',
            headers: { Authorization: `PVEAPIToken=${token}` },
            tls: config.insecure_tls ? { rejectUnauthorized: false } : undefined,
          },
        );
      const now = ctx.now.getTime();
      const nodes = (await get('/nodes')).flatMap((row) => {
        const name = str(row.node);
        return name && row.status === 'online' ? [name] : [];
      });
      const logs: LogLine[] = [];
      for (const name of nodes) {
        const path = `/nodes/${encodeURIComponent(name)}`;
        const cursor = cursors.get(name) ?? { since: now - firstWindowMs, tasks: new Set<string>() };
        // journalctl's --since is inclusive, so the cursor second is read again; the log store ignores repeated ids.
        const since = encodeURIComponent(zoned(cursor.since, timeZone).journal);
        const syslog = mapSyslog(
          name,
          await get(`${path}/syslog?start=0&limit=${syslogLimit}&since=${since}`),
          ctx.now,
          timeZone,
        );
        const tasks = mapTasks(name, await get(`${path}/tasks?limit=${taskLimit}`), timeZone);
        const newest = Math.max(cursor.since, ...syslog.map(({ ms }) => ms));
        // A full page in one second would never advance: step past it rather than reread it forever.
        const next = syslog.length >= syslogLimit && newest === cursor.since ? newest + 1000 : newest;
        logs.push(...syslog.map(({ ms: _, ...line }) => line), ...tasks.filter(({ id }) => !cursor.tasks.has(id)));
        cursors.set(name, { since: next, tasks: new Set(tasks.map(({ id }) => id)) });
      }
      return { logs, items: `${nodes.length} nodes · ${logs.length} new lines` };
    },
  };
}
