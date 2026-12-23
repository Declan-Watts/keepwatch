import { describe, expect, it } from 'bun:test';
import { DEMO_STEP_MS } from '../lib/runFlow';
import { getDemoActions, getDemoRun, planDemoAction, runDemoPlan } from './demoActions';
import { getDemoBackups, getDemoHostDetail, getDemoOverview } from './demoStore';

const T0 = Date.parse('2026-12-11T10:00:00Z');
// The incident set keeps these tests apart from other suites using the typical set.
const SET = 'incident';

const offItem = () => {
  const item = getDemoBackups(SET).items.find((b) => b.cloudReady && !b.cloud);
  if (!item) throw new Error('fixture needs an item with cloud off');
  return item;
};

describe('browser demo cloud backup', () => {
  it('lists the runbook with the runner as its only target', () => {
    const rb = getDemoActions(SET, T0).runbooks.find((r) => r.id === 'cloud-backup');
    expect(rb?.targets).toEqual(['rclone']);
    expect(rb?.params.map((p) => p.key)).toEqual(['item', 'mode']);
  });

  it('enable: dry run + exact sync command, then switch on, job row and off-site count after the run', () => {
    const item = offItem();
    const before = getDemoOverview(SET).offsite.covered;
    const plan = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: item.id, mode: 'enable' } },
      T0,
    );
    expect(plan.blockers).toBeUndefined();
    expect(plan.dryRun?.[0]).toMatchObject({ label: 'To upload', bytes: Math.round(item.sizeBytes ?? 0) });
    expect(plan.steps.map((s) => s.label)).toEqual(['Turn on daily sync', 'Sync to cloud']);
    expect(plan.steps[1]?.command).toStartWith(`rclone sync /srv/backups/${item.id} gdrive:keepwatch/${item.id} `);
    expect(plan.steps[1]?.command).not.toMatch(/delete|purge/);

    // Planning alone changes nothing.
    expect(getDemoBackups(SET).items.find((b) => b.id === item.id)?.cloud).toBe(false);

    const run = runDemoPlan(SET, plan.id, T0);
    const done = getDemoRun(SET, run.id, T0 + DEMO_STEP_MS * plan.steps.length);
    expect(done.status).toBe('done');
    expect(done.result).toContain('On');

    const after = getDemoBackups(SET);
    expect(after.items.find((b) => b.id === item.id)?.cloud).toBe(true);
    expect(after.jobs[0]).toMatchObject({ item: item.name, destination: 'Google Drive', status: 'ok' });
    expect(getDemoOverview(SET).offsite.covered).toBe(before + 1);
    if (item.hostId) {
      expect(getDemoHostDetail(item.hostId, SET)?.backups?.find((b) => b.id === item.id)?.cloud).toBe(true);
    }

    // Re-reading the finished run doesn't add a second job row.
    getDemoRun(SET, run.id, T0 + 60_000);
    expect(getDemoBackups(SET).jobs.filter((j) => j.id === `cloud:${run.id}`)).toHaveLength(1);

    // Now on: enable is blocked, run-now plans a delta with the _removed line, disable turns it off.
    const again = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: item.id, mode: 'enable' } },
      T0,
    );
    expect(again.blockers).toEqual(['Already on']);
    expect(() => runDemoPlan(SET, again.id, T0)).toThrow('Already on');

    const now = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: item.id, mode: 'run-now' } },
      T0,
    );
    expect(now.dryRun?.map((d) => d.label)).toEqual(['To upload', 'Moved to _removed']);

    const off = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: item.id, mode: 'disable' } },
      T0,
    );
    expect(off.steps.map((s) => s.label)).toEqual(['Stop syncing, keep cloud copy']);
    const offRun = runDemoPlan(SET, off.id, T0);
    expect(getDemoRun(SET, offRun.id, T0 + DEMO_STEP_MS).result).toBe('Off · cloud copy kept');
    expect(getDemoBackups(SET).items.find((b) => b.id === item.id)).toMatchObject({
      cloud: null,
      cloudSync: false,
      cloudLastGood: after.jobs[0]?.time,
    });
    expect(getDemoOverview(SET).offsite.covered).toBe(before);
  });

  it('keeps the last sync per item when two items share a name, and per demo set', () => {
    const item = (id: string, set: 'typical' | 'incident' = SET) => {
      const found = getDemoBackups(set).items.find((b) => b.id === id);
      if (!found) throw new Error(`fixture needs ${id}`);
      return found;
    };
    const run = (id: string, mode: string, at: number) => {
      const plan = planDemoAction(SET, { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: id, mode } }, at);
      expect(plan.blockers).toBeUndefined();
      const started = runDemoPlan(SET, plan.id, at);
      expect(getDemoRun(SET, started.id, at + DEMO_STEP_MS * plan.steps.length).status).toBe('done');
      return getDemoBackups(SET).jobs[0]?.time;
    };
    expect(item('b-media').name).toBe(item('b-media-vm').name);

    const share = run('b-media', 'enable', T0);
    const vm = run('b-media-vm', 'enable', T0 + 10 * 60_000);
    expect(vm).not.toBe(share);
    expect(item('b-media').cloudLastGood).toBe(share);
    expect(item('b-media-vm').cloudLastGood).toBe(vm);

    run('b-media-vm', 'disable', T0 + 20 * 60_000);
    expect(item('b-media')).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: share });
    expect(item('b-media-vm')).toMatchObject({ cloud: null, cloudSync: false, cloudLastGood: vm });
    expect(item('b-media', 'typical').cloudLastGood).toBeUndefined();
    expect(item('b-media-vm', 'typical').cloudLastGood).toBeUndefined();
  });

  it('refuses the wrong runner and unknown items', () => {
    const item = offItem();
    const wrongHost = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'devbox', params: { item: item.id, mode: 'enable' } },
      T0,
    );
    expect(wrongHost.blockers).toEqual(['Not the cloud backup runner']);
    const unknown = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: 'nope', mode: 'enable' } },
      T0,
    );
    expect(unknown.blockers).toEqual(['Not a cloud backup item']);
    const runNowOff = planDemoAction(
      SET,
      { runbookId: 'cloud-backup', hostId: 'rclone', params: { item: item.id, mode: 'run-now' } },
      T0,
    );
    expect(runNowOff.blockers).toEqual(['Cloud backup is off']);
  });
});
