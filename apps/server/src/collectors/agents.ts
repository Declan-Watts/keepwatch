/**
 * Agents collector: agent runs (Claude Code / Codex session logs), scheduled bots (systemd user timers, crontab) and
 * secrets as NAMES ONLY.
 *
 * Privacy: session logs yield metadata only (time, model, cwd basename, tool-call count); prompt and response text is
 * never kept, returned or logged. Secret files yield variable or file names and file metadata; values are read only to
 * find `NAME=` prefixes and are never stored, returned, logged or compared.
 */
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import type { AgentRun, AgentsView, Bot, SecretMeta } from '@keepwatch/shared';
import type { Config } from '../config';
import type { Collector } from './types';

export type AgentsConfig = Extract<Config['collectors']['agents'], { enabled: true }>;

export interface AgentsDeps {
  /** Runs a command and returns stdout, or null when it fails. Tests pass a fake. */
  exec?(argv: string[], signal: AbortSignal): Promise<string | null>;
  /** systemd user unit dirs searched for `EnvironmentFile=` (secret `usedBy`). */
  unitDirs?: string[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_FILES = 200;
const MAX_AGE = 48 * HOUR;
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_SECRET_BYTES = 64 * 1024;
const RUNNING_WITHIN = 2 * 60_000;
const OLD_DAYS = 180;

/* ---------------------------------------------------------------- runs */

interface Found {
  path: string;
  mtime: number;
}

/** *.jsonl files up to `depth` levels below `dir` (Codex nests sessions by date). */
async function jsonlFiles(dir: string, depth: number, out: Found[] = []): Promise<Found[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) await jsonlFiles(path, depth - 1, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      const info = await stat(path).catch(() => null);
      if (info) out.push({ path, mtime: info.mtimeMs });
    }
  }
  return out;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined;
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Metadata pulled from one session log line. Nothing else from the line survives. */
interface Meta {
  at?: string;
  cwd?: string;
  model?: string;
  delegated?: boolean;
  /** Tool-call ids (undefined when the log has none; the reader numbers those). */
  toolIds?: (string | undefined)[];
}

/** Claude Code: `{type, timestamp, cwd, entrypoint, isSidechain, message: {model, content: [{type: 'tool_use', id}]}}`. */
function claudeMeta(line: Json): Meta {
  const message = obj(line.message);
  const content = Array.isArray(message?.content) ? message.content : [];
  const model = str(message?.model);
  return {
    at: str(line.timestamp),
    cwd: str(line.cwd),
    model: model === '<synthetic>' ? undefined : model,
    delegated: line.isSidechain === true || /^sdk/.test(str(line.entrypoint) ?? '') || undefined,
    toolIds: content
      .map(obj)
      .filter((block) => block?.type === 'tool_use')
      .map((block) => str(block?.id)),
  };
}

const CODEX_TOOLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call']);

/** Codex: `{timestamp, type: 'session_meta' | 'turn_context' | 'response_item', payload}`. */
function codexMeta(line: Json): Meta {
  const payload = obj(line.payload);
  const meta: Meta = { at: str(line.timestamp) };
  if (line.type === 'session_meta') {
    meta.at = str(payload?.timestamp) ?? meta.at;
    meta.cwd = str(payload?.cwd);
    meta.delegated = payload?.source === 'exec' || undefined;
  } else if (line.type === 'turn_context') {
    meta.model = str(payload?.model);
    meta.cwd = str(payload?.cwd);
  } else if (line.type === 'response_item' && CODEX_TOOLS.has(String(payload?.type))) {
    meta.toolIds = [str(payload?.call_id) ?? str(payload?.id)];
  }
  return meta;
}

const SOURCES = {
  'claude-code': { agent: 'Claude Code', depth: 2, meta: claudeMeta },
  codex: { agent: 'Codex', depth: 4, meta: codexMeta },
} as const;
type LogKind = keyof typeof SOURCES;

/** One session file → one run. Reads at most MAX_LOG_BYTES; each line is reduced to `Meta` straight away. */
export async function readRun(kind: LogKind, file: Found, now: Date): Promise<AgentRun | null> {
  const source = SOURCES[kind];
  const text = await Bun.file(file.path)
    .slice(0, MAX_LOG_BYTES)
    .text()
    .catch(() => '');
  let start: string | undefined;
  let cwd: string | undefined;
  let model: string | undefined;
  let delegated = false;
  const tools = new Set<string>();
  for (const [n, raw] of text.split('\n').entries()) {
    if (!raw.trim()) continue;
    let line: Json | undefined;
    try {
      line = obj(JSON.parse(raw));
    } catch {
      continue; // a line cut by the byte cap, or not JSON
    }
    if (!line) continue;
    const meta = source.meta(line);
    if (meta.at && !Number.isNaN(Date.parse(meta.at)) && (!start || Date.parse(meta.at) < Date.parse(start)))
      start = meta.at;
    cwd ??= meta.cwd;
    model ??= meta.model;
    delegated ||= meta.delegated === true;
    for (const [i, id] of (meta.toolIds ?? []).entries()) tools.add(id ?? `line ${n}:${i}`);
  }
  if (!start) return null;
  const startedAt = new Date(start);
  const running = now.getTime() - file.mtime < RUNNING_WITHIN;
  return {
    id: `${kind}:${basename(file.path, '.jsonl')}`,
    agent: source.agent,
    ...(model ? { model } : {}),
    trigger: delegated ? 'delegated' : 'manual',
    status: running ? 'running' : 'done',
    startedAt: startedAt.toISOString(),
    durationSeconds: Math.max(0, Math.round(((running ? now.getTime() : file.mtime) - startedAt.getTime()) / 1000)),
    toolCalls: tools.size,
    ...(cwd ? { project: basename(cwd) } : {}),
  };
}

/** Finished sessions by path + mtime, so each log is read once rather than every interval. */
type RunCache = Map<string, { mtime: number; run: AgentRun | null }>;

async function runs(
  sources: { kind: LogKind; path: string }[],
  now: Date,
  cache: RunCache = new Map(),
): Promise<AgentRun[]> {
  const files = (
    await Promise.all(
      sources.map(async (source) =>
        (await jsonlFiles(source.path, SOURCES[source.kind].depth)).map((file) => ({ kind: source.kind, file })),
      ),
    )
  )
    .flat()
    .filter(({ file }) => now.getTime() - file.mtime <= MAX_AGE)
    .sort((a, b) => b.file.mtime - a.file.mtime)
    .slice(0, MAX_FILES);
  const found = await Promise.all(
    files.map(async ({ kind, file }) => {
      const hit = cache.get(file.path);
      if (hit?.mtime === file.mtime) return hit.run;
      const run = await readRun(kind, file, now);
      if (run?.status !== 'running') cache.set(file.path, { mtime: file.mtime, run });
      return run;
    }),
  );
  const seen = new Set(files.map(({ file }) => file.path));
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
  return found
    .filter((run): run is AgentRun => run !== null)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/** Runs started per hour over the last 24 h, oldest first. */
export function activity(list: AgentRun[], now: Date): AgentsView['activity'] {
  const values: number[] = Array(24).fill(0);
  for (const run of list) {
    const ago = now.getTime() - Date.parse(run.startedAt);
    const hour = 23 - Math.floor(ago / HOUR);
    if (ago >= 0 && ago < DAY) values[hour] = (values[hour] ?? 0) + 1;
  }
  return { stepSeconds: 3600, values };
}

/* ---------------------------------------------------------------- bots */

const pad = (value: string) => value.padStart(2, '0');

/** Cron schedule → "daily 20:00", "every 15 min", "hourly"…; anything else stays as written. */
export function cronEvery(schedule: string): string {
  const named: Record<string, string> = {
    '@hourly': 'hourly',
    '@daily': 'daily',
    '@midnight': 'daily',
    '@weekly': 'weekly',
    '@monthly': 'monthly',
    '@yearly': 'yearly',
    '@annually': 'yearly',
    '@reboot': 'at boot',
  };
  const name = named[schedule];
  if (name) return name;
  const fields = /^(\S+) (\S+) (\S+) (\S+) (\S+)$/.exec(schedule.trim().replace(/\s+/g, ' '));
  if (!fields) return schedule;
  const [, min = '', hour = '', dom, mon, dow = ''] = fields;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const daily = dom === '*' && mon === '*';
  if (daily && /^\d+$/.test(min) && /^\d+$/.test(hour)) {
    const time = `${pad(hour)}:${pad(min)}`;
    if (dow === '*') return `daily ${time}`;
    if (/^[0-7]$/.test(dow)) return `weekly ${days[Number(dow)]} ${time}`;
  }
  if (daily && hour === '*' && dow === '*') {
    if (/^\d+$/.test(min)) return 'hourly';
    const every = /^\*\/(\d+)$/.exec(min)?.[1];
    if (every) return `every ${every} min`;
  }
  return schedule;
}

/** The program a cron command runs (basename only: arguments and env assignments may hold secrets). */
function cronName(command: string): string {
  const wrappers = new Set(['nice', 'ionice', 'flock', 'timeout', 'env', 'sudo', 'exec']);
  for (const part of command.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/);
    if (['cd', 'sleep', 'test', '['].includes(words[0] ?? '')) continue;
    const word = words.find(
      (token) => token && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) && !/^(-|\d+$)/.test(token) && !wrappers.has(token),
    );
    if (word) return basename(word.replace(/^["']|["']$/g, ''));
  }
  return 'cron job';
}

export function parseCrontab(text: string): Bot[] {
  const bots: Bot[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) continue;
    const match = line.startsWith('@') ? /^(@\w+)\s+(.+)$/.exec(line) : /^((?:\S+\s+){4}\S+)\s+(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    // Cron keeps no run history Keepwatch can read, so `last` stays 'ok' (see PR notes).
    bots.push({ name: cronName(match[2]), every: cronEvery(match[1]), last: 'ok' });
  }
  return bots;
}

/** systemd OnCalendar / monotonic timers → "daily 20:00", "every 1h"…; anything else stays as written. */
export function timerEvery(calendar: string, monotonic: string): string {
  const on = /OnCalendar=([^;]+?)\s*;/.exec(calendar)?.[1]?.trim();
  if (on) {
    const daily = /^\*-\*-\* (\d{1,2}):(\d{2})(?::00)?$/.exec(on);
    return daily?.[1] ? `daily ${pad(daily[1])}:${daily[2]}` : on;
  }
  const active = /On(?:UnitActive|UnitInactive)USec=([^;\s]+)/.exec(monotonic)?.[1];
  if (active) return `every ${active}`;
  return /OnBootSec=/.test(monotonic) ? 'after boot' : 'timer';
}

/** `systemctl show` output (blank-line separated `Key=Value` blocks) keyed by unit Id. */
function showBlocks(text: string): Map<string, Record<string, string>> {
  const units = new Map<string, Record<string, string>>();
  for (const block of text.split(/\n\s*\n/)) {
    const props: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1);
    }
    if (props.Id) units.set(props.Id, props);
  }
  return units;
}

const micros = (value: unknown): string | undefined =>
  typeof value === 'number' && value > 0 ? new Date(value / 1000).toISOString() : undefined;

/** `systemctl --user list-timers --all --output=json` plus one `systemctl --user show` for schedule + result. */
export async function timerBots(exec: NonNullable<AgentsDeps['exec']>, signal: AbortSignal): Promise<Bot[]> {
  const listed = await exec(['systemctl', '--user', 'list-timers', '--all', '--output=json', '--no-pager'], signal);
  if (listed === null) throw new Error('timers');
  const parsed: unknown = JSON.parse(listed);
  const timers = (Array.isArray(parsed) ? parsed : []).map(obj).filter((t): t is Json => !!str(t?.unit));
  if (!timers.length) return [];
  const units = timers.flatMap((t) => [String(t.unit), ...(str(t.activates) ? [String(t.activates)] : [])]);
  const shown = showBlocks(
    (await exec(
      ['systemctl', '--user', 'show', '--no-pager', '-p', 'Id,Result,TimersCalendar,TimersMonotonic', ...units],
      signal,
    )) ?? '',
  );
  return timers.map((t) => {
    const unit = String(t.unit);
    const timer = shown.get(unit) ?? {};
    const service = shown.get(String(t.activates)) ?? {};
    const ran = typeof t.last === 'number' && t.last > 0;
    const next = micros(t.next);
    return {
      name: unit.replace(/\.timer$/, ''),
      every: timerEvery(timer.TimersCalendar ?? '', timer.TimersMonotonic ?? ''),
      last: !ran ? 'never' : service.Result && service.Result !== 'success' ? 'failed' : 'ok',
      ...(next ? { next } : {}),
    };
  });
}

/* ------------------------------------------------------------- secrets */

const ENV_NAME = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=/;

/** Variable names in env-style text. Only the name group leaves this function; values are never kept. */
export function envNames(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    const name = ENV_NAME.exec(line)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

const expandHome = (path: string) => resolve(path.replace(/^%h(?=\/)/, homedir()).replace(/^~(?=\/)/, homedir()));

/** Absolute env-file path → systemd user units naming it in `EnvironmentFile=`. Best effort. */
async function envFileUsers(dirs: string[]): Promise<Map<string, string[]>> {
  const users = new Map<string, string[]>();
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!/\.(service|socket|timer|path)$/.test(entry.name)) continue;
      const text = await Bun.file(join(dir, entry.name))
        .slice(0, MAX_SECRET_BYTES)
        .text()
        .catch(() => '');
      for (const [, file = ''] of text.matchAll(/^\s*EnvironmentFile\s*=\s*-?(\S+)/gm)) {
        const path = expandHome(file);
        users.set(path, [...new Set([...(users.get(path) ?? []), entry.name])]);
      }
    }
  }
  return users;
}

