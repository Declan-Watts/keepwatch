/**
 * Synthetic agent fixture: builds fake Claude Code / Codex session logs, secret dirs and systemd unit files in a tmp
 * dir. Invented data only. VALUES and TEXT hold strings the tests assert never reach the collector output.
 */
import { chmod, mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const NOW = new Date('2026-12-10T08:40:00Z');
export const VALUES = ['kw-synthetic-value-alpha-7f3a', 'kw-synthetic-value-beta-91c2', 'kw-synthetic-key-body-55e0'];
export const TEXT = ['SYNTHETIC PROMPT about the lab', 'SYNTHETIC REPLY with details', 'SYNTHETIC TOOL OUTPUT'];

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const iso = (minutes: number) => ago(minutes).toISOString();
const lines = (rows: object[]) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;

async function put(path: string, text: string, mtime: Date, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await chmod(path, mode);
  await utimes(path, mtime, mtime);
}

export interface AgentsFixture {
  root: string;
  claude: string;
  codex: string;
  secrets: string;
  units: string;
}

export async function agentsFixture(): Promise<AgentsFixture> {
  const root = await mkdtemp(join(tmpdir(), 'kw-agents-'));
  const claude = join(root, 'claude/projects');
  const codex = join(root, 'codex/sessions');
  const secrets = join(root, 'secrets');
  const units = join(root, 'systemd-user');

  // Claude Code: a finished manual session (3 tool calls, one repeated across split lines) and a running delegated one.
  await put(
    join(claude, '-work-demo-app/session-a.jsonl'),
    lines([
      { type: 'summary', summary: TEXT[0] },
      { type: 'user', timestamp: iso(90), cwd: '/work/demo-app', entrypoint: 'cli', message: { content: TEXT[0] } },
      {
        type: 'assistant',
        timestamp: iso(89),
        cwd: '/work/demo-app',
        message: {
          model: 'claude-test-model',
          content: [
            { type: 'text', text: TEXT[1] },
            { type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: TEXT[2] } },
          ],
        },
      },
      {
        type: 'assistant',
        timestamp: iso(88),
        message: {
          model: 'claude-test-model',
          content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: TEXT[2] } }],
        },
      },
      {
        type: 'user',
        timestamp: iso(87),
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: TEXT[2] }] },
      },
      {
        type: 'assistant',
        timestamp: iso(86),
        message: {
          model: 'claude-test-model',
          content: [
            { type: 'tool_use', id: 'tu-2', name: 'Read', input: { file_path: '/work/demo-app/a.ts' } },
            { type: 'tool_use', id: 'tu-3', name: 'Edit', input: { old_string: TEXT[1] } },
          ],
        },
      },
    ]),
    ago(60),
  );
  await put(
    join(claude, '-work-tools/session-b.jsonl'),
    `${lines([
      { type: 'user', timestamp: iso(10), cwd: '/work/tools', entrypoint: 'sdk-cli', message: { content: TEXT[0] } },
      {
        type: 'assistant',
        timestamp: iso(9),
        message: { model: '<synthetic>', content: [{ type: 'text', text: TEXT[1] }] },
      },
    ])}{"type":"assistant","message":{"content":"${TEXT[1]} cut by`,
    ago(1),
  );
  // Too old (> 48 h): ignored.
  await put(
    join(claude, '-work-old/session-old.jsonl'),
    lines([{ type: 'user', timestamp: iso(3 * 24 * 60), cwd: '/work/old', message: { content: TEXT[0] } }]),
    ago(3 * 24 * 60),
  );

  // Codex: nested by date, an exec session with two tool calls.
  await put(
    join(codex, '2026/12/10/rollout-2026-12-10-codex-1.jsonl'),
    lines([
      {
        timestamp: iso(200),
        type: 'session_meta',
        payload: { id: 'codex-1', timestamp: iso(200), cwd: '/work/keep', source: 'exec', instructions: TEXT[0] },
      },
      { timestamp: iso(199), type: 'turn_context', payload: { cwd: '/work/keep', model: 'codex-test-model' } },
      { timestamp: iso(198), type: 'response_item', payload: { type: 'message', content: [{ text: TEXT[1] }] } },
      {
        timestamp: iso(197),
        type: 'response_item',
        payload: { type: 'function_call', call_id: 'c1', arguments: TEXT[2] },
      },
      { timestamp: iso(196), type: 'response_item', payload: { type: 'function_call_output', output: TEXT[2] } },
      { timestamp: iso(195), type: 'response_item', payload: { type: 'local_shell_call', call_id: 'c2' } },
      { timestamp: iso(194), type: 'event_msg', payload: { type: 'agent_message', message: TEXT[1] } },
    ]),
    ago(180),
  );

  // Secrets: env file (wide, used by a unit), a key file one level down (old), a big non-env file.
  await put(
    join(secrets, 'agents.env'),
    `# comment\nGITHUB_TOKEN=${VALUES[0]}\nexport MODEL_API_KEY="${VALUES[1]}"\nlower_case=${VALUES[1]}\n\n`,
    ago(41 * 24 * 60),
    0o644,
  );
  await put(
    join(secrets, 'keys/deploy.key'),
    `-----BEGIN TEST KEY-----\n${VALUES[2]}\n-----END TEST KEY-----\n`,
    ago(200 * 24 * 60),
  );
  await mkdir(join(secrets, 'keys/deeper'), { recursive: true });
  await put(join(secrets, 'keys/deeper/too-deep.env'), `DEEP_TOKEN=${VALUES[0]}\n`, ago(5));

  await put(
    join(units, 'digest.service'),
    `[Service]\nEnvironmentFile=-${join(secrets, 'agents.env')}\nExecStart=/usr/bin/true\n`,
    ago(5),
  );
  await put(join(units, 'other.service'), '[Service]\nExecStart=/usr/bin/true\n', ago(5));

  return { root, claude, codex, secrets, units };
}
