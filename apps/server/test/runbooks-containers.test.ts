import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ActionError } from '../src/actions/engine';
import {
  COMPOSE_LS,
  composeFiles,
  DOCKER_NAMES,
  imageTags,
  listComposeProjects,
  notRunning,
  restartContainer,
  runCommand,
  SERVICE_FORMAT,
  updateContainers,
  waits,
} from '../src/actions/runbooks/containers';
import { fake, host, runSteps, service } from './runbooks-disk.fakes';

const saved = { ...waits };
beforeAll(() => Object.assign(waits, { restartMs: 1, healthMs: 1 }));
afterAll(() => Object.assign(waits, saved));

type Params = Record<string, string | number | string[]>;

async function refused(promise: Promise<unknown>, status: ActionError['status']) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ActionError);
  expect((error as ActionError).status).toBe(status);
}

const lab = () =>
  fake(
    [host(101), host(102), host(103, { status: 'down' })],
    [service('pve:qemu:101', 'web'), service('pve:qemu:101', 'db'), service('pve:qemu:103', 'old')],
  );

describe('restart-container', () => {
  test('describe lists running VMs with containers', () => {
    expect(restartContainer.describe(lab().ctx).targets).toEqual(['pve:qemu:101']);
    expect(restartContainer.describe(fake([host(101)]).ctx).unavailable).toBe('No Docker hosts');
  });

  test('restarts by argv and checks it is running', async () => {
    const f = lab();
    f.replies.set(DOCKER_NAMES.join(' '), { stdout: 'web\ndb\n' });
    f.replies.set('docker restart web', { stdout: 'web' });
    f.replies.set('docker inspect -f {{.State.Running}} web', { stdout: 'true\n' });
    const planned = await restartContainer.plan(f.ctx, 'pve:qemu:101', { container: 'web' });
    expect(planned.plan.risk).toBe('low');
    expect(planned.plan.steps.map((s) => s.command)).toEqual([
      'docker restart web',
      "docker inspect -f '{{.State.Running}}' web",
    ]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs).toContain('101: docker restart web');
    expect(await planned.result?.(f.ctx)).toBe('Restarted web');
  });

  test('fails when the container does not stay up', async () => {
    const f = lab();
    f.replies.set(DOCKER_NAMES.join(' '), { stdout: 'web\n' });
    f.replies.set('docker restart web', { stdout: 'web' });
    f.replies.set('docker inspect -f {{.State.Running}} web', { stdout: 'false\n' });
    const planned = await restartContainer.plan(f.ctx, 'pve:qemu:101', { container: 'web' });
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: false, error: 'web is not running' });
  });

  test('unknown container is a blocker; bad names are refused before touching the guest', async () => {
    const f = lab();
    f.replies.set(DOCKER_NAMES.join(' '), { stdout: 'web\n' });
    expect((await restartContainer.plan(f.ctx, 'pve:qemu:101', { container: 'ghost' })).plan.blockers).toEqual([
      'Container not found',
    ]);
    const before = f.execs.length;
    for (const container of ['web; rm -rf /', '-rf', '../x', '', 'a b', '$(id)'])
      await refused(restartContainer.plan(f.ctx, 'pve:qemu:101', { container }), 400);
    await refused(restartContainer.plan(f.ctx, 'pve:qemu:101', { container: ['web'] }), 400);
    await refused(restartContainer.plan(f.ctx, 'pve:qemu:101', { container: 'web', extra: 'x' }), 400);
    expect(f.execs.length).toBe(before);
  });
});

