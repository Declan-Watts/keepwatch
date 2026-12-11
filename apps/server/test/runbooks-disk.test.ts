import { describe, expect, test } from 'bun:test';
import { ActionError } from '../src/actions/engine';
import {
  BY_ID,
  CLEAN,
  DRY,
  diskLayout,
  dockerReclaimable,
  FINDMNT,
  freeSpace,
  GIB,
  growDisk,
  journalBytes,
  LSBLK,
  parseSize,
} from '../src/actions/runbooks/disk';
import { fake, host, runSteps } from './runbooks-disk.fakes';

const GB750 = 750 * GIB;
/** The `kw-` name in a plan step's command. */
const snapshotIn = (command: string | undefined) => /kw-[\w-]+/.exec(command ?? '')?.[0];

const lvm = JSON.stringify({
  blockdevices: [
    {
      name: 'sda',
      path: '/dev/sda',
      type: 'disk',
      size: GB750,
      serial: 'drive-scsi0',
      children: [
        { name: 'sda1', path: '/dev/sda1', type: 'part', size: 1048576 },
        { name: 'sda2', path: '/dev/sda2', type: 'part', size: 2 * GIB },
        {
          name: 'sda3',
          path: '/dev/sda3',
          type: 'part',
          size: GB750 - 3 * GIB,
          children: [{ name: 'vg0-root', path: '/dev/mapper/vg0-root', type: 'lvm', size: GB750 - 3 * GIB }],
        },
      ],
    },
    { name: 'sr0', path: '/dev/sr0', type: 'rom', size: 1024 },
  ],
});
const lvmRoot = JSON.stringify({ filesystems: [{ source: '/dev/mapper/vg0-root', fstype: 'ext4' }] });

const plain = (fstype: string, size: number | string = GB750) => ({
  lsblk: JSON.stringify({
    blockdevices: [
      {
        name: 'vda',
        type: 'disk',
        size,
        children: [
          { name: 'vda1', type: 'part', size: 1048576 },
          { name: 'vda2', type: 'part', size: 1000 },
        ],
      },
    ],
  }),
  findmnt: JSON.stringify({ filesystems: [{ source: '/dev/vda2', fstype }] }),
});

describe('diskLayout', () => {
  test('LVM on the last partition: growpart → pvresize → lvextend → resize2fs', () => {
    expect(diskLayout(lvm, lvmRoot)).toEqual({
      disk: 'scsi0',
      device: '/dev/sda',
      serial: 'drive-scsi0',
      sizeBytes: GB750,
      commands: [
        { label: 'Grow the partition', argv: ['growpart', '/dev/sda', '3'] },
        { label: 'Resize the LVM volume', argv: ['pvresize', '/dev/sda3'] },
        { label: 'Extend the logical volume', argv: ['lvextend', '-l', '+100%FREE', '/dev/mapper/vg0-root'] },
        { label: 'Grow the filesystem', argv: ['resize2fs', '/dev/mapper/vg0-root'] },
      ],
    });
  });

  test('plain partition with xfs on virtio, string sizes, no PATH column, identity from a by-id link', () => {
    const { lsblk, findmnt } = plain('xfs', String(GB750));
    expect(diskLayout(lsblk, findmnt, 'virtio-drive-virtio0 ../../vda\n')).toEqual({
      disk: 'virtio0',
      device: '/dev/vda',
      serial: null,
      sizeBytes: GB750,
      commands: [
        { label: 'Grow the partition', argv: ['growpart', '/dev/vda', '2'] },
        { label: 'Grow the filesystem', argv: ['xfs_growfs', '/'] },
      ],
    });
  });

  test('unknown layouts are refused', () => {
    expect(diskLayout(plain('btrfs').lsblk, plain('btrfs').findmnt)).toBeUndefined();
    expect(diskLayout('not json', lvmRoot)).toBeUndefined();
    expect(diskLayout(lvm, undefined)).toBeUndefined();
    // Root on a partition that isn't the last one: growpart can't help.
    const first = JSON.stringify({ filesystems: [{ source: '/dev/sda2', fstype: 'ext4' }] });
    expect(diskLayout(lvm, first)).toBeUndefined();
  });

  /** The LVM layout plus a second, data disk. */
  const withData = (root: Record<string, unknown>, data: Record<string, unknown>) => {
    const tree = JSON.parse(lvm) as { blockdevices: Record<string, unknown>[] };
    tree.blockdevices[0] = { ...tree.blockdevices[0], ...root };
    tree.blockdevices.push({ name: 'sdb', path: '/dev/sdb', type: 'disk', size: 100 * GIB, ...data });
    return JSON.stringify(tree);
  };

  test('the Proxmox disk comes from the drive serial when the guest shows one', () => {
    // Root is on the guest's sda, but Proxmox attached it as scsi1: the name alone would pick scsi0.
    const layout = diskLayout(withData({ serial: 'drive-scsi1' }, { serial: 'drive-scsi0' }), lvmRoot);
    expect(layout?.disk).toBe('scsi1');
    expect(diskLayout(withData({ serial: '0QEMU_QEMU_HARDDISK_drive-virtio2' }, {}), lvmRoot)?.disk).toBe('virtio2');
  });

  test('without a serial, only a by-id link naming the drive identifies the disk', () => {
    const links = 'scsi-0QEMU_QEMU_HARDDISK_drive-scsi1 ../../sdb\nscsi-0QEMU_QEMU_HARDDISK_drive-scsi0 ../../sda\n';
    expect(diskLayout(withData({ serial: null }, {}), lvmRoot, links)?.disk).toBe('scsi0');
    // Two links naming different drives for the same disk: no identity.
    const twice = `${links}scsi-0QEMU_QEMU_HARDDISK_drive-scsi2 ../../sda\n`;
    expect(diskLayout(withData({ serial: null }, {}), lvmRoot, twice)?.disk).toBeUndefined();
  });
});

