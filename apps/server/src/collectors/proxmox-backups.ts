import type { BackupDestination, BackupItem, BackupJob, BackupsView, HostDetail } from '@keepwatch/shared';
import { calendarDay, iso, recentDays } from '../time';
import { batch, flag, num, type RecordData, record, records, str } from './http';
import type { PveGet } from './proxmox';

export interface PveNode {
  name: string;
  path: string;
  hosts: HostDetail[];
  tasks: RecordData[];
  storage: RecordData[];
  online: boolean;
}

type Storage = BackupDestination & { path: string; active: boolean };
interface Copy {
  vmid: number;
  time: number;
  storage: string;
  size?: number;
}

function scheduleFor(schedules: RecordData[], vmid: number, node: string | undefined, pools: Map<string, Set<number>>) {
  return schedules.filter((job) => {
    if (job.enabled !== undefined && !flag(job.enabled)) return false;
    if (job.node && job.node !== node) return false;
    const excludes = String(job.exclude ?? '').split(/[,\s]+/);
    if (excludes.includes(String(vmid))) return false;
    if (flag(job.all)) return true;
    const include = String(job.vmid ?? '').split(/[,\s]+/);
    if (include.some(Boolean)) return include.includes(String(vmid));
    return pools.get(str(job.pool) ?? '')?.has(vmid);
  });
}

function destinations(nodes: PveNode[]): Storage[] {
  const byId = new Map<string, Storage>();
  for (const node of nodes) {
    for (const row of node.storage) {
      const name = str(row.storage);
      if (
        !name ||
        !String(row.content ?? '')
          .split(/[,\s]+/)
          .includes('backup')
      )
        continue;
      const shared = flag(row.shared);
      const id = shared ? `pve:backup:${name}` : `pve:backup:${node.name}:${name}`;
      const active = flag(row.active);
      if (byId.get(id)?.active) continue;
      byId.set(id, {
        id,
        name,
        kind: 'pve-storage',
        path: `${node.path}/storage/${encodeURIComponent(name)}/content?content=backup`,
        usage: { used: num(row.used) ?? 0, total: num(row.total) ?? 0 },
        note: shared ? undefined : node.name,
        active,
      });
    }
  }
  return [...byId.values()];
}

export interface BackupLog {
  ok: boolean;
  started: number[];
  finished: number[];
  storage?: string;
}

function parseTaskLog(rows: RecordData[]): BackupLog {
  const parsed: BackupLog = { ok: false, started: [], finished: [] };
  for (const { t } of rows) {
    if (typeof t !== 'string') continue;
    if (/^TASK OK\s*$/.test(t)) parsed.ok = true;
    const started = /(?:^|\s)Starting Backup of VM (\d+)\b/i.exec(t)?.[1];
    const finished = /(?:^|\s)Finished Backup of VM (\d+)\b/i.exec(t)?.[1];
    if (started) parsed.started.push(Number(started));
    if (finished) parsed.finished.push(Number(finished));
    parsed.storage ??= /(?:^|\s)--storage[= ]+([\w.-]+)/.exec(t)?.[1];
  }
  return parsed;
}

function taskOutcome(
  upid: string,
  row: RecordData,
  log: BackupLog | undefined,
  hosts: HostDetail[],
  stores: Storage[],
) {
  const time = num(row.starttime);
  if (!time || time < 0) return;
  const end = num(row.endtime);
  const statusText = str(row.status);
  const status =
    statusText === 'OK' || log?.ok ? 'ok' : end || (statusText && statusText !== 'running') ? 'failed' : 'running';
  const done = new Set(log?.finished);
  const guests = new Set([...(log?.started ?? []), ...done]);
  const id = num(row.id);
  if (id !== undefined && id > 0) guests.add(id);
  if (status === 'ok') for (const vmid of guests) done.add(vmid);
  const archiveStore = stores.find(({ name }) => name === log?.storage)?.name;
  const names = [...guests].map((vmid) => hosts.find((host) => host.vmid === vmid)?.name ?? `Guest ${vmid}`);
  const job: BackupJob = {
    id: upid,
    time: iso(time),
    status,
    item: names.length < 4 ? names.join(', ') || 'Proxmox backup' : `${names.length} guests`,
    destination: archiveStore ?? 'Unknown storage',
    durationSeconds: end && end >= time ? end - time : undefined,
  };
  return {
    job,
    copies: [...done].map((vmid) => ({ vmid, time: end ?? time })),
    failed: status === 'failed' ? [...guests].filter((vmid) => !done.has(vmid)) : [],
  };
}

