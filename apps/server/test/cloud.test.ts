import { afterEach, describe, expect, test } from 'bun:test';
import type { ActionPlan, ActionRun, BackupsView, HostDetail } from '@keepwatch/shared';
import { ActionEngine } from '../src/actions/engine';
import { cloudBackupRunbook } from '../src/actions/runbooks/cloud';
import { ActionError } from '../src/actions/types';
import {
  CloudBackup,
  type CloudConfig,
  type CloudEngine,
  cloudBackupSchema,
  itemFolder,
  parseSync,
  rcloneBytes,
  syncArgv,
} from '../src/cloud';
import { parseConfig } from '../src/config';
import { ruleFindings } from '../src/rules';
import { fake, host, runSteps } from './runbooks-disk.fakes';

/** Invented lab: one runner guest, two items. Never a real remote, account or device. */
const RUNNER = 'pve:qemu:120';
const config = (overrides: Partial<Record<string, unknown>> = {}): CloudConfig =>
  cloudBackupSchema.parse({
    enabled: true,
    runner: RUNNER,
    remote: 'fakedrive:keepwatch',
    items: [
      { id: 'backup:pve:qemu:101', source: '/srv/backups/vm-101' },
      { id: 'nas:photos', source: '/mnt/nas/photos' },
    ],
    bandwidth: '20M',
    ...overrides,
  });

const SYNC_101 =
  'rclone sync /srv/backups/vm-101 fakedrive:keepwatch/backup-pve-qemu-101 --backup-dir fakedrive:keepwatch/_removed/backup-pve-qemu-101 --fast-list --transfers 4 --bwlimit 20M --stats-one-line --stats-log-level NOTICE';
const DRY_101 = SYNC_101.replace('--bwlimit 20M', '--bwlimit 20M --dry-run');
const FIND_101 = 'find /srv/backups/vm-101 -mindepth 1 -maxdepth 1 -print -quit';
const DRY_OUT = [
  '2026/12/11 02:00:01 NOTICE: vzdump-101.vma.zst: Skipped copy as --dry-run is set (size 1.500Gi)',
  '2026/12/11 02:00:01 NOTICE: notes.txt: Skipped copy as --dry-run is set (size 3)',
  '2026/12/11 02:00:01 NOTICE: old.vma.zst: Skipped delete as --dry-run is set (size 1.000Gi)',
  '2026/12/11 02:00:01 NOTICE:     1.500 GiB / 1.500 GiB, 100%, 0 B/s, ETA -',
].join('\n');
const SYNC_OUT = '2026/12/11 02:03:00 NOTICE:     1.500 GiB / 1.500 GiB, 100%, 25.000 MiB/s, ETA 0s';

