import type { BackupDestination, BackupItem, BackupJob, BackupsView, HostDetail } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useBackups, useHostDetail, useHosts } from '../api/queries';
import { type CloudBackupControls, CloudSwitch, useCloudBackup } from '../components/actions/CloudBackup';
import { cloudSwitchState, syncEnabled } from '../components/actions/cloudSwitch';
import { BackupRow, lastGood, locations, NightStrip } from '../components/BackupRow';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { StatusIcon } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { Shell } from '../components/Shell';
import {
  type BackupSort,
  cloudTarget,
  coverageGroups,
  itemLabel,
  nightOffsets,
  storedAt,
  uncovered,
} from '../lib/backupCoverage';
import { formatBytes, formatDuration, formatTimeAgo, formatUsageParts, pct } from '../lib/format';

const backupStatus: Record<BackupItem['status'], string> = {
  ok: 'Healthy',
  warn: 'Warning',
  crit: 'Critical',
  down: 'Down',
  unknown: 'Unknown',
};

const tabs = [
  ['coverage', 'Coverage'],
  ['jobs', 'Jobs'],
  ['destinations', 'Destinations'],
] as const;
type OpenItem = (item: BackupItem) => void;

function Usage({ destination }: { destination: BackupDestination }) {
  const { used, total } = destination.usage;
  if (total <= 0) return <>Unreported</>;
  const value = formatUsageParts(used, total);
  return (
    <>
      {value.used} / {value.total} {value.unit}
    </>
  );
}

function Coverage({ data, cloud, open }: { data: BackupsView; cloud: CloudBackupControls; open: OpenItem }) {
  const [gapsOnly, setGapsOnly] = useState(false);
  const [sort, setSort] = useState<BackupSort>('source');
  const { items, destinations } = data;
  const groups = coverageGroups(items, gapsOnly, sort);
  const gapCount = items.filter(uncovered).length;
  const destination = cloudTarget(destinations);
  const multiple = destinations.filter((d) => d.kind === 'cloud').length > 1;
  return (
    <>
      <section className="tile kw-coverage">
        <div className="kw-coverage-top">
          <div>
            <strong>
              {items.filter((v) => v.cloud).length} / {items.length}
            </strong>
            <small>Off-site</small>
          </div>
          <div>
            <strong>
              {items.filter((v) => v.localCopies.length > 0).length} / {items.length}
            </strong>
            <small>Local</small>
          </div>
          {destination ? (
            <div>
              <strong>
                <Usage destination={destination} />
              </strong>
              <small>{destination.name}</small>
            </div>
          ) : (
            <div>
              <strong>{destinations.length}</strong>
              <small>Destinations</small>
            </div>
          )}
          <div className="kw-coverage-filters">
            <button type="button" aria-pressed={!gapsOnly} onClick={() => setGapsOnly(false)}>
              All items
            </button>
            <button
              type="button"
              title="No local or off-site copy reported, excluding unknown coverage"
              aria-pressed={gapsOnly}
              onClick={() => setGapsOnly(true)}
            >
              No copy · {gapCount}
            </button>
          </div>
        </div>
        <div className="kw-coverage-foot">
          <label>
            Sort
            <select
              aria-label="Sort backup items"
              value={sort}
              onChange={(event) => setSort(event.target.value as BackupSort)}
            >
              <option value="source">By source</option>
              <option value="name">Name</option>
              <option value="size">Largest first</option>
              <option value="gaps">Gaps first</option>
            </select>
          </label>
          <small>{multiple ? 'All cloud destinations · ' : ''}14 nights → today</small>
        </div>
      </section>
      <section className="tile kw-coverage-list">
        {groups.length ? (
          <div className="kw-coverage-head" aria-hidden="true">
            <div>
              <span>Item</span>
              <span>Last good · local plan</span>
              <span className="kw-night-axis">
                {nightOffsets.map((n) => (
                  <span key={n}>{n}</span>
                ))}
              </span>
              <span>Coverage</span>
            </div>
            <span>Cloud</span>
          </div>
        ) : (
          <p>{items.length ? 'No confirmed gaps in coverage.' : 'No backup items reported yet.'}</p>
        )}
        {groups.map(([group, list]) => (
          <section key={group} className="kw-source">
            <div className="kw-source-heading">
              <h3>{group}</h3>
              <span>
                {list.length} {list.length === 1 ? 'item' : 'items'}
              </span>
            </div>
            {list.map((item) => (
              <BackupRow key={item.id} item={item} cloud={cloud} open={open} />
            ))}
          </section>
        ))}
      </section>
    </>
  );
}