/** Regular files directly in `dir` and one level below. */
async function secretFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isFile()) out.push(path);
    else if (entry.isDirectory())
      for (const inner of await readdir(path, { withFileTypes: true }).catch(() => []))
        if (inner.isFile()) out.push(join(path, inner.name));
  }
  return out.sort();
}

export async function secrets(dirs: string[], unitDirs: string[], now: Date): Promise<SecretMeta[]> {
  const users = await envFileUsers(unitDirs);
  const out: SecretMeta[] = [];
  for (const dir of dirs) {
    for (const path of await secretFiles(dir)) {
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      const ageDays = Math.max(0, Math.floor((now.getTime() - info.mtimeMs) / DAY));
      const flags: SecretMeta['flags'] = [];
      if (ageDays > OLD_DAYS) flags.push('old');
      if (info.mode & 0o044) flags.push('wide');
      const scope = relative(dir, path);
      const usedBy = users.get(resolve(path)) ?? [];
      const names =
        info.size <= MAX_SECRET_BYTES
          ? envNames(
              await Bun.file(path)
                .text()
                .catch(() => ''),
            )
          : [];
      if (names.length)
        for (const name of names) out.push({ name, store: 'env file', scope, usedBy, ageDays, flags: [...flags] });
      else out.push({ name: basename(path), store: 'file', scope, usedBy, ageDays, flags });
    }
  }
  return out;
}

