import type { BackupItem } from '@keepwatch/shared';
import { type ReactNode, useState } from 'react';
import { useActions } from '../../api/queries';
import { Icon } from '../Icon';
import {
  type CloudMode,
  cloudRunner,
  cloudSheetTarget,
  cloudSwitchState,
  switchMode,
  syncEnabled,
} from './cloudSwitch';
import { RunbookSheet, type SheetTarget } from './RunbookSheet';

export interface CloudBackupControls {
  runner: ReturnType<typeof cloudRunner>;
  open: (item: BackupItem, mode: CloudMode) => void;
  sheet: ReactNode;
}

/**
 * One `cloud-backup` sheet per page. The switch and Sync now only open the plan preview (rclone dry run, command,
 * risk); the sync runs after the owner's Approve & run.
 */
export function useCloudBackup(): CloudBackupControls {
  const { data } = useActions();
  const runbooks = data?.runbooks ?? [];
  const runner = cloudRunner(runbooks);
  const [target, setTarget] = useState<SheetTarget | null>(null);
  const open = (item: BackupItem, mode: CloudMode) => {
    if (runner.runner) setTarget(cloudSheetTarget(runner.runner, item.id, mode));
  };
  const sheet = (
    <RunbookSheet
      target={target}
      runbooks={runbooks}
      enabled={data?.enabled ?? false}
      onClose={() => setTarget(null)}
    />
  );
  return { runner, open, sheet };
}

export function CloudSwitch({
  item,
  cloud,
  onDetails,
}: {
  item: BackupItem;
  cloud: CloudBackupControls;
  onDetails?: () => void;
}) {
  const state = cloudSwitchState(item, cloud.runner);
  const enabled = syncEnabled(item);
  if (!state.usable) {
    if (!onDetails) return <small>{state.hint}</small>;
    return (
      <button
        type="button"
        className="kw-cloud-help"
        title={state.title}
        aria-label={`Cloud backup for ${item.name} · ${state.hint}. Show details`}
        onClick={onDetails}
      >
        {item.cloudReady ? 'Details' : 'Set up'}
      </button>
    );
  }
  return (
    <span className="sw-wrap" title={state.title}>
      <button
        type="button"
        className={`sw${enabled ? ' on' : ''}`}
        role="switch"
        aria-checked={enabled}
        aria-label={`Cloud backup for ${item.name}`}
        onClick={() => cloud.open(item, switchMode(enabled))}
      >
        <i />
      </button>
    </span>
  );
}

/** Small "Sync now" icon button for a switched-on item. */
export function SyncNow({ item, cloud }: { item: BackupItem; cloud: CloudBackupControls }) {
  if (!syncEnabled(item) || !cloudSwitchState(item, cloud.runner).usable) return null;
  return (
    <button
      type="button"
      className="xbtn sm"
      title="Sync now"
      aria-label={`Sync ${item.name} to cloud now`}
      onClick={() => cloud.open(item, 'run-now')}
    >
      <Icon name="sync" size={15} />
    </button>
  );
}
