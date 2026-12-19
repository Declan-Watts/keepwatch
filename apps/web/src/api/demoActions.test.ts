import { describe, expect, it } from 'bun:test';
import { DEMO_STEP_MS } from '../lib/runFlow';
import {
  cancelDemoRun,
  decideDemoApproval,
  getDemoActions,
  getDemoAgents,
  getDemoAssistant,
  getDemoRun,
  planDemoAction,
  rollbackDemoRun,
  runDemoPlan,
  setDemoTool,
} from './demoActions';

const T0 = Date.parse('2026-12-11T10:00:00Z');

describe('browser demo actions', () => {
  it('shows the requested container, disk size and command on each selected host', () => {
    const restart = planDemoAction('typical', {
      runbookId: 'restart-container',
      hostId: 'media',
      params: { container: 'plex' },
    });
    expect(restart.steps.map((s) => s.command)).toContain('docker restart plex');
    const resize = planDemoAction('typical', { runbookId: 'grow-disk', hostId: 'devbox', params: { size: 1250 } });
    expect(resize.steps.some((s) => s.command?.endsWith('1250G'))).toBe(true);
    const params = { hosts: ['edge', 'media'], command: 'df -h' };
    const run = planDemoAction('typical', { runbookId: 'run-command', hostId: 'edge', params });
    expect(run.params).toEqual(params);
    expect(run.steps.map((s) => [s.label, s.command])).toEqual([
      ['Run on edge', 'df -h'],
      ['Run on media', 'df -h'],
    ]);
  });
  it('keeps the risk and names the selected pending change', () => {
    const view = getDemoActions('typical');
    for (const book of view.runbooks.filter((b) => b.id === 'apply-pending' || b.id === 'grow-disk')) {
      for (const hostId of book.targets) {
        const plan = planDemoAction('typical', { runbookId: book.id, hostId, params: {} });
        expect(plan.risk).toBe(book.risk);
        if (book.id === 'apply-pending')
          expect(plan.dryRun?.[0]?.label).toBe(view.pending.find((p) => p.hostId === hostId)?.label);
      }
    }
  });
  it('plans with commands and a fresh expiry, then runs to done with a rollback', () => {
    const plan = planDemoAction('typical', { runbookId: 'grow-disk', hostId: 'devbox', params: { size: 1000 } }, T0);
    expect(plan.steps[0]?.command).toContain('qm snapshot');
    expect(Date.parse(plan.expiresAt)).toBe(T0 + 10 * 60_000);

    const run = runDemoPlan('typical', plan.id, T0);
    expect(run.status).toBe('running');
    expect(getDemoActions('typical', T0).runs[0]?.id).toBe(run.id);

    const done = getDemoRun('typical', run.id, T0 + DEMO_STEP_MS * plan.steps.length);
    expect(done.status).toBe('done');
    expect(rollbackDemoRun('typical', run.id, T0 + DEMO_STEP_MS * plan.steps.length).status).toBe('rolled-back');
  });

  it('refuses unknown and expired plans and a plan used twice', () => {
    expect(() => runDemoPlan('typical', 'nope', T0)).toThrow('Unknown plan');
    const plan = planDemoAction('typical', { runbookId: 'free-space', hostId: 'devbox', params: {} }, T0);
    expect(() => runDemoPlan('typical', plan.id, T0 + 11 * 60_000)).toThrow('Plan expired');
    const fresh = planDemoAction('typical', { runbookId: 'free-space', hostId: 'devbox', params: {} }, T0);
    runDemoPlan('typical', fresh.id, T0);
    expect(() => runDemoPlan('typical', fresh.id, T0)).toThrow('Unknown plan');
  });

  it('cancels a running run and skips what is left', () => {
    const plan = planDemoAction('incident', { runbookId: 'apply-pending', hostId: 'media', params: {} }, T0);
    const run = runDemoPlan('incident', plan.id, T0);
    const cancelled = cancelDemoRun('incident', run.id, T0 + DEMO_STEP_MS);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.steps.some((s) => s.state === 'skipped')).toBe(true);
    expect(getDemoRun('incident', run.id, T0 + 60_000).status).toBe('cancelled');
  });

  it('decides approvals once and switches tools', () => {
    const id = getDemoAssistant('typical').approvals[0]?.id ?? '';
    expect(decideDemoApproval('typical', id, 'deny').status).toBe('denied');
    expect(getDemoAssistant('typical').approvals[0]?.status).toBe('denied');
    expect(() => decideDemoApproval('typical', id, 'approve')).toThrow('Already decided');

    expect(setDemoTool('typical', 'vm.start', false).enabled).toBe(false);
    expect(getDemoAssistant('typical').tools.find((t) => t.name === 'vm.start')?.enabled).toBe(false);
  });

  it('serves agents with secret names and metadata only', () => {
    const json = JSON.stringify(getDemoAgents('typical').secrets);
    expect(json).not.toMatch(/"value"/i);
  });
});
