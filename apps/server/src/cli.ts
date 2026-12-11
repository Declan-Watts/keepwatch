import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { addAgentToken, listAgentTokens, revokeAgentToken } from './agent-tokens';
import {
  credentialHash,
  listTokens,
  maxPasswordLength,
  newCredential,
  tokenName,
  updateTokens,
  writePrivate,
} from './auth';
import { type Config, loadConfig } from './config';
import { History } from './store/db';
import { DAY, HOUR, MINUTE } from './time';

/** CLI-issued sessions keep their label in `user_agent` behind this prefix. Their expiry is fixed at issue time. */
const cliSessionPrefix = 'cli:';
const ttlUnits: Record<string, number> = { m: MINUTE, h: HOUR, d: DAY };
const maxTtl = 30 * DAY;

async function readPassword() {
  if (!process.stdin.isTTY) return (await Bun.stdin.text()).replace(/\r?\n$/, '');

  // With no output stream, readline switches the terminal to raw mode and never echoes input.
  const input = createInterface({ input: process.stdin, terminal: true });
  input.on('SIGINT', () => input.close());
  process.stderr.write('Password: ');
  try {
    for await (const line of input) return line;
    return '';
  } finally {
    input.close();
    process.stderr.write('\n');
  }
}

function ttlSeconds(value: string | undefined) {
  const match = /^(\d+)([mhd])$/.exec(value ?? '');
  const seconds = match ? Number(match[1]) * (ttlUnits[match[2] ?? ''] ?? 0) : 0;
  if (!Number.isSafeInteger(seconds) || seconds < MINUTE || seconds > maxTtl)
    throw new Error('Use a --ttl from 1m to 30d, such as 30m, 8h or 7d.');
  return seconds;
}

function validLabel(label: string | undefined) {
  if (label === undefined || !tokenName.safeParse(label).success)
    throw new Error(
      'Use a --label of 1 to 64 letters, digits, dots, underscores or dashes, starting with a letter or digit.',
    );
  return label;
}