test('sizes from docker (decimal) and journalctl (binary)', () => {
  expect(parseSize('1.5GB (45%)')).toBe(1.5e9);
  expect(parseSize('12kB')).toBe(12_000);
  expect(parseSize('0B')).toBe(0);
  expect(parseSize('1.5G')).toBe(1.5 * GIB);
  expect(parseSize('200M')).toBe(200 * 1024 ** 2);
  expect(parseSize('nope')).toBeUndefined();
  expect(journalBytes('Archived and active journals take up 1.5G in the file system.')).toBe(1.5 * GIB);
  expect(
    dockerReclaimable(
      ['{"Type":"Images","Reclaimable":"20GB (60%)"}', '{"Type":"Build Cache","Reclaimable":"8GB"}', 'garbage'].join(
        '\n',
      ),
    ),
  ).toEqual({ Images: 20e9, 'Build Cache': 8e9 });
});

describe('grow-disk', () => {
  const lab = () => {
    const f = fake([
      host(101),
      host(102, { status: 'down' }),
      host(200, { id: 'pve:lxc:200', kind: 'lxc' }),
      host(0, { id: 'pve:node:alpha', kind: 'hypervisor', vmid: undefined }),
    ]);
    f.replies.set(LSBLK.join(' '), { stdout: lvm });
    f.replies.set(FINDMNT.join(' '), { stdout: lvmRoot });
    for (const argv of ['growpart /dev/sda 3', 'pvresize /dev/sda3']) f.replies.set(argv, { stdout: 'ok' });
    f.replies.set('lvextend -l +100%FREE /dev/mapper/vg0-root', { stdout: 'Logical volume extended' });
    f.replies.set('resize2fs /dev/mapper/vg0-root', { stdout: 'resized' });
    return f;
  };

  test('describe lists running QEMU guests only', () => {
    const r = growDisk.describe(lab().ctx);
    expect(r.targets).toEqual(['pve:qemu:101']);
    expect(r.snapshot).toBe(true);
    expect(growDisk.describe(fake([]).ctx).unavailable).toBe('No running VMs');
  });

  test('plans read-only, then snapshot → resize → guest steps, result 750 → 1000 GB', async () => {
    const f = lab();
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: '1000' });
    expect(f.writes).toEqual([]);
    expect(f.execs).toEqual([`101: ${LSBLK.join(' ')}`, `101: ${FINDMNT.join(' ')}`, `101: ${BY_ID.join(' ')}`]);
    expect(planned.plan.params).toEqual({ size: 1000 });
    expect(planned.plan.blockers).toBeUndefined();
    const name = snapshotIn(planned.plan.steps[1]?.command);
    expect(name).toMatch(/^kw-20261102-090500-[0-9a-f]{4}$/);
    expect(planned.plan.steps.map((s) => [s.where, s.command])).toEqual([
      ['guest', 'lsblk -J -b -o NAME,PATH,TYPE,SIZE,SERIAL'],
      ['hypervisor', `qm snapshot 101 ${name}`],
      ['hypervisor', 'qm resize 101 scsi0 1000G'],
      ['guest', 'growpart /dev/sda 3'],
      ['guest', 'pvresize /dev/sda3'],
      ['guest', 'lvextend -l +100%FREE /dev/mapper/vg0-root'],
      ['guest', 'resize2fs /dev/mapper/vg0-root'],
    ]);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    // The resize carries the size the guest saw, so Proxmox refuses if scsi0 is a different disk.
    expect(f.writes).toEqual([
      `snapshot ${name} "Keepwatch before grow-disk" 101`,
      `resize 101 scsi0 1000G expect ${GB750}`,
    ]);
    expect(f.logs).toContain('Logical volume extended');
    expect(await planned.result?.(f.ctx)).toBe('750 → 1000 GB');
  });

  test('a failing guest step rolls back to the snapshot and starts the guest again', async () => {
    const f = lab();
    f.replies.set('pvresize /dev/sda3', { exitCode: 5, stderr: 'Device busy' });
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    const name = snapshotIn(planned.plan.steps[1]?.command);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: false, error: 'pvresize exited 5: Device busy' });
    // A disk-only rollback leaves the VM stopped; it was running, so it comes back.
    expect(f.writes.slice(-2)).toEqual([`rollback ${name} 101`, 'start 101']);
  });

  test('undo restarts only if Proxmox says the guest is running right before the rollback', async () => {
    const f = lab();
    f.replies.set('pvresize /dev/sda3', { exitCode: 5, stderr: 'Device busy' });
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    const name = snapshotIn(planned.plan.steps[1]?.command);
    // The collector still says "ok", but the guest went down during the run.
    f.stopped.add(101);
    expect((await runSteps(f.ctx, planned.steps)).ok).toBe(false);
    expect(f.writes.at(-1)).toBe(`rollback ${name} 101`);
  });

  test('without a verified disk identity it blocks; the run re-checks the disk before changing anything', async () => {
    const bare = lab();
    bare.replies.set(LSBLK.join(' '), { stdout: lvm.replace('"serial":"drive-scsi0",', '') });
    expect((await growDisk.plan(bare.ctx, 'pve:qemu:101', { size: 1000 })).plan.blockers).toEqual([
      'Disk identity unknown',
    ]);

    const f = lab();
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    expect(planned.plan.steps[0]?.label).toBe('Check disk identity');
    // Between plan and run, another disk took /dev/sda.
    f.replies.set(LSBLK.join(' '), { stdout: lvm.replace('drive-scsi0', 'drive-scsi1') });
    expect(await runSteps(f.ctx, planned.steps)).toEqual({
      ok: false,
      error: '/dev/sda changed since the plan; nothing changed',
    });
    expect(f.writes).toEqual([]);
  });

  test('a disk known only by its by-id link is re-resolved at run time', async () => {
    const f = lab();
    f.replies.set(LSBLK.join(' '), { stdout: lvm.replace('"serial":"drive-scsi0",', '') });
    f.replies.set(BY_ID.join(' '), { stdout: 'scsi-0QEMU_QEMU_HARDDISK_drive-scsi0 ../../sda\n' });
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    expect(planned.plan.blockers).toBeUndefined();
    // Same size, no serial, but the link now says /dev/sda is another Proxmox disk.
    f.replies.set(BY_ID.join(' '), { stdout: 'scsi-0QEMU_QEMU_HARDDISK_drive-scsi1 ../../sda\n' });
    expect(await runSteps(f.ctx, planned.steps)).toEqual({
      ok: false,
      error: '/dev/sda changed since the plan; nothing changed',
    });
    expect(f.writes).toEqual([]);
  });

  test('undo fails when the guest does not start after the rollback', async () => {
    const f = lab();
    f.replies.set('pvresize /dev/sda3', { exitCode: 5, stderr: 'Device busy' });
    f.failTasks.add('UPID:start:101');
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    await expect(runSteps(f.ctx, planned.steps)).rejects.toThrow('the guest did not start');
  });

  test('a failed snapshot task stops before the resize', async () => {
    const f = lab();
    const planned = await growDisk.plan(f.ctx, 'pve:qemu:101', { size: 1000 });
    f.failTasks.add(`UPID:snapshot ${snapshotIn(planned.plan.steps[1]?.command)} "Keepwatch before grow-disk":101`);
    expect((await runSteps(f.ctx, planned.steps)).ok).toBe(false);
    expect(f.writes.some((w) => w.startsWith('resize'))).toBe(false);
  });

  test('blockers: agent off, unrecognised layout', async () => {
    const off = lab();
    off.agentOff.add(101);
    const a = await growDisk.plan(off.ctx, 'pve:qemu:101', { size: 1000 });
    expect(a.plan.blockers).toEqual(['Guest agent off']);
    expect(a.steps).toEqual([]);
    const odd = lab();
    odd.replies.set(FINDMNT.join(' '), {
      stdout: JSON.stringify({ filesystems: [{ source: '/dev/sda2', fstype: 'ext4' }] }),
    });
    expect((await growDisk.plan(odd.ctx, 'pve:qemu:101', { size: 1000 })).plan.blockers).toEqual([
      'Disk layout not recognised',
    ]);
  });

  test('strict params and targets', async () => {
    const f = lab();
    const refuse = async (
      hostId: string,
      params: Record<string, string | number | string[]>,
      status: ActionError['status'],
    ) => {
      const error = await growDisk.plan(f.ctx, hostId, params).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ActionError);
      expect((error as ActionError).status).toBe(status);
    };
    await refuse('pve:qemu:101', { size: 750 }, 400); // not a grow
    await refuse('pve:qemu:101', { size: 500 }, 400);
    await refuse('pve:qemu:101', { size: '1000G' }, 400);
    await refuse('pve:qemu:101', { size: '1e3' }, 400);
    await refuse('pve:qemu:101', { size: 1000.5 }, 400);
    await refuse('pve:qemu:101', { size: ['1000'] }, 400);
    await refuse('pve:qemu:101', { size: 1000, disk: 'scsi1' }, 400);
    await refuse('pve:qemu:102', { size: 1000 }, 400); // stopped
    await refuse('pve:lxc:200', { size: 1000 }, 404);
    await refuse('pve:node:alpha', { size: 1000 }, 404);
    await refuse('pve:qemu:999', { size: 1000 }, 404);
  });
});

