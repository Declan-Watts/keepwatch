/**
 * Browser-demo `cloud-backup` runbook: the same plan shape the server builds (rclone dry run, exact command, steps),
 * and on a finished run the switch, off-site count and Jobs update. Invented runner, paths and remote only.
 */
import type { DemoSet } from '@keepwatch/fixtures';
import type { ActionPlan, ActionRun, Runbook } from '@keepwatch/shared';
import { formatBytes } from '../lib/format';
import { getDemoBackups, setDemoCloud } from './demoStore';

const RUNNER = 'rclone';
const REMOTE = 'gdrive:keepwatch';
const MODES = ['enable', 'disable', 'run-now'] as const;
type Mode = (typeof MODES)[number];

export function demoCloudRunbook(set: DemoSet): Runbook {
  return {
    id: 'cloud-backup',
    name: 'Cloud backup',
    icon: 'cloud',
    why: 'Off-site copy via rclone',
    risk: 'low',
    targets: [RUNNER],
    params: [
      {
        key: 'item',
        label: 'Item',
        kind: 'select',
        required: true,
        options: getDemoBackups(set)
          .items.filter((b) => b.cloudReady)
          .map((b) => ({ value: b.id, label: b.name })),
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
    snapshot: false,
  };
}

const syncCommand = (item: string) =>
  `rclone sync /srv/backups/${item} ${REMOTE}/${item} --backup-dir ${REMOTE}/_removed/${item} --fast-list --transfers 4 --bwlimit 20M`;

const modeOf = (plan: Pick<ActionPlan, 'params'>): Mode | undefined => MODES.find((m) => m === plan.params.mode);

/** The plan body (no id or expiry). First sync copies the whole item; later syncs a small delta. */
export function demoCloudPlan(
  set: DemoSet,
  hostId: string,
  params: ActionPlan['params'],
): Omit<ActionPlan, 'id' | 'expiresAt'> {
  const item = getDemoBackups(set).items.find((b) => b.id === params.item);
  const mode = MODES.find((m) => m === params.mode);
  const clean = { item: String(params.item ?? ''), mode: mode ?? '' };
  const base = { runbookId: 'cloud-backup' as const, hostId, params: clean, risk: 'low' as const, snapshot: false };
  const blocker =
    hostId !== RUNNER
      ? 'Not the cloud backup runner'
      : !item?.cloudReady
        ? 'Not a cloud backup item'
        : !mode
          ? 'Mode must be enable, disable or run-now'
          : mode === 'enable' && item.cloud
            ? 'Already on'
            : mode !== 'enable' && !item.cloud
              ? mode === 'disable'
                ? 'Already off'
                : 'Cloud backup is off'
              : undefined;
  if (blocker || !item) return { ...base, steps: [], blockers: [blocker ?? 'Not a cloud backup item'] };

  if (mode === 'disable') {
    return { ...base, steps: [{ label: 'Stop syncing, keep cloud copy', where: 'keepwatch' }], estimate: 1 };
  }
  const size = item.sizeBytes ?? 0;
  const bytes = Math.round(mode === 'enable' ? size : size * 0.02);
  const files = Math.max(1, Math.round(bytes / (mode === 'enable' ? 6e6 : 3e6)));
  return {
    ...base,
    steps: [
      ...(mode === 'enable' ? [{ label: 'Turn on daily sync', where: 'keepwatch' as const }] : []),
      { label: 'Sync to cloud', where: 'guest', command: syncCommand(item.id) },
    ],
    dryRun: [
      { label: 'To upload', count: files, bytes },
      ...(mode === 'run-now' ? [{ label: 'Moved to _removed', count: 3 }] : []),
    ],
    estimate: Math.min(1800, 30 + Math.round(bytes / 5e6)),
  };
}

/** A finished demo run: flip the switch and add the job row. Returns the result line. */
export function finishDemoCloud(set: DemoSet, plan: ActionPlan, run: ActionRun): string | undefined {
  const mode = modeOf(plan);
  const itemId = String(plan.params.item ?? '');
  if (run.status !== 'done' || !mode) return undefined;
  if (mode === 'disable') {
    setDemoCloud(set, itemId, false);
    return 'Off · cloud copy kept';
  }
  const item = getDemoBackups(set).items.find((b) => b.id === itemId);
  const bytes = plan.dryRun?.[0]?.bytes;
  const finished = run.finishedAt ? new Date(run.finishedAt) : new Date();
  const started = run.startedAt ? Date.parse(run.startedAt) : finished.getTime();
  setDemoCloud(set, itemId, true, {
    id: `cloud:${run.id}`,
    time: `${String(finished.getHours()).padStart(2, '0')}:${String(finished.getMinutes()).padStart(2, '0')}`,
    item: item?.name ?? itemId,
    destination: 'Google Drive',
    sizeBytes: bytes,
    durationSeconds: Math.max(1, Math.round((finished.getTime() - started) / 1000)),
    status: 'ok',
  });
  const synced = bytes ? `${formatBytes(bytes)} synced` : 'Synced';
  return mode === 'enable' ? `On · ${synced}` : synced;
}
