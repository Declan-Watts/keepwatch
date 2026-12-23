import { describe, expect, it } from 'bun:test';
import { scheduleVersion } from '@keepwatch/shared';
import { DEMO_STEP_MS } from '../lib/runFlow';
import { getDemoActions, getDemoRun, planDemoAction, runDemoPlan, updateDemoSchedule } from './demoActions';

describe('browser demo power schedules', () => {
  const at = Date.parse('2026-12-11T13:00:00Z');
  const req = {
    runbookId: 'power-schedule' as const,
    hostId: 'media',
    params: { off: '23:45', on: '08:00', days: ['fri'] },
  };
  const saved = () => getDemoActions('typical', at + DEMO_STEP_MS).schedules?.filter((s) => s.hostId === 'media');
  it('only saves on completion, survives refetch, and remains local to the demo scenario', () => {
    const plan = planDemoAction('typical', req, at);
    const run = runDemoPlan('typical', plan.id, at);
    expect(getDemoActions('typical', at).schedules?.some((s) => s.hostId === 'media')).toBe(false);
    expect(getDemoRun('typical', run.id, at + DEMO_STEP_MS).status).toBe('done');
    const id = saved()?.[0]?.id;
    if (!id) throw Error('Expected a saved schedule');
    expect(saved()).toHaveLength(1);
    expect(saved()?.[0]).toMatchObject({ ...req.params, active: true });
    expect(getDemoActions('incident', at + DEMO_STEP_MS).schedules?.some((s) => s.id === id)).toBe(false);
    expect(planDemoAction('typical', req, at).blockers).toContain('Already has a schedule');
    updateDemoSchedule('typical', id, 'pause');
    expect(saved()?.[0]?.active).toBe(false);
    updateDemoSchedule('typical', id, 'resume');
    expect(saved()?.[0]?.active).toBe(true);
    updateDemoSchedule('typical', id, 'delete');
    expect(saved()).toHaveLength(0);
    expect(getDemoActions('typical').runbooks.find((r) => r.id === 'power-schedule')?.targets).toContain('media');
  });
  it('edits a paused entry only after approval and preserves its history', () => {
    const original = getDemoActions('incident', at).schedules?.[0];
    if (!original) throw Error('Missing schedule');
    updateDemoSchedule('incident', original.id, 'pause');
    const plan = planDemoAction(
      'incident',
      { ...req, hostId: original.hostId, params: { ...req.params, previous: scheduleVersion(original) } },
      at,
    );
    expect(getDemoActions('incident', at).schedules?.[0]?.off).toBe(original.off);
    const run = runDemoPlan('incident', plan.id, at);
    expect(getDemoRun('incident', run.id, at + DEMO_STEP_MS).status).toBe('done');
    expect(getDemoActions('incident', at + DEMO_STEP_MS).schedules?.[0]).toMatchObject({
      ...req.params,
      id: original.id,
      active: false,
      lastRun: original.lastRun,
    });
  });
  it('blocks a zero-length or malformed window', () => {
    for (const on of ['25:00', req.params.off]) {
      const plan = planDemoAction('typical', { ...req, params: { ...req.params, on } }, at);
      expect(() => runDemoPlan('typical', plan.id, at)).toThrow('Invalid schedule');
    }
  });
});
