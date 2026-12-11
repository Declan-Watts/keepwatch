import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Config } from './config';
import { DAY } from './time';

export const sessionCookie = 'kw_session';
export const sessionSeconds = 30 * DAY;
export const maxPasswordLength = 1024;

export const newCredential = () => randomBytes(32).toString('base64url');
export const credentialHash = (credential: string) => createHash('sha256').update(credential).digest('hex');
export const isCredential = (value: string) => /^[A-Za-z0-9_-]{43}$/.test(value);

export function isLoopback(host: string) {
  if (host === 'localhost') return true;
  if (isIP(host) === 4) return host.startsWith('127.');
  const ipv6 = isIP(host) === 6 ? URL.parse(`http://[${host}]`)?.hostname : undefined;
  return ipv6 === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(ipv6 ?? '');
}

function readPrivate(file: string, label: string, missingOk = false) {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > 1024 * 1024) {
      throw new Error('Invalid private file');
    }
    return readFileSync(fd, 'utf8');
  } catch (error) {
    if (fd === undefined && missingOk && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error(`Cannot read Keepwatch ${label}. Use a regular file with mode 0600.`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function writePrivate(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(dirname(file), '.keepwatch-'));
  try {
    const next = join(temp, 'private');
    writeFileSync(next, value, { mode: 0o600, flag: 'wx' });
    renameSync(next, file);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function readPasswordHash(config: Config) {
  const file = config.auth.password_hash_file;
  if (!file) {
    if (!isLoopback(config.server.host.toLowerCase())) {
      throw new Error('Invalid Keepwatch config: server.host requires auth.password_hash_file outside loopback.');
    }
    return;
  }
  const hash = readPrivate(file, 'password hash')?.trim();
  const format =
    /^\$argon2id\$v=19\$m=([1-9]\d{0,9}),t=([1-9]\d{0,9}),p=([1-9]\d{0,7})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{22,})$/;
  const [, memory, passes, lanes, salt, digest] = format.exec(hash ?? '') ?? [];
  const canonical64 = (value: string) => Buffer.from(value, 'base64').toString('base64').replace(/=+$/, '') === value;
  if (
    hash &&
    salt &&
    digest &&
    canonical64(salt) &&
    canonical64(digest) &&
    Number(memory) >= 8 * Number(lanes) &&
    Number(memory) <= 0xffffffff &&
    Number(passes) <= 0xffffffff &&
    Number(lanes) <= 0xffffff
  ) {
    return hash;
  }
  throw new Error('Invalid Keepwatch password hash. Run set-password to write a Bun argon2id hash.');
}

export const tokenName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
/** Agent tokens are named for the host id Keepwatch shows, which may hold `:` (`pve:qemu:122`). */
export const agentHostId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/);
export type TokenPurpose = 'mcp' | 'agent';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
// Entries written before tokens had a purpose are MCP tokens.
const tokenFile = z.array(
  z.union([
    z.object({ name: tokenName, hash, purpose: z.literal('mcp').default('mcp') }),
    z.object({ name: agentHostId, hash, purpose: z.literal('agent') }),
  ]),
);
type Tokens = z.infer<typeof tokenFile>;

/** Parsed token files by path, reused while inode, size, mtime and ctime are unchanged (a revoke changes them). */
const tokenCache = new Map<string, { key: string; tokens: Tokens }>();

function readTokens(file: string): Tokens {
  let key: string;
  try {
    const info = statSync(file);
    key = `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch (error) {
    tokenCache.delete(file);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Cannot read Keepwatch tokens file.');
  }
  const cached = tokenCache.get(file);
  if (cached?.key === key) return cached.tokens;
  const content = readPrivate(file, 'MCP tokens', true);
  if (content === undefined) return [];
  let tokens: Tokens;
  try {
    tokens = tokenFile.parse(JSON.parse(content));
    if (new Set(tokens.map(({ name }) => name)).size !== tokens.length) throw new Error('Duplicate token name');
  } catch {
    throw new Error('Invalid Keepwatch MCP tokens file.');
  }
  tokenCache.set(file, { key, tokens });
  return tokens;
}

export function listTokens(file: string, purpose: TokenPurpose = 'mcp') {
  return readTokens(file).flatMap((token) => (token.purpose === purpose ? [token.name] : []));
}

export function updateTokens(file: string, update: (tokens: Tokens) => Tokens) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  let fd: number;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch {
    throw new Error('Cannot lock Keepwatch MCP tokens file.');
  }
  try {
    const tokens = update(readTokens(file));
    writePrivate(file, `${JSON.stringify(tokens, null, 2)}\n`);
  } finally {
    closeSync(fd);
    rmSync(lock);
  }
}

/** The matching token's name, or undefined. Only tokens of `purpose` count. Compares every token in constant time. */
export function bearerName(
  file: string | undefined,
  authorization: string | undefined,
  purpose: TokenPurpose = 'mcp',
): string | undefined {
  const credential = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
  if (!file || !credential) return;
  try {
    const digest = Buffer.from(credentialHash(credential), 'hex');
    let match: string | undefined;
    for (const token of readTokens(file)) {
      if (timingSafeEqual(Buffer.from(token.hash, 'hex'), digest) && token.purpose === purpose) match = token.name;
    }
    return match;
  } catch {
    return;
  }
}

export function validBearer(file: string | undefined, authorization: string | undefined) {
  return bearerName(file, authorization) !== undefined;
}

export function loginLimiter() {
  const windowMs = 60_000;
  const clients = new Map<string, number[]>();
  let sweepAt = -Infinity;

  return (client: string, now: number) => {
    if (now >= sweepAt) {
      for (const [ip, times] of clients) {
        if ((times.at(-1) ?? -Infinity) <= now - windowMs) clients.delete(ip);
      }
      sweepAt = now + windowMs;
    }
    const times = (clients.get(client) ?? []).filter((time) => time > now - windowMs);
    const first = times[0];
    if (times.length >= 5 && first !== undefined) return Math.ceil((first + windowMs - now) / 1000);
    clients.set(client, [...times, now]);
    return 0;
  };
}
