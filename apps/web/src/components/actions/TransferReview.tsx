import type { ActionPlan } from '@keepwatch/shared';
import { useBackups } from '../../api/queries';
import { cloudTarget, itemLabel } from '../../lib/backupCoverage';
import { formatBytes, pct } from '../../lib/format';
import { Icon } from '../Icon';

/** Only the preview includes a dry run. Historical runs have a result but no reliable transfer counts. */
export function TransferReview({
  plan,
  runner,
  receipt = false,
}: {
  plan: ActionPlan;
  runner: string;
  receipt?: boolean;
}) {
  const { data } = useBackups();
  const item = data?.items.find((i) => i.id === plan.params.item);
  const destination = cloudTarget(data?.destinations ?? []);
  const [upload, ...other] = plan.dryRun ?? [];
  const stopping = plan.params.mode === 'disable';
  const usage = destination?.usage;
  // A gross estimate. Updated files can replace existing data on the remote.
  const after = usage && usage.total > 0 && upload?.bytes != null ? usage.used + upload.bytes : null;
  const mode = stopping ? 'Turn off daily sync' : plan.params.mode === 'enable' ? 'Enable daily sync' : 'Sync now';
  return (
    <section className="kw-transfer">
      <div className="kw-copy-route">
        <span>
          <span className="kw-backup-icon">
            <Icon name={item?.vmid != null ? 'server' : 'folder'} size={19} />
          </span>
          <b>{item ? itemLabel(item) : String(plan.params.item)}</b>
          <small>{formatBytes(item?.sizeBytes)}</small>
        </span>
        <Icon name="arrRight" size={17} />
        <span>
          <span className="kw-backup-icon">
            <Icon name="sync" size={19} />
          </span>
          <b>{runner}</b>
          <small>Runner</small>
        </span>
        <Icon name="arrRight" size={17} />
        <span>
          <span className="kw-backup-icon">
            <Icon name="cloudUp" size={19} />
          </span>
          <b>{destination?.name ?? 'Off-site'}</b>
          <small>Target</small>
        </span>
      </div>
      {!receipt &&
        (stopping ? (
          <b>Stop syncing and keep the cloud copy.</b>
        ) : (
          upload && (
            <>
              <strong>
                {upload.bytes != null ? formatBytes(upload.bytes) : 'Size unreported'}
                {upload.bytes != null && <span> to copy</span>}
              </strong>
              <dl className="kw-copy-facts">
                <div>
                  <dt>Files</dt>
                  <dd>{upload.count?.toLocaleString() ?? 'Unreported'}</dd>
                </div>
                {other.map((row) => (
                  <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>
                      {[row.count?.toLocaleString(), row.bytes != null ? formatBytes(row.bytes) : '']
                        .filter(Boolean)
                        .join(' · ') || 'Unreported'}
                    </dd>
                  </div>
                ))}
                <div>
                  <dt>Action</dt>
                  <dd>{mode}</dd>
                </div>
                {usage && after != null && (
                  <div>
                    <dt>Estimated use after sync</dt>
                    <dd>
                      {formatBytes(after, 3)} / {formatBytes(usage.total)}
                    </dd>
                  </div>
                )}
              </dl>
              {usage && after != null && (
                <>
                  <div className="kw-usage">
                    <i style={{ width: `${pct(after, usage.total)}%` }} />
                  </div>
                  {after > usage.total && (
                    <small className="kw-bad">The estimated upload exceeds the available space.</small>
                  )}
                </>
              )}
            </>
          )
        ))}
    </section>
  );
}