/** Opens the same history database as the server (after its migrations) for the sessions table. */
function sessionsDb(config: Config) {
  if (!config.auth.password_hash_file) throw new Error('Set auth.password_hash_file in Keepwatch config first.');
  const dir = config.mode === 'demo' ? join(config.server.data_dir, 'demo') : config.server.data_dir;
  new History(dir).close();
  const db = new Database(join(dir, 'keepwatch.db'), { strict: true });
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

function session(config: Config, args: string[]) {
  const [action, ...rest] = args;
  const flags = new Map<string, string>();
  if (action === 'issue') {
    for (let i = 0; i < rest.length; i += 2) {
      const [key, value] = [rest[i], rest[i + 1]];
      if ((key !== '--ttl' && key !== '--label') || value === undefined || flags.has(key)) return false;
      flags.set(key, value);
    }
    const ttl = ttlSeconds(flags.get('--ttl'));
    const label = validLabel(flags.get('--label'));
    const credential = newCredential();
    const now = Date.now();
    const expires = now + ttl * 1000;
    const db = sessionsDb(config);
    try {
      db.transaction(() => {
        db.query('DELETE FROM sessions WHERE expires <= ?').run(now);
        if (db.query('SELECT 1 FROM sessions WHERE user_agent = ?').get(cliSessionPrefix + label))
          throw new Error('A session with that label already exists.');
        db.query('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run(
          credentialHash(credential),
          now,
          now,
          expires,
          cliSessionPrefix + label,
        );
      })();
    } finally {
      db.close();
    }
    console.log(credential);
    console.error(`Session ${label} expires ${new Date(expires).toISOString()}. Send it as the kw_session cookie.`);
    return true;
  }
  if (action === 'list' && !rest.length) {
    const db = sessionsDb(config);
    try {
      const rows = db
        .query<{ label: string; last_seen: number; expires: number }, [number, number, string, number]>(
          `SELECT substr(user_agent, ?) AS label, last_seen, expires FROM sessions
           WHERE substr(user_agent, 1, ?) = ? AND expires > ? ORDER BY expires`,
        )
        .all(cliSessionPrefix.length + 1, cliSessionPrefix.length, cliSessionPrefix, Date.now());
      for (const row of rows)
        console.log(
          `${row.label}\texpires ${new Date(row.expires).toISOString()}\tlast seen ${new Date(row.last_seen).toISOString()}`,
        );
    } finally {
      db.close();
    }
    return true;
  }
  if (action === 'revoke' && rest.length === 1) {
    const label = validLabel(rest[0]);
    const db = sessionsDb(config);
    try {
      if (!db.query('DELETE FROM sessions WHERE user_agent = ?').run(cliSessionPrefix + label).changes)
        throw new Error('No session with that label.');
    } finally {
      db.close();
    }
    return true;
  }
  return false;
}

async function main(args: string[]) {
  const [command, action, name, ...rest] = args;
  const config = await loadConfig();
  if (command === 'set-password' && action === undefined) {
    const file = config.auth.password_hash_file;
    if (!file) throw new Error('Set auth.password_hash_file in Keepwatch config first.');
    const password = await readPassword();
    if (!password || password.length > maxPasswordLength || /[\r\n]/.test(password)) {
      throw new Error(`Enter a password from 1 to ${maxPasswordLength} characters on one line.`);
    }
    const hash = await Bun.password.hash(password, 'argon2id');
    writePrivate(file, `${hash}\n`);
    console.error('Password hash saved. Restart the Keepwatch server to use it.');
    return;
  }

  if (command === 'mcp-token' && action === 'list' && name === undefined) {
    const file = config.mcp.tokens_file;
    if (!file) throw new Error('Set mcp.tokens_file in Keepwatch config first.');
    for (const token of listTokens(file)) console.log(token);
    return;
  }
  if (command === 'mcp-token' && (action === 'add' || action === 'revoke') && name !== undefined && !rest.length) {
    const file = config.mcp.tokens_file;
    if (!file) throw new Error('Set mcp.tokens_file in Keepwatch config first.');
    if (!tokenName.safeParse(name).success)
      throw new Error(
        'Use a token name of 1 to 64 letters, digits, dots, underscores or dashes, starting with a letter or digit.',
      );
    if (action === 'add') {
      const token = newCredential();
      updateTokens(file, (tokens) => {
        if (tokens.some((entry) => entry.name === name)) throw new Error('A token with that name already exists.');
        return [...tokens, { name, hash: credentialHash(token), purpose: 'mcp' }];
      });
      console.log(token);
    } else {
      updateTokens(file, (tokens) => {
        const kept = tokens.filter((entry) => entry.name !== name || entry.purpose !== 'mcp');
        if (kept.length === tokens.length) throw new Error('No token with that name.');
        return kept;
      });
    }
    return;
  }

  if (command === 'agent-token') {
    const file = config.collectors.keepwatch_agent.tokens_file;
    if (!file) throw new Error('Set collectors.keepwatch_agent.tokens_file in Keepwatch config first.');
    if (action === 'list' && name === undefined) {
      for (const host of listAgentTokens(file)) console.log(host);
      return;
    }
    if (action === 'add' && name !== undefined && !rest.length) {
      console.log(addAgentToken(file, name));
      console.error(`Agent token for ${name} created. It is shown once: put it in the agent's token_file.`);
      return;
    }
    if (action === 'revoke' && name !== undefined && !rest.length) {
      revokeAgentToken(file, name);
      return;
    }
  }

  if (command === 'session' && session(config, args.slice(1))) return;

  throw new Error(
    'Usage: cli.ts set-password | mcp-token add|revoke <name> | mcp-token list | ' +
      'agent-token add|revoke <host> | agent-token list | session issue --ttl <dur> --label <text> | session list | session revoke <label>',
  );
}

await main(Bun.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error && !('code' in error) ? error.message : 'Keepwatch command failed.');
  process.exitCode = 1;
});