export async function collectBackups(
  get: PveGet,
  nodes: PveNode[],
  hosts: HostDetail[],
  schedules: RecordData[],
  now: Date,
  cache: Map<string, BackupLog>,
  timeZone = 'UTC',
): Promise<{ view: BackupsView; incomplete: boolean }> {
  const stores = destinations(nodes);
  let incomplete = nodes.some(({ online }) => !online);
  let scheduleIncomplete = false;
  const poolNames = [
    ...new Set(schedules.flatMap((job) => (typeof job.pool === 'string' && job.pool ? [job.pool] : []))),
  ];
  const pools = new Map(
    await batch(poolNames, 3, async (id): Promise<[string, Set<number>]> => {
      try {
        const pool = await get(`/pools/${encodeURIComponent(id)}`, record);
        const members = records.safeParse(pool.members).data ?? [];
        return [
          id,
          new Set(
            members.flatMap(({ vmid }) => {
              const value = num(vmid);
              return value === undefined ? [] : [value];
            }),
          ),
        ];
      } catch {
        scheduleIncomplete = true;
        return [id, new Set<number>()];
      }
    }),
  );

  const inventories = await batch(stores, 3, async (store): Promise<Copy[]> => {
    if (!store.active) {
      incomplete = true;
      return [];
    }
    try {
      const volumes = await get(store.path, records);
      return volumes.flatMap((row) => {
        const vmid = num(row.vmid);
        const time = num(row.ctime);
        return vmid && time && time > 0 ? [{ vmid, time, storage: store.name, size: num(row.size) }] : [];
      });
    } catch {
      incomplete = true;
      return [];
    }
  });
  const tasks = new Map<string, { node: PveNode; row: RecordData }>();
  for (const node of nodes) {
    for (const row of node.tasks) {
      const upid = str(row.upid);
      if (upid) tasks.set(upid, { node, row });
    }
  }
  for (const upid of cache.keys()) if (!tasks.has(upid)) cache.delete(upid);
  const runs = await batch([...tasks], 4, async ([upid, { node, row }]) => {
    let log = cache.get(upid);
    if (!log) {
      try {
        log = parseTaskLog(await get(`${node.path}/tasks/${encodeURIComponent(upid)}/log?limit=10000`, records));
        if (num(row.endtime)) cache.set(upid, log);
      } catch {
        incomplete = true;
      }
    }
    return taskOutcome(upid, row, log, hosts, stores);
  });

  const inventory = inventories.flat();
  const observed = [...inventory, ...runs.flatMap((run) => run?.copies ?? [])];
  const nights = recentDays(now, timeZone, 14);
  const items: BackupItem[] = [];
  for (const host of hosts) {
    if (!host.vmid) continue;
    const latestArchive = inventory.filter((copy) => copy.vmid === host.vmid).sort((a, b) => b.time - a.time);
    const successes = observed.filter((copy) => copy.vmid === host.vmid).sort((a, b) => b.time - a.time);
    const latest = successes[0];
    const localCopies = [...new Set(latestArchive.map(({ storage }) => storage))];
    const successfulDays = new Set(successes.map(({ time }) => calendarDay(new Date(time * 1000), timeZone)));
    const planned = scheduleFor(
      schedules,
      host.vmid,
      nodes.find((node) => node.hosts.some(({ id }) => id === host.parentId))?.name,
      pools,
    );
    const targets = [...new Set(planned.map((job) => str(job.storage)).filter(Boolean))];
    const schedule = [...new Set(planned.map((job) => str(job.schedule)).filter(Boolean))];
    const vmid = host.vmid;
    const failed =
      latest && runs.some((run) => run?.failed.includes(vmid) && Date.parse(run.job.time) > latest.time * 1000);
    items.push({
      id: `backup:${host.id}`,
      hostId: host.id,
      name: host.name,
      vmid: host.vmid,
      group: host.kind === 'lxc' ? 'Containers' : 'Virtual machines',
      sizeBytes: latestArchive[0]?.size,
      localCopies,
      cloud: false,
      lastGood: latest ? iso(latest.time) : undefined,
      status: localCopies.length ? (failed ? 'warn' : 'ok') : incomplete ? 'unknown' : latest ? 'warn' : 'crit',
      nights: nights.map((day) => (successfulDays.has(day) ? '1' : '0')).join(''),
      schedule: schedule.length ? schedule.join(', ') : undefined,
      note: planned.length
        ? `Scheduled backup${targets.length ? ` to ${targets.join(', ')}` : ''}${schedule.length ? ` (${schedule.join(', ')})` : ''}`
        : undefined,
    });
  }
  return {
    incomplete: incomplete || scheduleIncomplete,
    view: {
      items,
      jobs: runs.flatMap((run) => (run ? [run.job] : [])).sort((a, b) => b.time.localeCompare(a.time)),
      destinations: stores.map(({ path: _path, active: _active, ...store }) => store),
    },
  };
}
