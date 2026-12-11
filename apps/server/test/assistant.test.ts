import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Assistant, summarizeArgs } from '../src/assistant';
import { credentialHash, newCredential, writePrivate } from '../src/auth';
import { parseConfig } from '../src/config';

const live = parseConfig('mode: live');
const NOW = Date.parse('2026-03-02T10:00:00Z');

test('read tools start on, write tools start off, and switches persist across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-assistant-'));
  try {
    const first = new Assistant(live, { dataDir: dir });
    expect(first.enabled('hosts.list')).toBe(true);
    expect(first.enabled('notes.add')).toBe(true);
    expect(first.enabled('vm.stop')).toBe(false);
    expect(first.setTool('vm.stop', true)).toEqual({
      name: 'vm.stop',
      mode: 'write',
      enabled: true,
      needsApproval: true,
      calls24h: 0,
    });
    expect(first.setTool('hosts.list', false)?.enabled).toBe(false);
    expect(first.setTool('shell.exec', true)).toBeUndefined();
    first.close();

    const second = new Assistant(live, { dataDir: dir });
    expect(second.enabled('vm.stop')).toBe(true);
    expect(second.enabled('hosts.list')).toBe(false);
    expect(second.view().tools.find(({ name }) => name === 'vm.start')).toMatchObject({ enabled: false });
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('call log redacts secrets, clips long args, counts per tool and client, keeps 7 days', () => {
  const assistant = new Assistant(live, { dataDir: '', memory: true });
  try {
    expect(summarizeArgs({ hostId: 'pve:qemu:101', apiToken: 'abc123', command: 'x'.repeat(500) })).toBe(
      `hostId: pve:qemu:101 · apiToken: ••• · command: ${'x'.repeat(39)}…`,
    );
    expect(summarizeArgs({ basedOn: ['a', 'b'] })).toBe('basedOn: a, b');
    expect(summarizeArgs({})).toBe('');
    expect(
      summarizeArgs(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v'.repeat(30)]))),
    ).toHaveLength(120);

    assistant.log(
      { client: 'laptop', tool: 'hosts.list', args: {}, durationMs: 3.4, result: 'ok' },
      NOW - 8 * 86_400_000,
    );
    assistant.log(
      { client: 'laptop', tool: 'hosts.list', args: {}, durationMs: 3.4, result: 'ok' },
      NOW - 2 * 86_400_000,
    );
    assistant.log({ client: 'laptop', tool: 'hosts.list', args: {}, durationMs: 3.4, result: 'ok' }, NOW - 1000);
    assistant.log({ client: 'stdio', tool: 'vm.stop', args: { password: 'hunter2' }, result: 'denied' }, NOW);

    const view = assistant.view('typical', [], NOW);
    expect(view.calls.map(({ tool, client, result }) => [tool, client, result])).toEqual([
      ['vm.stop', 'stdio', 'denied'],
      ['hosts.list', 'laptop', 'ok'],
      ['hosts.list', 'laptop', 'ok'],
    ]);
    expect(view.calls[0]?.args).toBe('password: •••');
    expect(view.calls[1]?.durationMs).toBe(3);
    expect(JSON.stringify(view)).not.toContain('hunter2');
    expect(view.tools.find(({ name }) => name === 'hosts.list')?.calls24h).toBe(1);
    expect(view.clients).toEqual([
      {
        name: 'laptop',
        transport: 'http',
        connectedSince: new Date(NOW - 2 * 86_400_000).toISOString(),
        lastCallAt: new Date(NOW - 1000).toISOString(),
        calls24h: 1,
      },
      {
        name: 'stdio',
        transport: 'stdio',
        connectedSince: new Date(NOW).toISOString(),
        lastCallAt: new Date(NOW).toISOString(),
        calls24h: 1,
      },
    ]);
  } finally {
    assistant.close();
  }
});

test('lists MCP token labels as clients before they call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-assistant-'));
  try {
    const file = join(dir, 'mcp.json');
    writePrivate(file, JSON.stringify([{ name: 'desk-agent', hash: credentialHash(newCredential()) }]));
    const assistant = new Assistant(parseConfig(`mode: live\nmcp: {tokens_file: ${file}}`), {
      dataDir: dir,
      memory: true,
    });
    expect(assistant.view().clients).toEqual([{ name: 'desk-agent', transport: 'http', calls24h: 0 }]);
    assistant.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('notes are kept newest first with their sources', () => {
  const assistant = new Assistant(live, { dataDir: '', memory: true });
  try {
    assistant.addNote({ text: 'Disk on vm 101 fills in 9 days', basedOn: ['pve:qemu:101'], client: 'laptop' }, NOW);
    assistant.addNote({ text: 'Backups all green', basedOn: [] }, NOW + 1000);
    const { notes } = assistant.view('typical', [], NOW + 1000);
    expect(notes.map(({ text, basedOn, client }) => ({ text, basedOn, client }))).toEqual([
      { text: 'Backups all green', basedOn: [], client: undefined },
      { text: 'Disk on vm 101 fills in 9 days', basedOn: ['pve:qemu:101'], client: 'laptop' },
    ]);
  } finally {
    assistant.close();
  }
});

test('demo mode serves the fixtures with the owner switches applied', () => {
  const assistant = new Assistant(parseConfig(''), { dataDir: '', memory: true });
  try {
    const demo = assistant.view('typical');
    const tool = demo.tools[0];
    if (!tool) throw new Error('Missing demo tool');
    assistant.setTool(tool.name, !tool.enabled, 'typical');
    expect(assistant.view('typical').tools[0]?.enabled).toBe(!tool.enabled);
    expect(assistant.view('typical').calls).toEqual(demo.calls);
  } finally {
    assistant.close();
  }
});