const stores: CloudBackup[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function cloudStore(cfg = config(), now?: () => Date) {
  const store = new CloudBackup(cfg, { dataDir: '/nonexistent', memory: true, timezone: 'UTC', now });
  stores.push(store);
  return store;
}

function lab(cfg = config()) {
  const cloud = cloudStore(cfg);
  const f = fake([host(120, { name: 'runner' })]);
  f.replies.set(FIND_101, { stdout: '/srv/backups/vm-101/vzdump-101.vma.zst\n' });
  f.replies.set(DRY_101, { stderr: DRY_OUT });
  f.replies.set(SYNC_101, { stderr: SYNC_OUT });
  return { cloud, f, runbook: cloudBackupRunbook(cloud) };
}

describe('config', () => {
  test('defaults: off, gdrive:keepwatch, daily 02:00', () => {
    expect(cloudBackupSchema.parse({})).toEqual({
      enabled: false,
      remote: 'gdrive:keepwatch',
      items: [],
      schedule: 'daily 02:00',
    });
  });

  test('refuses a remote root, relative or dot-dot paths, and enabled without a runner', () => {
    for (const bad of [
      { remote: 'fakedrive:' },
      { remote: 'fakedrive:/' },
      { remote: 'fakedrive:keepwatch/../other' },
      { items: [{ id: 'a', source: 'relative/path' }] },
      { items: [{ id: 'a', source: '/' }] },
      { items: [{ id: 'a', source: '/srv/../etc' }] },
      {
        items: [
          { id: 'a', source: '/x' },
          { id: 'A', source: '/y' },
        ],
      },
      { enabled: true },
      { schedule: 'hourly' },
      { bandwidth: '20M; rm' },
    ]) {
      expect(cloudBackupSchema.safeParse(bad).success).toBe(false);
    }
  });

  test('item folders stay one safe segment', () => {
    expect(itemFolder('backup:pve:qemu:101')).toBe('backup-pve-qemu-101');
    expect(itemFolder('../../etc')).toBe('etc');
  });
});

describe('rclone argv and output', () => {
  test('sync argv is exact and only ever rclone sync into the prefix', () => {
    const cfg = config();
    const item = cfg.items[0];
    if (!item) throw new Error('fixture');
    expect(syncArgv(cfg, item).join(' ')).toBe(SYNC_101);
    expect(syncArgv(cfg, item, true).join(' ')).toBe(DRY_101);
    const plain = config({ bandwidth: undefined });
    expect(syncArgv(plain, item)).not.toContain('--bwlimit');
    for (const argv of [syncArgv(cfg, item), syncArgv(cfg, item, true)]) {
      expect(argv.slice(0, 2)).toEqual(['rclone', 'sync']);
      expect(argv[3]?.startsWith('fakedrive:keepwatch/')).toBe(true);
      expect(argv.some((arg) => /delete|purge/.test(arg))).toBe(false);
    }
  });

  test('parses dry-run files, deletes and total bytes', () => {
    expect(parseSync(DRY_OUT)).toEqual({ bytes: Math.round(1.5 * 1024 ** 3), files: 2, deletes: 1 });
    expect(parseSync(DRY_OUT, true)).toEqual({
      bytes: Math.round(1.5 * 1024 ** 3),
      files: undefined,
      deletes: undefined,
    });
    expect(parseSync('2026/12/11 NOTICE:           0 B / 0 B, -, 0 B/s, ETA -').bytes).toBe(0);
    expect(parseSync('nothing here').bytes).toBeUndefined();
    expect(rcloneBytes('3 B')).toBe(3);
    expect(rcloneBytes('2 KiB')).toBe(2048);
    expect(rcloneBytes('lots')).toBeUndefined();
  });
});

describe('cloud-backup runbook', () => {
  test('describe: off in config, runner down, or ready', () => {
    const { f, runbook } = lab();
    expect(runbook.describe(f.ctx).targets).toEqual([RUNNER]);
    expect(
      cloudBackupRunbook(cloudStore(config({ enabled: false, runner: undefined }))).describe(f.ctx).unavailable,
    ).toBe('Cloud backup off');
    const down = fake([host(120, { status: 'down' })]);
    expect(runbook.describe(down.ctx).unavailable).toBe('Runner not running');
  });

  test('enable: dry run in the plan, then switch on and sync', async () => {
    const { cloud, f, runbook } = lab();
    const planned = await runbook.plan(f.ctx, RUNNER, { item: 'backup:pve:qemu:101', mode: 'enable' });
    expect(f.execs).toEqual([`120: ${FIND_101}`, `120: ${DRY_101}`]);
    expect(planned.plan.blockers).toBeUndefined();
    expect(planned.plan.dryRun).toEqual([
      { label: 'To upload', count: 2, bytes: Math.round(1.5 * 1024 ** 3) },
      { label: 'Moved to _removed', count: 1 },
    ]);
    expect(planned.plan.steps).toEqual([
      { label: 'Turn on daily sync', where: 'keepwatch' },
      { label: 'Sync to cloud', where: 'guest', command: SYNC_101 },
    ]);
    // Planning changed nothing.
    expect(cloud.enabled('backup:pve:qemu:101')).toBe(false);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs.at(-1)).toBe(`120: ${SYNC_101}`);
    expect(cloud.enabled('backup:pve:qemu:101')).toBe(true);
    expect(cloud.status('backup:pve:qemu:101')).toMatchObject({
      enabled: true,
      lastGood: '2026-11-02T09:05:00.000Z',
      lastRun: { ok: true, bytes: Math.round(1.5 * 1024 ** 3) },
    });
    expect(await planned.result?.(f.ctx)).toBe('On · 1.6 GB synced');
  });

  test('a failed first sync switches the item back off and records the failure', async () => {
    const { cloud, f, runbook } = lab();
    f.replies.set(SYNC_101, { exitCode: 1, stderr: 'ERROR : quota exceeded' });
    const planned = await runbook.plan(f.ctx, RUNNER, { item: 'backup:pve:qemu:101', mode: 'enable' });
    expect(await runSteps(f.ctx, planned.steps)).toEqual({
      ok: false,
      error: 'rclone exited 1: ERROR : quota exceeded',
    });
    expect(cloud.status('backup:pve:qemu:101')).toMatchObject({
      enabled: false,
      lastGood: undefined,
      lastRun: { ok: false, note: 'rclone exited 1: ERROR : quota exceeded' },
    });
  });

  test('disable: only stops future syncs, runs nothing in the guest', async () => {
    const { cloud, f, runbook } = lab();
    cloud.setEnabled('backup:pve:qemu:101', true);
    const planned = await runbook.plan(f.ctx, RUNNER, { item: 'backup:pve:qemu:101', mode: 'disable' });
    expect(planned.plan.steps).toEqual([{ label: 'Stop syncing, keep cloud copy', where: 'keepwatch' }]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs).toEqual([]);
    expect(cloud.enabled('backup:pve:qemu:101')).toBe(false);
    expect(await planned.result?.(f.ctx)).toBe('Off · cloud copy kept');
  });

  test('run-now: syncs an enabled item; blocked when off', async () => {
    const { cloud, f, runbook } = lab();
    const off = await runbook.plan(f.ctx, RUNNER, { item: 'backup:pve:qemu:101', mode: 'run-now' });
    expect(off.plan.blockers).toEqual(['Cloud backup is off']);
    cloud.setEnabled('backup:pve:qemu:101', true);
    const planned = await runbook.plan(f.ctx, RUNNER, { item: 'backup:pve:qemu:101', mode: 'run-now' });
    expect(planned.plan.steps.map((s) => s.command)).toEqual([SYNC_101]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(await planned.result?.(f.ctx)).toBe('1.6 GB synced');
  });

  test('refusals: unknown item, other host, bad mode, extra params', async () => {
    const { f, runbook } = lab();
    const refuse = (hostId: string, params: Record<string, string>) =>
      expect(runbook.plan(f.ctx, hostId, params)).rejects.toBeInstanceOf(ActionError);
    await refuse(RUNNER, { item: 'backup:pve:qemu:999', mode: 'enable' });
    await refuse('pve:qemu:121', { item: 'backup:pve:qemu:101', mode: 'enable' });
    await refuse(RUNNER, { item: 'backup:pve:qemu:101', mode: 'purge' });
    await refuse(RUNNER, { item: 'backup:pve:qemu:101', mode: 'enable', source: '/etc' });
    expect(f.execs).toEqual([]);
  });

  test('blocks on an empty or missing source, missing rclone, agent off, failed dry run', async () => {
    const params = { item: 'backup:pve:qemu:101', mode: 'enable' };
    const blockerFor = async (setup: (f: ReturnType<typeof fake>) => void) => {
      const { f, runbook } = lab();
      setup(f);
      const planned = await runbook.plan(f.ctx, RUNNER, params);
      expect(planned.steps).toEqual([]);
      expect(f.execs.some((line) => line.endsWith(SYNC_101))).toBe(false);
      return planned.plan.blockers;
    };
    expect(await blockerFor((f) => f.replies.set(FIND_101, { stdout: '' }))).toEqual(['Source folder is empty']);
    expect(await blockerFor((f) => f.replies.set(FIND_101, { exitCode: 1 }))).toEqual(['Source folder missing']);
    expect(await blockerFor((f) => f.replies.set(DRY_101, { exitCode: 127 }))).toEqual(['rclone not installed']);
    expect(await blockerFor((f) => f.agentOff.add(120))).toEqual(['Guest agent off']);
    expect(
      await blockerFor((f) =>
        f.replies.set(DRY_101, { exitCode: 1, stderr: 'Failed to create file system: no remote' }),
      ),
    ).toEqual(['Dry run failed: Failed to create file system: no remote']);
  });
});

describe('store, overlay and pre-approval', () => {
  test('a switch alone cannot confirm a copy, and the last success can predate the visible job list', () => {
    const cloud = cloudStore();
    const item = 'nas:photos';
    const view: BackupsView = {
      items: [{ id: item, name: 'Photos', group: 'NAS', localCopies: [], cloud: false, status: 'ok', nights: '' }],
      jobs: [],
      destinations: [],
    };
    cloud.setEnabled(item, true);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: true });
    const time = '2026-12-01T09:00:00.000Z';
    cloud.record({ item, startedAt: time, finishedAt: time, ok: true });
    cloud.setEnabled(item, false);
    for (let i = 0; i < 50; i++) cloud.record({ item: 'other', startedAt: time, finishedAt: time, ok: true });
    const result = cloud.apply(view);
    expect(result.jobs).toHaveLength(50);
    expect(result.items[0]).toMatchObject({ cloud: null, cloudSync: false, cloudLastGood: time });
  });

  test('turning sync back on needs a fresh success before the copy counts again', () => {
    const clock = { now: new Date('2026-12-01T09:00:00.000Z') };
    const cloud = cloudStore(config(), () => clock.now);
    const item = 'nas:photos';
    const view: BackupsView = {
      items: [{ id: item, name: 'Photos', group: 'NAS', localCopies: [], cloud: false, status: 'ok', nights: '' }],
      jobs: [],
      destinations: [],
    };
    const at = (time: string) => {
      clock.now = new Date(time);
      return clock.now.toISOString();
    };
    const sync = (time: string, ok: boolean) => cloud.record({ item, startedAt: time, finishedAt: time, ok });

    cloud.setEnabled(item, true);
    const first = at('2026-12-01T09:05:00.000Z');
    sync(first, true);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: first });

    at('2026-12-02T09:00:00.000Z');
    cloud.setEnabled(item, false);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: false, cloudLastGood: first });

    at('2026-12-03T09:00:00.000Z');
    cloud.setEnabled(item, true);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: true, cloudLastGood: first });
    // A copy another collector reports does not wait for our sync.
    const reported = { ...view, items: view.items.map((entry) => ({ ...entry, cloud: true })) };
    expect(cloud.apply(reported).items[0]).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: first });

    sync(at('2026-12-03T09:05:00.000Z'), false);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: true, cloudLastGood: first });
    const fresh = at('2026-12-03T09:10:00.000Z');
    sync(fresh, true);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: fresh });
  });

  test('pruning the run history keeps the last success of every item', () => {
    const cloud = cloudStore();
    const item = 'nas:photos';
    const record = (id: string, time: string, ok: boolean) =>
      cloud.record({ item: id, startedAt: time, finishedAt: time, ok });
    record(item, '2026-12-01T09:00:00.000Z', true);
    const lastGood = '2026-12-02T09:00:00.000Z';
    record(item, lastGood, true);
    for (let i = 0; i < 510; i++) record('backup:pve:qemu:101', '2026-12-03T09:00:00.000Z', false);
    // The newest 500 runs plus the one success kept for the item; its older success is gone.
    expect(cloud.runs(undefined, 1000)).toHaveLength(501);
    expect(cloud.runs(item).map((run) => run.finishedAt)).toEqual([lastGood]);
    expect(cloud.status(item).lastGood).toBe(lastGood);
    const view: BackupsView = {
      items: [{ id: item, name: 'Photos', group: 'NAS', localCopies: [], cloud: false, status: 'ok', nights: '' }],
      jobs: [],
      destinations: [],
    };
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: false, cloudLastGood: lastGood });
  });

  test('apply marks successful active syncs as covered and adds job rows', () => {
    const cloud = cloudStore(config(), () => new Date('2026-12-11T01:59:00.000Z'));
    cloud.setEnabled('backup:pve:qemu:101', true);
    cloud.record({
      item: 'backup:pve:qemu:101',
      startedAt: '2026-12-11T02:00:00.000Z',
      finishedAt: '2026-12-11T02:03:00.000Z',
      ok: true,
      bytes: 1000,
    });
    const view: BackupsView = {
      items: [
        {
          id: 'backup:pve:qemu:101',
          name: 'vm-101',
          group: 'VMs',
          localCopies: [],
          cloud: false,
          status: 'ok',
          nights: '',
        },
        { id: 'nas:photos', name: 'Photos', group: 'NAS', localCopies: [], cloud: false, status: 'ok', nights: '' },
      ],
      jobs: [],
      destinations: [],
    };
    const out = cloud.apply(view);
    expect(out.items.map((item) => item.cloud)).toEqual([true, false]);
    expect(out.jobs).toEqual([
      {
        id: 'cloud:2026-12-11T02:00:00.000Z:0',
        time: '2026-12-11T02:00:00.000Z',
        item: 'vm-101',
        destination: 'fakedrive:keepwatch',
        sizeBytes: 1000,
        durationSeconds: 180,
        status: 'ok',
        note: undefined,
      },
    ]);
  });

  test('items outside config are never enabled', () => {
    const cloud = cloudStore();
    expect(() => cloud.setEnabled('nas:secrets', true)).toThrow(ActionError);
    expect(cloud.enabled('nas:secrets')).toBe(false);
  });

  test('only run-now on an enabled item, on the runner, is pre-approved', () => {
    const cloud = cloudStore();
    cloud.setEnabled('backup:pve:qemu:101', true);
    const plan = (params: ActionPlan['params'], hostId = RUNNER): ActionPlan => ({
      id: 'p',
      runbookId: 'cloud-backup',
      hostId,
      params,
      steps: [],
      risk: 'low',
      snapshot: false,
      expiresAt: '',
    });
    expect(cloud.preApproved(plan({ item: 'backup:pve:qemu:101', mode: 'run-now' }))).toBe(true);
    expect(cloud.preApproved(plan({ item: 'backup:pve:qemu:101', mode: 'enable' }))).toBe(false);
    expect(cloud.preApproved(plan({ item: 'nas:photos', mode: 'run-now' }))).toBe(false);
    expect(cloud.preApproved(plan({ item: 'backup:pve:qemu:101', mode: 'run-now' }, 'pve:qemu:121'))).toBe(false);
  });
});

