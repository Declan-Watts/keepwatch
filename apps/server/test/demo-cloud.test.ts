import { expect, test } from 'bun:test';
import { plan } from '@keepwatch/fixtures/actions';
import type { ActionPlan, ActionRun, BackupsView, OverviewView } from '@keepwatch/shared';
import { createApi } from '../src/api';
import { parseConfig } from '../src/config';
import { Keepwatch } from '../src/store/snapshot';

const post = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

test('demo cloud-backup plans carry steps, the rclone command and a dry run per mode', () => {
  const enable = plan('cloud-backup', 'rclone', 'typical', { item: 'b-archive', mode: 'enable' });
  expect(enable.blockers).toBeUndefined();
  expect(enable.params).toEqual({ item: 'b-archive', mode: 'enable' });
  expect(enable.steps.map((s) => s.label)).toEqual(['Turn on daily sync', 'Sync to cloud']);
  expect(enable.steps[1]?.command).toBe(
    'rclone sync /srv/backups/b-archive gdrive:keepwatch/b-archive --backup-dir gdrive:keepwatch/_removed/b-archive --fast-list --transfers 4 --bwlimit 20M',
  );
  expect(enable.dryRun).toEqual([{ label: 'To upload', count: expect.any(Number), bytes: expect.any(Number) }]);

  const now = plan('cloud-backup', 'rclone', 'typical', { item: 'b-photos', mode: 'run-now' });
  expect(now.steps.map((s) => s.label)).toEqual(['Sync to cloud']);
  expect(now.steps[0]?.command).toContain('--backup-dir gdrive:keepwatch/_removed/b-photos');
  expect(now.dryRun?.map((d) => d.label)).toEqual(['To upload', 'Moved to _removed']);

  const off = plan('cloud-backup', 'rclone', 'typical', { item: 'b-photos', mode: 'disable' });
  expect(off.steps).toEqual([{ label: 'Stop syncing, keep cloud copy', where: 'keepwatch' }]);
  expect(off.dryRun).toBeUndefined();

  expect(plan('cloud-backup', 'devbox', 'typical', { item: 'b-photos', mode: 'enable' }).blockers).toEqual([
    'Not the cloud backup runner',
  ]);
  expect(plan('cloud-backup', 'rclone', 'typical', { item: 'nope', mode: 'enable' }).blockers).toEqual([
    'Not a cloud backup item',
  ]);
});

test('server demo: the cloud switch flow flips items, adds jobs and resets on a demo set switch', async () => {
  const watch = new Keepwatch(parseConfig(''), { memory: true });
  const api = createApi(watch);
  const json = async <T>(path: string, init?: RequestInit) => (await (await api.request(path, init)).json()) as T;
  const item = async (id: string) => (await json<BackupsView>('/api/backups')).items.find((b) => b.id === id);
  /** Plan + run, then wait (bounded) for the simulated run to finish. */
  const runCloud = async (mode: string) => {
    const planned = await json<ActionPlan>(
      '/api/actions/plan',
      post({ runbookId: 'cloud-backup', hostId: 'rclone', params: { item: 'b-archive', mode } }),
    );
    expect(planned.blockers).toBeUndefined();
    const started = await json<ActionRun>('/api/actions/run', post({ planId: planned.id }));
    const deadline = Date.now() + 15_000;
    let run = started;
    while (run.status === 'running' && Date.now() < deadline) {
      await Bun.sleep(100);
      run = await json<ActionRun>(`/api/actions/runs/${started.id}`);
    }
    expect(run.status).toBe('done');
    return run;
  };
  try {
    const runbook = (await json<{ runbooks: { id: string; targets: string[] }[] }>('/api/actions')).runbooks.find(
      (r) => r.id === 'cloud-backup',
    );
    expect(runbook?.targets).toEqual(['rclone']);
    expect(await item('b-archive')).toMatchObject({ cloud: false, cloudReady: true });
    const jobs = (await json<BackupsView>('/api/backups')).jobs.length;
    const covered = (await json<OverviewView>('/api/overview')).offsite.covered;

    const enabled = await runCloud('enable');
    expect(enabled.result).toMatch(/^On · .+ synced$/);
    expect(await item('b-archive')).toMatchObject({ cloud: true });
    const after = await json<BackupsView>('/api/backups');
    expect(after.jobs.length).toBe(jobs + 1);
    expect(after.jobs[0]).toMatchObject({ item: 'archive', destination: 'Google Drive', status: 'ok' });
    expect((await json<OverviewView>('/api/overview')).offsite.covered).toBe(covered + 1);

    expect((await runCloud('disable')).result).toBe('Off · cloud copy kept');
    expect(await item('b-archive')).toMatchObject({
      cloud: null,
      cloudSync: false,
      cloudLastGood: after.jobs[0]?.time,
    });
    expect((await json<OverviewView>('/api/overview')).offsite.covered).toBe(covered);

    await runCloud('enable');
    expect(await item('b-archive')).toMatchObject({ cloud: true });
    expect((await api.request('/api/demo', post({ set: 'incident' }))).status).toBe(200);
    expect(await item('b-archive')).toMatchObject({ cloud: false });
    expect((await json<BackupsView>('/api/backups')).jobs.some((j) => j.id.startsWith('cloud:demo'))).toBe(false);
  } finally {
    await watch.close();
  }
}, 30_000);

test('server demo: items sharing a name keep their own last sync, cleared on a demo set switch', async () => {
  const watch = new Keepwatch(parseConfig(''), { memory: true });
  const api = createApi(watch);
  const json = async <T>(path: string, init?: RequestInit) => (await (await api.request(path, init)).json()) as T;
  const item = async (id: string) => (await json<BackupsView>('/api/backups')).items.find((b) => b.id === id);
  /** Plan + run, then wait (bounded) for the simulated run. Returns when it finished. */
  const runCloud = async (id: string, mode: string) => {
    const planned = await json<ActionPlan>(
      '/api/actions/plan',
      post({ runbookId: 'cloud-backup', hostId: 'rclone', params: { item: id, mode } }),
    );
    let run = await json<ActionRun>('/api/actions/run', post({ planId: planned.id }));
    const deadline = Date.now() + 10_000;
    while (run.status === 'running' && Date.now() < deadline) {
      await Bun.sleep(100);
      run = await json<ActionRun>(`/api/actions/runs/${run.id}`);
    }
    expect(run.status).toBe('done');
    return (await json<BackupsView>('/api/backups')).jobs[0]?.time;
  };
  try {
    expect((await item('b-media'))?.name).toBe('media');
    expect((await item('b-media-vm'))?.name).toBe('media');

    const share = await runCloud('b-media', 'enable');
    const vm = await runCloud('b-media-vm', 'enable');
    expect(vm).not.toBe(share);
    expect(await item('b-media')).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: share });
    expect(await item('b-media-vm')).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: vm });

    expect((await api.request('/api/demo', post({ set: 'incident' }))).status).toBe(200);
    // Touch the switch so the overlay applies: the other set's success must not come back with it.
    await runCloud('b-media', 'disable');
    const switched = await item('b-media');
    expect(switched?.cloudSync).toBe(false);
    expect(switched?.cloudLastGood).toBeUndefined();
  } finally {
    await watch.close();
  }
}, 40_000);