describe('update-containers', () => {
  test('lists only usable project names for the selected running Docker VM', async () => {
    const f = lab();
    f.replies.set(COMPOSE_LS.join(' '), { stdout: ls });
    expect(await listComposeProjects(f.ctx, 'pve:qemu:101')).toEqual(['media']);
    expect(f.execs).toEqual([`101: ${COMPOSE_LS.join(' ')}`]);
    await refused(listComposeProjects(f.ctx, 'pve:qemu:102'), 400);
    await refused(listComposeProjects(f.ctx, 'pve:qemu:103'), 400);
    expect(f.execs).toHaveLength(1);
  });
  const ls = JSON.stringify([
    { Name: 'media', Status: 'running(3)', ConfigFiles: '/srv/media/compose.yml,/srv/media/compose.override.yml' },
    { Name: 'odd', Status: 'running(1)', ConfigFiles: '/srv/odd dir/compose.yml' },
  ]);
  const base = 'docker compose -p media -f /srv/media/compose.yml -f /srv/media/compose.override.yml';
  const images = [
    '{"ID":"sha256:aaaaaaaaaaaa1111","ContainerName":"media-app-1","Repository":"example/app","Tag":"latest"}',
    '{"ID":"bbbbbbbbbbbb2222","ContainerName":"media-db-1","Repository":"example/db","Tag":"16"}',
  ].join('\n');

  const setup = (healthy: boolean) => {
    const f = lab();
    f.replies.set(COMPOSE_LS.join(' '), { stdout: ls });
    f.replies.set(`${base} images --format json`, { stdout: images });
    f.replies.set(`${base} pull`, { stdout: 'pulled' });
    f.replies.set(`${base} up -d`, { stdout: 'started' });
    f.replies.set(`${base} up -d --pull never --no-build`, { stdout: 'restored' });
    f.replies.set(`${base} ps -a --format json`, {
      stdout: [
        '{"Name":"media-app-1","State":"running"}',
        `{"Name":"media-db-1","State":"${healthy ? 'running' : 'restarting'}"}`,
      ].join('\n'),
    });
    f.replies.set('docker tag sha256:aaaaaaaaaaaa1111 example/app:latest', {});
    f.replies.set('docker tag bbbbbbbbbbbb2222 example/db:16', {});
    // The running services before the pull: two app replicas and one db, by full image ID.
    f.replies.set(`${base} ps -a -q`, { stdout: 'c0ffee000001\nc0ffee000002\nc0ffee000003\n' });
    f.replies.set(inspect, { stdout: services });
    return f;
  };
  const inspect = `docker inspect --format ${SERVICE_FORMAT} c0ffee000001 c0ffee000002 c0ffee000003`;
  const app = `sha256:${'a'.repeat(64)}`;
  const db = `sha256:${'b'.repeat(64)}`;
  const services = `app ${app} true\napp ${app} true\ndb ${db} true\n`;

  test('parsers', () => {
    expect(composeFiles(ls, 'media')).toEqual(['/srv/media/compose.yml', '/srv/media/compose.override.yml']);
    expect(composeFiles(ls, 'odd')).toBeUndefined();
    expect(composeFiles(ls, 'missing')).toBeUndefined();
    expect(imageTags(images)).toEqual([
      { id: 'sha256:aaaaaaaaaaaa1111', ref: 'example/app:latest' },
      { id: 'bbbbbbbbbbbb2222', ref: 'example/db:16' },
    ]);
    // One image we couldn't restore later means no record at all.
    expect(imageTags('{"ID":"zz; rm","Repository":"x","Tag":"1"}')).toBeUndefined();
    expect(imageTags(`${images}\n{"ID":"cccccccccccc3333","Repository":"<none>","Tag":"<none>"}`)).toBeUndefined();
    expect(imageTags('')).toBeUndefined();
    expect(notRunning('[{"Name":"a","State":"running"},{"Name":"b","State":"exited"}]')).toEqual(['b']);
    expect(notRunning('')).toEqual(['(no containers)']);
  });

  test('records, pulls, recreates and checks health', async () => {
    const f = setup(true);
    const planned = await updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'media' });
    expect(planned.plan.snapshot).toBe(false);
    expect(planned.plan.steps.map((s) => s.command)).toEqual([
      `${base} images --format json`,
      `${base} pull`,
      `${base} up -d`,
      `${base} ps -a --format json`,
    ]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs.some((e) => e.includes('docker tag'))).toBe(false);
    expect(await planned.result?.(f.ctx)).toBe('Updated media');
  });

  test('unhealthy after update: re-tags the recorded images and brings them back up', async () => {
    const f = setup(false);
    const planned = await updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'media' });
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: false, error: 'Not running: media-db-1' });
    // Back on the recorded images without pulling or building, then every service checked.
    expect(f.execs.slice(-5)).toEqual([
      '101: docker tag sha256:aaaaaaaaaaaa1111 example/app:latest',
      '101: docker tag bbbbbbbbbbbb2222 example/db:16',
      `101: ${base} up -d --pull never --no-build`,
      `101: ${base} ps -a -q`,
      `101: ${inspect}`,
    ]);
  });

  test('undo proves the old state: same running replicas per service, each on the recorded image ID', async () => {
    // One app replica didn't come back, though `compose images` would still list the old image.
    const fewer = setup(false);
    fewer.replies.set(inspect, (count) => ({ stdout: count === 1 ? services : services.replace(/true\n/, 'false\n') }));
    const planned = await updateContainers.plan(fewer.ctx, 'pve:qemu:101', { project: 'media' });
    await expect(runSteps(fewer.ctx, planned.steps)).rejects.toThrow('Rollback did not restore every service');

    // db came back on another image.
    const other = setup(false);
    other.replies.set(inspect, (count) => ({
      stdout: count === 1 ? services : services.replace(db, `sha256:${'d'.repeat(64)}`),
    }));
    const again = await updateContainers.plan(other.ctx, 'pve:qemu:101', { project: 'media' });
    await expect(runSteps(other.ctx, again.steps)).rejects.toThrow('Rollback did not restore every service');
  });

  test('an inventory with cut output is refused, never half-checked', async () => {
    const f = setup(true);
    f.replies.set(inspect, { stdout: services, truncated: true });
    const planned = await updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'media' });
    const result = await runSteps(f.ctx, planned.steps).catch((e: unknown) => e);
    expect(JSON.stringify(result)).toContain('output too long to check');
    expect(f.execs.some((e) => e.includes(' pull'))).toBe(false);
  });

  test('unknown project is a blocker; invalid names are refused', async () => {
    const f = setup(true);
    expect((await updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'missing' })).plan.blockers).toEqual([
      'Compose project not found',
    ]);
    await refused(updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'media --remove-orphans' }), 400);
    await refused(updateContainers.plan(f.ctx, 'pve:qemu:101', { project: '.hidden' }), 400);
    await refused(updateContainers.plan(f.ctx, 'pve:qemu:103', { project: 'media' }), 400);
  });

  test('a cancelled run stops at the health wait', async () => {
    const f = setup(true);
    const planned = await updateContainers.plan(f.ctx, 'pve:qemu:101', { project: 'media' });
    f.abort.abort();
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: false, error: 'Cancelled' });
  });
});

