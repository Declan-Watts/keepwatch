import type { BackupItem, Runbook } from '@keepwatch/shared';
import type { SheetTarget } from './RunbookSheet';

export type CloudMode = 'enable' | 'disable' | 'run-now';

export interface CloudSwitchState {
  /** The switch can be tapped (it opens the plan preview, never syncs directly). */
  usable: boolean;
  /** Short line under a disabled switch. */
  hint?: string;
  /** Tooltip with the reason. */
  title: string;
}

/** The runner host from the `cloud-backup` runbook (its first target), or why there is none. */
export function cloudRunner(runbooks: readonly Runbook[]): { runner?: string; reason?: string } {
  const runbook = runbooks.find((r) => r.id === 'cloud-backup');
  if (!runbook) return { reason: 'Cloud backup not set up' };
  if (runbook.unavailable) return { reason: runbook.unavailable };
  const runner = runbook.targets[0];
  return runner ? { runner } : { reason: 'No runner host' };
}

/** Older responses and the original demo fixtures use the coverage flag for the switch. */
export function syncEnabled(item: Pick<BackupItem, 'cloud' | 'cloudSync'>) {
  return item.cloudSync ?? item.cloud === true;
}

export function cloudSwitchState(
  item: Pick<BackupItem, 'cloud' | 'cloudReady' | 'cloudSync'>,
  runner: { runner?: string; reason?: string },
): CloudSwitchState {
  if (!item.cloudReady) return { usable: false, hint: 'Not set up', title: "Cloud backup isn't set up yet" };
  if (!runner.runner) return { usable: false, hint: 'Unavailable', title: runner.reason ?? 'Unavailable' };
  return { usable: true, title: syncEnabled(item) ? 'Turn cloud backup off' : 'Turn cloud backup on' };
}

/** Sheet target for the plan preview: straight to the dry run, the owner approves before anything runs. */
export function cloudSheetTarget(runner: string, itemId: string, mode: CloudMode): SheetTarget {
  return { runbookId: 'cloud-backup', hostId: runner, params: { item: itemId, mode }, autoPlan: true };
}

/** Flipping the switch asks for the opposite of its current state. */
export const switchMode = (on: boolean): CloudMode => (on ? 'disable' : 'enable');