function ItemSheet({
  item,
  cloud,
  close,
  target,
}: {
  item: BackupItem;
  cloud: CloudBackupControls;
  close: () => void;
  target?: BackupDestination;
}) {
  const control: CloudBackupControls = {
    ...cloud,
    open: (selected, mode) => {
      close();
      cloud.open(selected, mode);
    },
  };
  const state = cloudSwitchState(item, cloud.runner);
  const enabled = syncEnabled(item);
  const coverage = item.cloud ? 'Reported' : item.cloud === null || item.status === 'unknown' ? 'Unknown' : 'None';

  return (
    <Sheet open onClose={close} ariaLabel={itemLabel(item)} className="kw-backup-detail">
      <header className="kw-act-heading">
        <h2>{itemLabel(item)}</h2>
        <CloseButton close={close} />
      </header>
      <div className="kw-copy-route">
        <span>
          <Icon name={item.vmid != null ? 'server' : 'folder'} />
          <b>{item.name}</b>
          <small>{formatBytes(item.sizeBytes)}</small>
        </span>
        <Icon name="arrRight" size={16} />
        <span>
          <Icon name="disk" />
          <b>Local</b>
          <small>{locations(item)}</small>
        </span>
        <Icon name="arrRight" size={16} />
        <span>
          <Icon name="cloud" />
          <b>{target?.name ?? 'Off-site'}</b>
          <small>{coverage}</small>
        </span>
      </div>
      <div className="kw-act-heading">
        <b>{item.group}</b>
        <CloudSwitch item={item} cloud={control} />
      </div>
      <dl className="kw-copy-facts">
        <div>
          <dt>Local</dt>
          <dd>{locations(item)}</dd>
        </div>
        <div>
          <dt>Off-site</dt>
          <dd>{coverage}</dd>
        </div>
        <div>
          <dt>Daily cloud sync</dt>
          <dd>{enabled ? 'On' : 'Off'}</dd>
        </div>
        {item.cloudLastGood && (
          <div>
            <dt>Last successful cloud sync</dt>
            <dd title={item.cloudLastGood}>{formatTimeAgo(item.cloudLastGood)}</dd>
          </div>
        )}
        <div>
          <dt>Reported status</dt>
          <dd>{backupStatus[item.status]}</dd>
        </div>
        <div>
          <dt>Last good</dt>
          <dd title={item.lastGood}>{lastGood(item)}</dd>
        </div>
        {item.schedule && (
          <div>
            <dt>Schedule</dt>
            <dd>{item.schedule}</dd>
          </div>
        )}
      </dl>
      <NightStrip item={item} />
      <small>14 nights → today{item.note && ` · ${item.note}`}</small>
      {!item.cloudReady ? (
        <section>
          <h3>Set up cloud backup</h3>
          <p>
            In <code>keepwatch.yaml</code>, enable <code>cloud_backup</code> and set the rclone runner and remote. Add{' '}
            <code>{item.id}</code> under <code>items</code> with its source folder on the runner.
          </p>
          <p>Restart Keepwatch, then return here to preview the sync and approve it.</p>
        </section>
      ) : (
        !state.usable && <p>{state.title}</p>
      )}
      {state.usable && (
        <div className="sact">
          <button
            type="button"
            className="btn primary"
            onClick={() => control.open(item, enabled ? 'run-now' : 'enable')}
          >
            <Icon name={enabled ? 'sync' : 'cloudUp'} size={17} />
            {enabled ? 'Sync now' : 'Cloud backup'}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function CloseButton({ close }: { close: () => void }) {
  return (
    <button className="xbtn" type="button" aria-label="Close" onClick={close}>
      <Icon name="x" size={17} />
    </button>
  );
}

function Jobs({ data, open }: { data: BackupsView; open: OpenItem }) {
  const { jobs, items } = data;
  const [active, setActive] = useState<string | null>(null);
  const job = jobs.find((j) => j.id === active);
  const close = () => setActive(null);
  const jobStatus = (job: BackupJob) =>
    job.status === 'ok' ? 'Completed' : job.status === 'running' ? 'Running' : 'Failed';
  const jobTime = (job: BackupJob) =>
    Number.isFinite(Date.parse(job.time)) ? new Date(job.time).toLocaleString() : job.time;
  return (
    <div className="kw-backup-jobs">
      <section className="tile">
        <div className="kw-act-heading">
          <h3>Recent jobs</h3>
          {jobs.length > 0 && (
            <span className="kw-cover-good">
              {jobs.filter((j) => j.status === 'ok').length} / {jobs.length} OK
            </span>
          )}
        </div>
        {!jobs.length && <small>No recent backup jobs</small>}
        {jobs.map((j) => (
          <button key={j.id} className="kw-job-row" type="button" onClick={() => setActive(j.id)}>
            <StatusIcon tone={j.status === 'ok' ? 'ok' : j.status === 'running' ? 'sky' : 'crit'} size={13} />
            <span>
              <b>
                {j.item} → {j.destination}
              </b>
              <small>{jobTime(j)}</small>
            </span>
            <span>
              {j.status !== 'ok'
                ? jobStatus(j)
                : [
                    j.sizeBytes != null ? formatBytes(j.sizeBytes) : '',
                    j.durationSeconds != null ? formatDuration(j.durationSeconds) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || jobStatus(j)}
            </span>
            <Icon name="chev" size={14} />
          </button>
        ))}
      </section>
      <section className="tile">
        <h3>14 nights</h3>
        {items.map((item) => (
          <button className="kw-night-row" type="button" key={item.id} onClick={() => open(item)}>
            <b>{itemLabel(item)}</b>
            <NightStrip item={item} />
          </button>
        ))}
      </section>
      {job && (
        <Sheet open onClose={close} ariaLabel="Backup job" className="kw-backup-detail">
          <header className="kw-act-heading">
            <h2>Backup job</h2>
            <CloseButton close={close} />
          </header>
          <h3>
            {job.item} → {job.destination}
          </h3>
          <dl className="kw-copy-facts">
            <div>
              <dt>Status</dt>
              <dd>{jobStatus(job)}</dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd>{jobTime(job)}</dd>
            </div>
            <div>
              <dt>Size</dt>
              <dd>{formatBytes(job.sizeBytes)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{formatDuration(job.durationSeconds)}</dd>
            </div>
          </dl>
          {job.note && <p>{job.note}</p>}
        </Sheet>
      )}
    </div>
  );
}

function Destinations({ data, open }: { data: BackupsView; open: OpenItem }) {
  if (!data.destinations.length)
    return <section className="tile kw-backup-empty">No destinations reported yet.</section>;
  return (
    <div className="kw-destinations">
      {data.destinations.map((dest) => {
        const items = data.items.filter((item) => storedAt(item, dest, data.destinations));
        return (
          <section key={dest.id} className="tile">
            <h3>{dest.name}</h3>
            <small>
              {dest.kind === 'cloud'
                ? 'Off-site'
                : dest.kind === 'nas'
                  ? 'NAS'
                  : dest.kind === 'pve-storage'
                    ? 'Hypervisor storage'
                    : 'Local'}
            </small>
            <strong>
              <Usage destination={dest} />
            </strong>
            {dest.usage.total > 0 && (
              <div className="kw-usage">
                <i style={{ width: `${pct(dest.usage.used, dest.usage.total)}%` }} />
              </div>
            )}
            {dest.note && <small>{dest.note}</small>}
            {items.map((item) => (
              <button className="kw-job-row" type="button" key={item.id} onClick={() => open(item)}>
                <span className="kw-backup-icon">
                  <Icon name={item.vmid != null ? 'server' : 'file'} size={16} />
                </span>
                <span>
                  <b>{itemLabel(item)}</b>
                  <small>{lastGood(item)}</small>
                </span>
                <span>{formatBytes(item.sizeBytes)}</span>
                <Icon name="chev" size={14} />
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function RedundancyWarning({ nas, items }: { nas?: HostDetail; items: BackupItem[] }) {
  const [opened, setOpened] = useState(false);
  const navigate = useNavigate();
  const volume = nas?.volumes?.find((v) => v.redundancy === false);
  if (!volume && !items.some((i) => i.noRedundancy)) return null;
  const disks = nas?.disks?.filter((d) => !d.empty) ?? [];
  const worst =
    disks.find((d) => d.status === 'crit') ?? disks.find((d) => d.status === 'warn') ?? disks.find((d) => d.badSectors);
  const detail = [
    volume?.usage.used != null ? formatBytes(volume.usage.used) : volume?.name,
    disks.length ? `${disks.length} disks` : nas?.name,
  ]
    .filter(Boolean)
    .join(' · ');
  const title = volume?.layout ? `${volume.layout} · No redundancy` : 'No redundancy';
  const close = () => setOpened(false);
  return (
    <>
      <button
        className="kw-storage-warning"
        type="button"
        onClick={() => setOpened(true)}
        data-critical={worst?.status === 'crit'}
      >
        <Icon name="alert" size={17} />
        <span>
          <b>{title}</b>
          {detail && <small>{detail}</small>}
        </span>
        {worst && (
          <span>
            {worst.slot ?? worst.model} · {worst.badSectors ? `${worst.badSectors} bad` : backupStatus[worst.status]}
          </span>
        )}
        <Icon name="chev" size={15} />
      </button>
      <Sheet open={opened} onClose={close} ariaLabel={title} className="kw-backup-detail">
        <header className="kw-act-heading">
          <h2>{volume?.layout ?? 'Storage risk'}</h2>
          <CloseButton close={close} />
        </header>
        <div className="kw-storage-warning">
          <Icon name="alert" size={18} />
          <span>
            <b>No redundancy</b>
            <small>
              A drive failure can lose {volume ? formatBytes(volume.usage.used) : 'the data'} on this volume.
            </small>
          </span>
        </div>
        {disks.map((d) => (
          <div className="kw-drive-row" key={d.id}>
            <Icon name="disk" size={19} />
            <span>
              <b>{d.slot ?? d.id}</b>
              <small>{[d.model, d.tempC != null ? `${d.tempC} °C` : ''].filter(Boolean).join(' · ')}</small>
            </span>
            <span className={d.badSectors ? 'kw-cover-gap' : 'kw-cover-muted'}>
              {d.badSectors != null ? `${d.badSectors} bad` : backupStatus[d.status]}
            </span>
          </div>
        ))}
        <div className="sact">
          {nas && (
            <button type="button" className="btn soft" onClick={() => navigate(`/hosts/${encodeURIComponent(nas.id)}`)}>
              Drive bays
            </button>
          )}
          <button type="button" className="btn primary" onClick={close}>
            Got it
          </button>
        </div>
      </Sheet>
    </>
  );
}

export function BackupsPage() {
  const { data, isLoading } = useBackups();
  const { data: hosts = [] } = useHosts();
  const affected = data?.items.find((item) => item.noRedundancy && item.hostId)?.hostId;
  const nas = hosts.find((h) => h.kind === 'nas' && h.id === affected) ?? hosts.find((h) => h.kind === 'nas');
  const { data: nasDetail } = useHostDetail(nas?.id);
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(([id]) => id === params.get('tab'))?.[0] ?? 'coverage';
  const item = data?.items.find((i) => i.id === params.get('item'));
  const show = (item?: BackupItem) => {
    const next = new URLSearchParams(params);
    if (item) next.set('item', item.id);
    else next.delete('item');
    setParams(next, { replace: true });
  };
  const cloud = useCloudBackup();
  const navigation = (
    <nav className="seg" aria-label="Backup views">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          className={id === tab ? 'on' : ''}
          aria-pressed={id === tab}
          onClick={() => setParams(id === 'coverage' ? {} : { tab: id }, { replace: true })}
        >
          {label}
        </button>
      ))}
    </nav>
  );
  return (
    <Shell title="Backups" tabs={navigation}>
      {data ? (
        <div className="kw-backups">
          <RedundancyWarning nas={nasDetail} items={data.items} />
          {tab === 'jobs' ? (
            <Jobs data={data} open={show} />
          ) : tab === 'destinations' ? (
            <Destinations data={data} open={show} />
          ) : (
            <Coverage data={data} cloud={cloud} open={show} />
          )}
          {item && <ItemSheet item={item} close={() => show()} cloud={cloud} target={cloudTarget(data.destinations)} />}
          {cloud.sheet}
        </div>
      ) : (
        <PageState loading={isLoading} label="backups" />
      )}
    </Shell>
  );
}
