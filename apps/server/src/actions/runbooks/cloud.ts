/**
 * Runbook: cloud-backup. Owner: Builder P.
 *
 * rclone runs inside the configured runner guest (QEMU guest agent) and syncs one configured backup item's source
 * folder into `<remote>/<item folder>`, Keepwatch's own prefix. Modes:
 * - enable: dry run first (shown in the plan), then switch the item on and run its first sync.
 * - disable: switch the item off. Only future syncs stop: nothing remote is deleted.
 * - run-now: sync an enabled item now (the daily schedule asks for this, pre-approved by enabling the item).
 * Only `rclone sync` ever runs (never delete/purge), with argv built from config, never from free-form params.
 */
import type { Runbook } from '@keepwatch/shared';
import { type CloudBackup, type CloudItem, itemFolder, parseSync, syncArgv } from '../../cloud';
import type { ExecStep, GuestTarget, RunbookImpl } from '../types';
import { AGENT_OFF, blocked, invalid, onlyParams, planned, runningVms, show, vmTarget } from './disk';

const MODES = ['enable', 'disable', 'run-now'] as const;
type Mode = (typeof MODES)[number];

/** Guest exec caps a command at 30 min; a long first sync carries on where it stopped on the next run. */
const SYNC_MS = 30 * 60_000;
const DRY_RUN_MS = 10 * 60_000;

const info: Runbook = {
  id: 'cloud-backup',
  name: 'Cloud backup',
  icon: 'cloud',
  why: 'Off-site copy via rclone',
  risk: 'low',
  targets: [],
  params: [],
  snapshot: false,
};

