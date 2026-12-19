import type { BackupItem } from '@keepwatch/shared';
import { itemLabel, nightHistory, nightOffsets, uncovered } from '../lib/backupCoverage';
import { formatBytes, formatTimeAgo } from '../lib/format';
import { type CloudBackupControls, CloudSwitch, SyncNow } from './actions/CloudBackup';
import { Icon } from './Icon';

type OpenItem = (item: BackupItem) => void;
export function NightStrip({ item }: { item: BackupItem }) {
  const state = nightHistory(item.nights);
  const names = { copy: 'Copy recorded', none: 'No copy recorded', unknown: 'No data' };
  const label = nightOffsets.map(
    (offset, i) =>
      `${offset === 0 ? 'Today' : offset === -1 ? 'Yesterday' : `${-offset} nights ago`} · ${names[state[i] ?? 'unknown']}`,
  );
  return (
    <span className="kw-night-strip" role="img" aria-label={label.join(', ')}>
      {nightOffsets.map((offset, index) => (
        <i key={offset} title={label[index]} data-status={state[index]} />
      ))}
    </span>
  );
}

function ItemID({ item }: { item: BackupItem }) {
  return (
    <span className="kw-item-id">
      <span className="kw-backup-icon" data-gap={uncovered(item)}>
        <Icon name={item.vmid != null ? 'server' : item.group === 'NAS shares' ? 'file' : 'folder'} size={18} />
      </span>
      <span>
        <b>{itemLabel(item)}</b>
        <small>{formatBytes(item.sizeBytes)}</small>
      </span>
    </span>
  );
}

export const lastGood = (item: BackupItem) => (item.lastGood ? formatTimeAgo(item.lastGood) : 'No record');
export const locations = (item: BackupItem) =>
  item.localCopies.length ? item.localCopies.join(', ') : item.status === 'unknown' ? 'Unknown' : 'None';

export function BackupRow({ item, cloud, open }: { item: BackupItem; cloud: CloudBackupControls; open: OpenItem }) {
  return (
    <div className="kw-backup-row">
      <button type="button" className="kw-backup-open" onClick={() => open(item)} title={item.note}>
        <ItemID item={item} />
        <span className="kw-backup-last">
          <b title={item.lastGood}>{lastGood(item)}</b>
          <small>{[locations(item), item.schedule].filter(Boolean).join(' · ')}</small>
        </span>
        <NightStrip item={item} />
        {item.cloud ? (
          <span className="kw-cover-good">Off-site</span>
        ) : uncovered(item) ? (
          <span className="kw-cover-gap" title="No copy recorded">
            No copy
          </span>
        ) : (
          <span className="kw-cover-local">{item.localCopies.length ? 'Local' : 'Unknown'}</span>
        )}
      </button>
      <span className="kw-cloud-tools">
        <SyncNow item={item} cloud={cloud} />
        <CloudSwitch item={item} cloud={cloud} onDetails={() => open(item)} />
      </span>
    </div>
  );
}