describe('schedule', () => {
  function fakeEngine(refuse?: ActionError) {
    const planned: ActionPlan['params'][] = [];
    const requested: ActionRun['requestedBy'][] = [];
    const runs = new Map<string, ActionRun['status']>();
    const engine: CloudEngine = {
      plan: async (input) => {
        planned.push(input.params);
        return { id: `plan-${planned.length}`, ...input, steps: [], risk: 'low', snapshot: false, expiresAt: '' };
      },
      run: async (planId, requestedBy = 'owner') => {
        if (refuse) throw refuse;
        requested.push(requestedBy);
        runs.set(planId, 'awaiting-approval');
        return { id: planId } as ActionRun;
      },
      get: (id) => (runs.has(id) ? ({ id, status: runs.get(id) } as ActionRun) : undefined),
    };
    return { engine, planned, requested, runs };
  }

  test('after the daily time, one enabled item at a time, once a day', async () => {
    const clock = { now: new Date('2026-12-11T01:59:00Z') };
    const cloud = cloudStore(config(), () => clock.now);
    cloud.setEnabled('backup:pve:qemu:101', true);
    cloud.setEnabled('nas:photos', true);
    const { engine, planned, requested, runs } = fakeEngine();
    await cloud.tick(engine);
    expect(planned).toEqual([]);
    clock.now = new Date('2026-12-11T02:00:00Z');
    await cloud.tick(engine);
    await cloud.tick(engine);
    expect(planned).toEqual([{ item: 'backup:pve:qemu:101', mode: 'run-now' }]);
    expect(requested).toEqual(['schedule']);
    runs.set('plan-1', 'done');
    await cloud.tick(engine);
    expect(planned.at(-1)).toEqual({ item: 'nas:photos', mode: 'run-now' });
    runs.set('plan-2', 'done');
    await cloud.tick(engine);
    expect(planned).toHaveLength(2);
    clock.now = new Date('2026-12-12T02:30:00Z');
    await cloud.tick(engine);
    expect(planned).toHaveLength(3);
  });

  test('disabled items and config-off never run; a busy runner retries, other refusals are recorded', async () => {
    const off = cloudStore(config({ enabled: false, runner: undefined }), () => new Date('2026-12-11T03:00:00Z'));
    const quiet = fakeEngine();
    await off.tick(quiet.engine);
    const cloud = cloudStore(config(), () => new Date('2026-12-11T03:00:00Z'));
    await cloud.tick(quiet.engine);
    expect(quiet.planned).toEqual([]);

    cloud.setEnabled('nas:photos', true);
    const busy = fakeEngine(new ActionError('Another action is running on this host', 409));
    await cloud.tick(busy.engine);
    await cloud.tick(busy.engine);
    expect(busy.planned).toHaveLength(2);
    expect(cloud.runs()).toEqual([]);

    const disabled = fakeEngine(new ActionError('Actions are off: set actions.enabled in config', 403));
    await cloud.tick(disabled.engine);
    await cloud.tick(disabled.engine);
    expect(disabled.planned).toHaveLength(1);
    expect(cloud.runs()[0]).toMatchObject({
      item: 'nas:photos',
      ok: false,
      note: 'Actions are off: set actions.enabled in config',
    });
  });
});