export function formatBytes(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

/** ": <last output line>" for an error message, or "". */
function tailNote(out: { stdout: string; stderr: string }) {
  const line = (out.stderr.trim() || out.stdout.trim()).split('\n').at(-1)?.trim();
  return line ? `: ${line.slice(-120)}` : '';
}

export function cloudBackupRunbook(cloud: CloudBackup): RunbookImpl {
  const { config } = cloud;
  const runbook = (): Runbook => ({
    ...info,
    params: [
      {
        key: 'item',
        label: 'Item',
        kind: 'select',
        required: true,
        options: config.items.map((item) => ({ value: item.id, label: itemFolder(item.id) })),
      },
      {
        key: 'mode',
        label: 'Mode',
        kind: 'select',
        required: true,
        default: 'run-now',
        options: [
          { value: 'enable', label: 'Turn on' },
          { value: 'disable', label: 'Turn off' },
          { value: 'run-now', label: 'Sync now' },
        ],
      },
    ],
  });

  /** Sync one item, recording the result in the cloud history either way. */
  const syncStep = (target: GuestTarget, item: CloudItem, synced: (bytes?: number) => void): ExecStep => {
    const argv = syncArgv(config, item);
    return {
      label: 'Sync to cloud',
      where: 'guest',
      command: show(argv),
      run: async (ctx) => {
        const startedAt = ctx.now().toISOString();
        try {
          const out = await ctx.guest.run(target, argv, SYNC_MS);
          const output = `${out.stdout}\n${out.stderr}`;
          for (const line of output.split('\n').filter((l) => l.trim())) ctx.log(line);
          if (out.exitCode !== 0) throw new Error(`rclone exited ${out.exitCode}${tailNote(out)}`);
          const { bytes } = parseSync(output);
          cloud.record({ item: item.id, startedAt, finishedAt: ctx.now().toISOString(), ok: true, bytes });
          synced(bytes);
        } catch (error) {
          const note = error instanceof Error ? error.message : 'Sync failed';
          cloud.record({ item: item.id, startedAt, finishedAt: ctx.now().toISOString(), ok: false, note });
          throw error;
        }
      },
    };
  };

  return {
    id: 'cloud-backup',
    describe(ctx) {
      const base = runbook();
      if (!config.enabled || !config.runner) return { ...base, unavailable: 'Cloud backup off' };
      if (!config.items.length) return { ...base, unavailable: 'No items configured' };
      const runner = runningVms(ctx).find((host) => host.id === config.runner);
      if (!runner) return { ...base, unavailable: 'Runner not running' };
      return { ...base, targets: [runner.id] };
    },

    async plan(ctx, hostId, params) {
      onlyParams(params, ['item', 'mode']);
      const { item: itemId, mode = 'run-now' } = params;
      if (typeof itemId !== 'string') invalid('Pick an item');
      if (typeof mode !== 'string' || !MODES.includes(mode as Mode)) invalid('Mode must be enable, disable or run-now');
      if (!config.enabled || hostId !== config.runner) invalid('Not the cloud backup runner');
      const item = cloud.item(itemId);
      if (!item) invalid('Not a cloud backup item');
      const clean = { item: item.id, mode };
      const target = vmTarget(ctx, hostId);
      const on = cloud.enabled(item.id);

      if (mode === 'disable') {
        if (!on) return blocked(info, hostId, clean, 'Already off');
        const steps: ExecStep[] = [
          {
            label: 'Stop syncing, keep cloud copy',
            where: 'keepwatch',
            run: async () => cloud.setEnabled(item.id, false),
            undo: async () => cloud.setEnabled(item.id, true),
          },
        ];
        return {
          plan: planned(info, hostId, clean, steps, { estimate: 1 }),
          steps,
          result: async () => 'Off · cloud copy kept',
        };
      }

      if (mode === 'enable' && on) return blocked(info, hostId, clean, 'Already on');
      if (mode === 'run-now' && !on) return blocked(info, hostId, clean, 'Cloud backup is off');
      if (!(await ctx.guest.available(target))) return blocked(info, hostId, clean, AGENT_OFF);

      // Read-only checks inside the runner: the source exists and isn't empty (an empty or unmounted source would
      // make the sync empty the cloud copy), then rclone's own dry run.
      const listed = await ctx.guest.run(
        target,
        ['find', item.source, '-mindepth', '1', '-maxdepth', '1', '-print', '-quit'],
        20_000,
      );
      if (listed.exitCode !== 0) return blocked(info, hostId, clean, 'Source folder missing');
      if (!listed.stdout.trim()) return blocked(info, hostId, clean, 'Source folder is empty');
      const dry = await ctx.guest.run(target, syncArgv(config, item, true), DRY_RUN_MS);
      if (dry.exitCode === 127) return blocked(info, hostId, clean, 'rclone not installed');
      if (dry.exitCode !== 0) {
        return blocked(info, hostId, clean, `Dry run failed${tailNote(dry)}`);
      }
      const stats = parseSync(`${dry.stdout}\n${dry.stderr}`, dry.truncated);

      let bytes: number | undefined;
      const sync = syncStep(target, item, (value) => {
        bytes = value;
      });
      const steps: ExecStep[] = [
        ...(mode === 'enable'
          ? [
              {
                label: 'Turn on daily sync',
                where: 'keepwatch' as const,
                run: async () => cloud.setEnabled(item.id, true),
                undo: async () => cloud.setEnabled(item.id, false),
              },
            ]
          : []),
        sync,
      ];
      const dryRun = [
        { label: 'To upload', count: stats.files, bytes: stats.bytes },
        ...(stats.deletes ? [{ label: 'Moved to _removed', count: stats.deletes }] : []),
      ];
      return {
        plan: planned(info, hostId, clean, steps, {
          dryRun,
          estimate: Math.min(SYNC_MS / 1000, 30 + Math.round((stats.bytes ?? 0) / 5e6)),
        }),
        steps,
        result: async () => {
          const synced = bytes ? `${formatBytes(bytes)} synced` : 'Synced';
          return mode === 'enable' ? `On · ${synced}` : synced;
        },
      };
    },
  };
}

/** Lead wiring: `runbooks: [...runbooks, ...cloudRunbooks(cloud)]` in the engine options. */
export const cloudRunbooks = (cloud: CloudBackup): RunbookImpl[] => [cloudBackupRunbook(cloud)];
