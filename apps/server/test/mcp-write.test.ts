import { expect, test } from 'bun:test';
import type { ActionPlan, ActionRun } from '@keepwatch/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ActionError, type PlanInput } from '../src/actions/engine';
import { Assistant } from '../src/assistant';
import { parseConfig } from '../src/config';
import { createMcp, type McpLab } from '../src/mcp';
import { Keepwatch } from '../src/store/snapshot';

/** Records what MCP asks of the engine. Runs requested by the assistant only ever wait for approval. */
class FakeEngine {
  readonly plans: PlanInput[] = [];
  readonly runs: { planId: string; requestedBy: ActionRun['requestedBy']; client?: string }[] = [];
  blockers: string[] = [];

  view() {
    return { runbooks: [], pending: [], runs: [], enabled: true };
  }

  async plan(input: PlanInput): Promise<ActionPlan> {
    this.plans.push(input);
    return {
      id: `plan-${this.plans.length}`,
      runbookId: input.runbookId,
      hostId: input.hostId,
      params: input.params,
      steps: [{ label: 'Shut down guest', command: 'qm shutdown 101 --timeout 120', where: 'hypervisor' }],
      risk: 'downtime',
      snapshot: false,
      expiresAt: '2026-03-02T10:30:00Z',
      blockers: this.blockers.length ? this.blockers : undefined,
    };
  }

  async run(planId: string, requestedBy: ActionRun['requestedBy'] = 'owner', client?: string): Promise<ActionRun> {
    if (!planId.startsWith('plan-')) throw new ActionError('Plan not found', 404);
    this.runs.push({ planId, requestedBy, client });
    return {
      id: `run-${this.runs.length}`,
      planId,
      runbookId: 'stop-guest',
      hostId: 'pve:qemu:101',
      status: 'awaiting-approval',
      requestedBy,
      client,
      createdAt: '2026-03-02T10:00:00Z',
      steps: [{ label: 'Shut down guest', state: 'pending' }],
      progress: 0,
    };
  }
}

async function connect() {
  const watch = new Keepwatch(parseConfig(''), { memory: true });
  const engine = new FakeEngine();
  const lab: McpLab = {
    read: () => watch.read(),
    host: (id) => watch.host(id),
    metrics: (...args) => watch.metrics(...args),
    drifts: () => watch.drifts(),
    actions: engine,
  };
  const assistant = new Assistant(parseConfig('mode: live'), { dataDir: '', memory: true });
  const server = createMcp(lab, { assistant, client: 'desk-agent' });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { type: string; text: string }[];
    return { isError: result.isError === true, text: first?.text ?? '' };
  };
  const close = async () => {
    await client.close();
    await server.close();
    assistant.close();
    await watch.close();
  };
  return { engine, assistant, call, close };
}

test('write tools are off by default and nothing reaches the engine', async () => {
  const { engine, assistant, call, close } = await connect();
  try {
    expect(await call('vm.stop', { hostId: 'pve:qemu:101' })).toEqual({
      isError: true,
      text: 'Tool is switched off in Keepwatch',
    });
    expect(await call('actions.request', { planId: 'plan-1' })).toMatchObject({ isError: true });
    expect(engine.plans).toEqual([]);
    expect(engine.runs).toEqual([]);
    expect(assistant.view().calls.map(({ tool, result, client }) => [tool, result, client])).toEqual([
      ['actions.request', 'denied', 'desk-agent'],
      ['vm.stop', 'denied', 'desk-agent'],
    ]);
  } finally {
    await close();
  }
});

test('a switched-on write tool plans and asks for approval as the assistant', async () => {
  const { engine, assistant, call, close } = await connect();
  try {
    assistant.setTool('vm.stop', true);
    const reply = await call('vm.stop', { hostId: 'pve:qemu:101', force: true });
    expect(reply.isError).toBe(false);
    const body = JSON.parse(reply.text) as { plan: ActionPlan; run: ActionRun; message: string };
    expect(engine.plans).toEqual([{ runbookId: 'stop-guest', hostId: 'pve:qemu:101', params: { force: 'yes' } }]);
    expect(engine.runs).toEqual([{ planId: 'plan-1', requestedBy: 'assistant', client: 'desk-agent' }]);
    expect(body.run.status).toBe('awaiting-approval');
    expect(body.plan.steps[0]?.command).toBe('qm shutdown 101 --timeout 120');
    expect(body.message).toContain('owner to approve');
    expect(assistant.view().calls[0]).toMatchObject({
      tool: 'vm.stop',
      result: 'waiting',
      args: 'hostId: pve:qemu:101 · force: true',
    });
  } finally {
    await close();
  }
});

test('blocked plans are not requested; engine errors are reported', async () => {
  const { engine, assistant, call, close } = await connect();
  try {
    assistant.setTool('vm.start', true);
    assistant.setTool('actions.request', true);
    engine.blockers = ['Guest agent off'];
    expect(await call('vm.start', { hostId: 'pve:qemu:101' })).toEqual({
      isError: true,
      text: 'Plan blocked: Guest agent off',
    });
    expect(engine.runs).toEqual([]);
    expect(await call('actions.request', { planId: 'missing' })).toEqual({ isError: true, text: 'Plan not found' });
    expect(assistant.view().calls.map(({ result }) => result)).toEqual(['error', 'error']);
  } finally {
    await close();
  }
});

test('actions.plan and actions.request run the two-step flow', async () => {
  const { engine, assistant, call, close } = await connect();
  try {
    const plan = JSON.parse(
      (await call('actions.plan', { runbookId: 'snapshot', hostId: 'pve:lxc:201' })).text,
    ) as ActionPlan;
    expect(plan).toMatchObject({ id: 'plan-1', runbookId: 'snapshot', hostId: 'pve:lxc:201', params: {} });
    expect(engine.runs).toEqual([]);
    assistant.setTool('actions.request', true);
    const { run } = JSON.parse((await call('actions.request', { planId: plan.id })).text) as { run: ActionRun };
    expect(run).toMatchObject({ status: 'awaiting-approval', requestedBy: 'assistant', client: 'desk-agent' });
    expect(JSON.parse((await call('actions.list')).text)).toMatchObject({ enabled: true });
  } finally {
    await close();
  }
});

test('read tools can be switched off; notes.add saves a note', async () => {
  const { assistant, call, close } = await connect();
  try {
    assistant.setTool('hosts.list', false);
    expect(await call('hosts.list')).toEqual({ isError: true, text: 'Tool is switched off in Keepwatch' });
    const note = await call('notes.add', { text: 'Backups all green', basedOn: ['backups'] });
    expect(note.isError).toBe(false);
    expect(assistant.view().notes).toMatchObject([
      { text: 'Backups all green', basedOn: ['backups'], client: 'desk-agent' },
    ]);
    expect((await call('notes.add', { text: 'x'.repeat(121) })).isError).toBe(true);
  } finally {
    await close();
  }
});
