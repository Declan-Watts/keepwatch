import { createInterface } from 'node:readline';
import {
  credentialHash,
  listTokens,
  maxPasswordLength,
  newCredential,
  tokenName,
  updateTokens,
  writePrivate,
} from './auth';
import { loadConfig } from './config';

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

async function main([command, action, name, ...rest]: string[]) {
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
        return [...tokens, { name, hash: credentialHash(token) }];
      });
      console.log(token);
    } else {
      updateTokens(file, (tokens) => {
        const kept = tokens.filter((entry) => entry.name !== name);
        if (kept.length === tokens.length) throw new Error('No token with that name.');
        return kept;
      });
    }
    return;
  }

  throw new Error('Usage: cli.ts set-password | mcp-token add <name> | mcp-token list | mcp-token revoke <name>');
}

await main(Bun.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error && !('code' in error) ? error.message : 'Keepwatch command failed.');
  process.exitCode = 1;
});