describe('run-command', () => {
  test('one sh -c step per host with the exact command shown', async () => {
    const f = lab();
    const cmd = "uptime && df -h / | tail -1 # it's fine";
    f.replies.set(`sh -c ${cmd}`, { stdout: 'up 3 days\n/dev/sda1 50%' });
    const planned = await runCommand.plan(f.ctx, 'pve:qemu:101', {
      hosts: ['pve:qemu:102', 'pve:qemu:101'],
      command: cmd,
    });
    expect(planned.plan.risk).toBe('data');
    expect(planned.plan.params).toEqual({ hosts: ['pve:qemu:101', 'pve:qemu:102'], command: cmd });
    // Every host it touches, so the engine locks them all.
    expect(planned.hosts).toEqual(['pve:qemu:101', 'pve:qemu:102']);
    expect(planned.plan.steps).toEqual([
      { label: 'Run on guest-101', where: 'guest', command: `sh -c 'uptime && df -h / | tail -1 # it'\\''s fine'` },
      { label: 'Run on guest-102', where: 'guest', command: `sh -c 'uptime && df -h / | tail -1 # it'\\''s fine'` },
    ]);
    expect(f.execs).toEqual([]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs).toEqual([`101: sh -c ${cmd}`, `102: sh -c ${cmd}`]);
    expect(f.logs).toContain('up 3 days');
    expect(await planned.result?.(f.ctx)).toBe('Ran on 2 hosts');
  });

  test('strict params', async () => {
    const f = lab();
    const bad: Params[] = [
      { hosts: ['pve:qemu:101'] },
      { hosts: ['pve:qemu:101'], command: '   ' },
      { hosts: ['pve:qemu:101'], command: 'echo \u001b[2Khidden' },
      { hosts: ['pve:qemu:101'], command: 'x'.repeat(1001) },
      { hosts: 'pve:qemu:101', command: 'id' },
      { hosts: ['pve:qemu:101'], command: 'id', sudo: 'yes' },
      { hosts: ['pve:qemu:103'], command: 'id' },
    ];
    for (const params of bad) await refused(runCommand.plan(f.ctx, 'pve:qemu:101', params), 400);
    await refused(runCommand.plan(f.ctx, 'pve:qemu:101', { hosts: ['pve:qemu:999'], command: 'id' }), 404);
    expect(f.execs).toEqual([]);
  });

  test('agent off on any host blocks the plan', async () => {
    const f = lab();
    f.agentOff.add(102);
    const planned = await runCommand.plan(f.ctx, 'pve:qemu:101', { hosts: ['pve:qemu:102'], command: 'id' });
    expect(planned.plan.blockers).toEqual(['Guest agent off: guest-102']);
  });
});