describe('free-space', () => {
  const lab = () => {
    const f = fake([host(101)]);
    f.replies.set(DRY.docker.join(' '), {
      stdout: [
        '{"Type":"Images","Reclaimable":"20GB (60%)"}',
        '{"Type":"Containers","Reclaimable":"0B"}',
        '{"Type":"Local Volumes","Reclaimable":"90GB"}',
        '{"Type":"Build Cache","Reclaimable":"10MB"}',
      ].join('\n'),
    });
    f.replies.set(DRY.journal.join(' '), { stdout: 'Archived and active journals take up 3.5G in the file system.' });
    f.replies.set(DRY.apt.join(' '), { exitCode: 1, stderr: 'du: cannot access' });
    f.replies.set(DRY.free.join(' '), (count) => ({ stdout: `Avail\n${count === 1 ? 10 * GIB : 33 * GIB}\n` }));
    for (const argv of Object.values(CLEAN)) f.replies.set(argv.join(' '), { stdout: 'done' });
    return f;
  };

  test('dry run lists only what applies; steps never prune volumes', async () => {
    const f = lab();
    const planned = await freeSpace.plan(f.ctx, 'pve:qemu:101', {});
    expect(planned.plan.dryRun).toEqual([
      { label: 'Unused images', bytes: 20e9 },
      { label: 'Old journal logs', bytes: 3.5 * GIB },
    ]);
    expect(planned.plan.steps.map((s) => s.command)).toEqual([
      'df -B1 --output=avail /',
      'docker image prune -af --filter until=168h',
      'journalctl --vacuum-time=14d',
    ]);
    expect(planned.plan.snapshot).toBe(false);
    expect(await runSteps(f.ctx, planned.steps)).toEqual({ ok: true });
    expect(f.execs.join('\n')).not.toContain('volume');
    expect(await planned.result?.(f.ctx)).toBe('23 GB freed');
  });

  test('nothing worth freeing and agent off are blockers', async () => {
    const empty = fake([host(101)]);
    expect((await freeSpace.plan(empty.ctx, 'pve:qemu:101', {})).plan.blockers).toEqual(['Nothing worth freeing']);
    const off = lab();
    off.agentOff.add(101);
    expect((await freeSpace.plan(off.ctx, 'pve:qemu:101', {})).plan.blockers).toEqual(['Guest agent off']);
    expect(off.execs).toEqual([]);
  });

  test('refuses unknown params', async () => {
    await expect(freeSpace.plan(lab().ctx, 'pve:qemu:101', { volumes: 'yes' })).rejects.toThrow('Unknown parameter');
  });
});