/* ----------------------------------------------------------- collector */

async function spawnText(argv: string[], signal: AbortSignal): Promise<string | null> {
  try {
    const proc = Bun.spawn(argv, {
      stdout: 'pipe',
      stderr: 'ignore',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    const output = await new Response(proc.stdout).text();
    return (await proc.exited) === 0 ? output : null;
  } catch {
    return null;
  }
}

export function agentsCollector(config: AgentsConfig, deps: AgentsDeps = {}): Collector {
  const exec = deps.exec ?? spawnText;
  const unitDirs = deps.unitDirs ?? [join(homedir(), '.config/systemd/user')];
  const cache: RunCache = new Map();
  return {
    id: 'agents',
    name: 'Agents',
    kind: 'agents',
    intervalSeconds: config.interval,
    async run({ now, signal }) {
      const problems: string[] = [];
      const logs: { kind: LogKind; path: string }[] = [];
      const bots: Bot[] = [];
      for (const source of config.sources) {
        if (source.kind === 'claude-code' || source.kind === 'codex')
          logs.push({ kind: source.kind, path: source.path });
        else if (source.kind === 'systemd-user-timers')
          bots.push(
            ...(await timerBots(exec, signal).catch(() => {
              problems.push('systemd timers');
              return [];
            })),
          );
        else if (source.kind === 'crontab') bots.push(...parseCrontab((await exec(['crontab', '-l'], signal)) ?? ''));
        else problems.push(`unknown source "${source.kind}"`);
      }
      const list = await runs(logs, now, cache);
      const found = await secrets(config.secret_dirs, unitDirs, now);
      return {
        agents: { runs: list, activity: activity(list, now), bots, secrets: found },
        items: `${list.length} runs · ${bots.length} bots · ${found.length} secrets`,
        ...(problems.length ? { warning: `Could not read: ${problems.join(', ')}` } : {}),
      };
    },
  };
}