describe('through the action engine', () => {
  const hosts: HostDetail[] = [
    { id: 'pve:node:alpha', name: 'alpha', kind: 'hypervisor', status: 'ok' },
    host(120, { name: 'runner' }),
  ];

  function engineLab() {
    const { cloud, f, runbook } = lab();
    const engine = new ActionEngine(
      parseConfig('mode: live\nactions:\n  enabled: true\n'),
      {
        dataDir: '/nonexistent',
        memory: true,
        demoSet: () => 'typical',
        details: () => hosts,
        services: () => [],
        changed: () => {},
      },
      { proxmox: f.ctx.proxmox, guest: f.ctx.guest, runbooks: [runbook] },
    );
    return { cloud, f, engine };
  }

  async function settled(engine: ActionEngine, id: string) {
    for (let i = 0; i < 100; i++) {
      const run = engine.get(id);
      if (run?.finishedAt) return run;
      await Bun.sleep(5);
    }
    throw new Error('run did not finish');
  }

  /** What the web's switch does after the owner approves the preview: plan, then the owner's own run. */
  async function toggle(engine: ActionEngine, item: string, on: boolean) {
    const params = { item, mode: on ? 'enable' : 'disable' };
    const plan = await engine.plan({ runbookId: 'cloud-backup', hostId: 'pve:qemu:120', params }, 'owner');
    return engine.run(plan.id, 'owner');
  }

  test('owner toggle on: dry run, switch on, first sync; toggle off keeps the copy', async () => {
    const { cloud, f, engine } = engineLab();
    const view: BackupsView = {
      items: [
        {
          id: 'backup:pve:qemu:101',
          name: 'VM',
          group: 'VMs',
          localCopies: [],
          cloud: false,
          status: 'crit',
          nights: '',
        },
      ],
      jobs: [],
      destinations: [],
    };
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: false, cloudSync: false });
    const on = await toggle(engine, 'backup:pve:qemu:101', true);
    expect(on.requestedBy).toBe('owner');
    expect(await settled(engine, on.id)).toMatchObject({ status: 'done', result: 'On · 1.6 GB synced' });
    expect(cloud.enabled('backup:pve:qemu:101')).toBe(true);
    const lastGood = cloud.status('backup:pve:qemu:101').lastGood;
    expect(lastGood).toBeDefined();
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: true, cloudSync: true, cloudLastGood: lastGood });
    const off = await toggle(engine, 'backup:pve:qemu:101', false);
    expect(await settled(engine, off.id)).toMatchObject({ status: 'done', result: 'Off · cloud copy kept' });
    expect(cloud.enabled('backup:pve:qemu:101')).toBe(false);
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: null, cloudSync: false, cloudLastGood: lastGood });
    // Independent evidence from the collector still counts with daily sync off.
    const reported = cloud.apply({ ...view, items: view.items.map((item) => ({ ...item, cloud: true })) });
    expect(reported.items[0]).toMatchObject({ cloud: true, cloudSync: false });
    expect(f.execs.filter((line) => line.includes('rclone'))).toEqual([`120: ${DRY_101}`, `120: ${SYNC_101}`]);
    await expect(toggle(engine, 'nas:secrets', true)).rejects.toThrow('Not a cloud backup item');
    await engine.close();
  });

  test('a failed first enable rolls back and still reports the missing backup', async () => {
    const { cloud, f, engine } = engineLab();
    const id = 'backup:pve:qemu:101';
    const view: BackupsView = {
      items: [{ id, name: 'VM', group: 'VMs', localCopies: [], cloud: false, status: 'crit', nights: '' }],
      jobs: [],
      destinations: [],
    };
    const missing = () => ruleFindings([], [], cloud.apply(view).items).map((finding) => finding.id);
    expect(missing()).toEqual([`backup:${id}:missing`]);
    f.replies.set(SYNC_101, { exitCode: 1, stderr: 'ERROR : quota exceeded' });
    const run = await toggle(engine, id, true);
    expect((await settled(engine, run.id)).status).toBe('rolled-back');
    expect(cloud.status(id)).toMatchObject({ enabled: false, lastGood: undefined, lastRun: { ok: false } });
    expect(cloud.apply(view).items[0]).toMatchObject({ cloud: false, cloudSync: false });
    expect(missing()).toEqual([`backup:${id}:missing`]);
    await engine.close();
  });

  test('a scheduled run waits for approval until the engine learns the pre-approval rule', async () => {
    const { cloud, engine } = engineLab();
    cloud.setEnabled('backup:pve:qemu:101', true);
    const plan = await engine.plan({
      runbookId: 'cloud-backup',
      hostId: RUNNER,
      params: { item: 'backup:pve:qemu:101', mode: 'run-now' },
    });
    expect(cloud.preApproved(plan)).toBe(true);
    const run = await engine.run(plan.id, 'schedule');
    expect(run.status).toBe('awaiting-approval');
    await engine.close();
  });
});
