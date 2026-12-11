import type { BackupDestination, BackupItem, BackupJob } from '@keepwatch/shared';
import { useMemo, useState } from 'react';
import { useBackups, useHostDetail, useHosts } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { Ring, StatusIcon } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { Shell } from '../components/Shell';
import { formatBytes, formatDuration, formatUsageParts, type IconName } from '../lib/format';

type BackupsTab = 'items' | 'jobs' | 'destinations';

function destIcon(kind: BackupDestination['kind']): IconName {
  if (kind === 'cloud') return 'cloud';
  if (kind === 'nas') return 'nas';
  return 'db';
}

function destIconByName(name: string): IconName {
  const low = name.toLowerCase();
  if (low.includes('drive') || low.includes('cloud') || low.includes('s3') || low.includes('b2')) return 'cloud';
  if (low.includes('nas')) return 'nas';
  return 'db';
}

function BackupCard({ item }: { item: BackupItem }) {
  const local = item.localCopies.length > 0;
  const tone = item.status === 'ok' ? 'ok' : item.status === 'unknown' ? 'off' : 'warn';
  return (
    <div className={`btile t-${tone}`} title={item.note}>
      <div className="btop">
        <span className="hg">
          <Icon name={item.group === 'NAS shares' ? 'folder' : 'cube'} size={19} />
        </span>
        <span className="hn">
          <b>{item.name === 'homeassistant' ? 'home' : item.name}</b>
          <small>{formatBytes(item.sizeBytes)}</small>
        </span>
        <span className="sw-wrap" title="Cloud toggle arrives in phase 3">
          <button
            type="button"
            className={`sw${item.cloud ? ' on' : ''}`}
            role="switch"
            aria-checked={item.cloud}
            aria-label={`Cloud backup for ${item.name} (Phase 3)`}
            disabled
          >
            <i />
          </button>
          <span className="sw-hint">Phase 3</span>
        </span>
      </div>
      <div className="bbot">
        <span className={`pip${local ? ' on' : ''}`} title="Local copy">
          <Icon name="disk" size={15} />
          <i />
        </span>
        <span className={`pip${item.cloud ? ' on' : ''}`} title="Cloud copy">
          <Icon name="cloud" size={15} />
          <i />
        </span>
        <span className="nights" title="Last 14 nights">
          {[...item.nights].map((n, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 14 sequential nights
            <i key={idx} className={n === '1' ? 'y' : ''} />
          ))}
        </span>
      </div>
    </div>
  );
}

function JobRow({ job }: { job: BackupJob }) {
  const ok = job.status === 'ok';
  const running = job.status === 'running';
  return (
    <div className={`jrow t-${ok ? 'ok' : running ? 'sky' : 'crit'}`} title={job.note}>
      <StatusIcon tone={ok ? 'ok' : running ? 'sky' : 'crit'} size={11} />
      <small className="jt">{job.time}</small>
      <span className="jw">
        <Icon name="folder" size={14} />
        <b>{job.item === 'homeassistant' ? 'home' : job.item}</b>
        <i>
          <Icon name="arrRight" size={12} />
        </i>
        <Icon name={destIconByName(job.destination)} size={14} />
        <span>{job.destination === 'Google Drive' ? 'Drive' : job.destination}</span>
      </span>
      <span className="jmeta">
        {job.sizeBytes != null && <code>{formatBytes(job.sizeBytes)}</code>}
        {job.durationSeconds != null && <small>{formatDuration(job.durationSeconds)}</small>}
        {job.note && !job.sizeBytes && <small>{job.note}</small>}
      </span>
    </div>
  );
}

export function BackupsPage() {
  const { data, isLoading } = useBackups();
  const { data: hosts = [] } = useHosts();
  const nasHost = hosts.find((h) => h.kind === 'nas');
  const { data: nasDetail } = useHostDetail(nasHost?.id);
  const [tab, setTab] = useState<BackupsTab>('items');
  const [raidOpen, setRaidOpen] = useState(false);

  const items = data?.items ?? [];
  const jobs = data?.jobs ?? [];
  const destinations = data?.destinations ?? [];

  const groupedItems = useMemo(() => {
    const map = new Map<string, BackupItem[]>();
    for (const item of items) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [items]);

  const tabsNode = (
    <nav className="seg" aria-label="Backups tabs">
      {(['items', 'jobs', 'destinations'] as const).map((k) => (
        <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
          {k === 'items' ? 'Items' : k === 'jobs' ? 'Jobs' : 'Destinations'}
        </button>
      ))}
    </nav>
  );

  const cloudDest = destinations.find((d) => d.kind === 'cloud') ?? destinations[0];
  const cloudUsage = cloudDest ? formatUsageParts(cloudDest.usage.used, cloudDest.usage.total) : null;

  const nonRedundantVol = nasDetail?.volumes?.find((v) => !v.redundancy);
  const hasNoRedundancy = Boolean(nonRedundantVol || items.some((i) => i.noRedundancy));
  const nasDisks = nasDetail?.disks?.filter((d) => !d.empty) ?? [];
  const worstDisk = nasDisks.find((d) => d.status === 'crit') ?? nasDisks.find((d) => d.status === 'warn');
  const raidTone = worstDisk?.status === 'crit' ? 'crit' : 'warn';
  const nasVolUsed = nonRedundantVol
    ? formatBytes(nonRedundantVol.usage.used)
    : nasHost?.disk
      ? formatBytes(nasHost.disk.used)
      : '—';

  const offsiteCount = items.filter((b) => b.cloud).length;
  const localCount = items.filter((b) => b.localCopies.length > 0).length;

  const okJobs = jobs.filter((j) => j.status === 'ok').length;
  const coveredItems = items.filter((b) => b.cloud || b.localCopies.length > 0);

  return (
    <Shell title="Backups" tabs={tabsNode}>
      {isLoading || !data ? (
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading backups…</b>
        </div>
      ) : tab === 'items' ? (
        <>
          <div className="bk-top">
            {/* Cloud destination ring */}
            <div className="tile drive">
              <div className="rwell">
                <Ring
                  size={150}
                  stroke={13}
                  frac={cloudDest && cloudDest.usage.total > 0 ? cloudDest.usage.used / cloudDest.usage.total : 0}
                  tone="sky"
                />
                <div className="rnum">
                  <b>{cloudUsage?.used ?? '0'}</b>
                  <small>
                    /{cloudUsage?.total ?? '0'} {cloudUsage?.unit ?? 'TB'}
                  </small>
                </div>
              </div>
              <div className="irows">
                <h3>
                  <Icon name="cloud" size={18} />
                  {cloudDest?.name === 'Google Drive' ? 'Drive' : (cloudDest?.name ?? 'Off-site')}
                </h3>
                <span>
                  <Icon name="moon" size={16} />
                  <b>Nightly</b>
                </span>
                <span>
                  <Icon name="lock" size={16} />
                  <small>Read-only</small>
                </span>
              </div>
            </div>

            {/* RAID 0 / No redundancy tile (always visible when applicable) */}
            {hasNoRedundancy && (
              <button type="button" className={`tile raid t-${raidTone} hover`} onClick={() => setRaidOpen(true)}>
                <span className={`badge t-${raidTone}`}>
                  <Icon name="alert" size={14} />
                  {nonRedundantVol?.layout || 'RAID 0'}
                </span>
                {nasDisks.length > 0 && (
                  <div className="rdisks">
                    {nasDisks.slice(0, 2).map((d, idx) => {
                      const dt = d.status === 'crit' ? 'crit' : d.status === 'warn' ? 'warn' : 'ok';
                      return (
                        <span key={d.id} className={`rdisk t-${dt}`}>
                          <i className="led" />
                          <Icon name="disk" size={22} />
                          <small>{idx + 1}</small>
                          {d.badSectors != null && d.badSectors > 0 && <em>{d.badSectors}</em>}
                        </span>
                      );
                    })}
                  </div>
                )}
                <b className="rbig">No redundancy</b>
                <small className="rsub">
                  {nasVolUsed}
                  {nasDisks.length > 0 ? ` · ${nasDisks.length} disks` : ''}
                </small>
              </button>
            )}

            {/* Coverage tile */}
            <div className="tile cover">
              <div className="cbig">
                <b>{offsiteCount}</b>
                <small>/{items.length} off-site</small>
              </div>
              <div className="track">
                <span>
                  <Icon name="disk" size={15} />
                  Local
                </span>
                <div>
                  {items.map((b) => (
                    <i key={`loc-${b.id}`} className={b.localCopies.length > 0 ? 'y' : ''} />
                  ))}
                </div>
                <b>{localCount}</b>
              </div>
              <div className="track">
                <span>
                  <Icon name="cloud" size={15} />
                  Off-site
                </span>
                <div>
                  {items.map((b) => (
                    <i key={`off-${b.id}`} className={b.cloud ? 'y' : ''} />
                  ))}
                </div>
                <b>{offsiteCount}</b>
              </div>
            </div>
          </div>

          {/* Grouped items */}
          {groupedItems.map(([group, list]) => {
            const isShares = group.toLowerCase().includes('share');
            return (
              <div key={group}>
                <h3 className="sec">
                  <Icon name={isShares ? 'folder' : 'cube'} size={15} />
                  {group === 'NAS shares' ? 'Shares' : group}
                </h3>
                <div className={`bgrid ${list.length >= 5 ? 'c5' : 'c4'}`}>
                  {list.map((b) => (
                    <BackupCard key={b.id} item={b} />
                  ))}
                </div>
              </div>
            );
          })}
        </>
      ) : tab === 'jobs' ? (
        <div className="jgrid">
          <div className="col">
            <div className="tile jsum">
              <div className="rwell">
                <Ring
                  size={150}
                  stroke={13}
                  frac={jobs.length > 0 ? okJobs / jobs.length : 1}
                  tone={okJobs < jobs.length ? 'warn' : 'ok'}
                />
                <div className="rnum">
                  <b>{okJobs}</b>
                  <small>/{jobs.length}</small>
                </div>
              </div>
              <span className="rlab">
                <Icon name="check" size={15} />
                Runs OK
              </span>
            </div>

            <div className="tile jnights">
              <span className="sl">
                <Icon name="moon" size={14} />
                14 nights
              </span>
              {coveredItems.map((b) => (
                <div key={b.id} className="nrow">
                  <b>{b.name === 'homeassistant' ? 'home' : b.name}</b>
                  <span className="nights big">
                    {[...b.nights].map((n, idx) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: 14 sequential nights
                      <i key={idx} className={n === '1' ? 'y' : ''} />
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="tile jrows">
            {jobs.length === 0 ? (
              <div className="empty">
                <Icon name="clock" size={28} />
                <b>No recent backup jobs</b>
              </div>
            ) : (
              jobs.map((job) => <JobRow key={job.id} job={job} />)
            )}
          </div>
        </div>
      ) : (
        <div className="dgrid">
          {destinations.map((dest) => {
            const parts = formatUsageParts(dest.usage.used, dest.usage.total);
            const destItems = items.filter((item) => {
              if (dest.kind === 'cloud') return item.cloud;
              return item.localCopies.some((copy) =>
                copy.toLowerCase().includes(dest.name.toLowerCase().split('/')[0] ?? ''),
              );
            });
            const isWarn = dest.kind !== 'cloud';
            return (
              <div key={dest.id} className="tile dest">
                <span className="dhead">
                  <span className="sg">
                    <Icon name={destIcon(dest.kind)} size={20} />
                  </span>
                  <b>{dest.name}</b>
                </span>

                <div className="rwell big">
                  <Ring
                    size={210}
                    stroke={16}
                    frac={dest.usage.total > 0 ? dest.usage.used / dest.usage.total : 0}
                    tone="sky"
                  />
                  <div className="rnum">
                    <b>{parts.used}</b>
                    <small>
                      /{parts.total} {parts.unit}
                    </small>
                  </div>
                </div>

                <span className="dfoot">
                  {dest.kind === 'cloud' ? (
                    <span className="chip t-ok">
                      <Icon name="check" size={12} />
                      Off-site
                    </span>
                  ) : (
                    <span className={`chip${isWarn ? ' t-warn' : ''}`}>
                      <Icon name="alert" size={12} />
                      {dest.note || (dest.kind === 'nas' ? 'RAID 0' : 'Same host')}
                    </span>
                  )}
                </span>

                {destItems.length > 0 && (
                  <div className="ditems">
                    {destItems.map((b) => (
                      <span key={b.id}>
                        <Icon name={b.group === 'NAS shares' ? 'folder' : 'cube'} size={15} />
                        <b>{b.name === 'homeassistant' ? 'home' : b.name}</b>
                        <small>{formatBytes(b.sizeBytes)}</small>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Read-only RAID 0 explanation sheet */}
      <Sheet open={raidOpen} onClose={() => setRaidOpen(false)} ariaLabel="RAID 0 details">
        <header className="shead">
          <span className={`sg t-${raidTone}`}>
            <Icon name="alert" size={22} />
          </span>
          <div>
            <h2>{nonRedundantVol?.layout || 'RAID 0'}</h2>
            <small>No redundancy</small>
          </div>
          <button type="button" className="xbtn" onClick={() => setRaidOpen(false)} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="eq">
          <span className="eqd t-ok">
            <Icon name="disk" size={22} />
            <small>1</small>
          </span>
          <i className="op">+</i>
          <span className={`eqd t-${raidTone}`}>
            <Icon name="disk" size={22} />
            <small>2</small>
            {worstDisk?.badSectors != null && worstDisk.badSectors > 0 && <em>{worstDisk.badSectors}</em>}
          </span>
          <i className="op">=</i>
          <span className="eqv">
            <Icon name="nas" size={22} />
            <b>{nasVolUsed}</b>
          </span>
        </div>

        <div className="eq lost">
          <span className="eqd gone">
            <Icon name="disk" size={22} />
            <small>2</small>
            <i className="gx">
              <Icon name="x" size={12} />
            </i>
          </span>
          <i className="op">
            <Icon name="arrRight" size={18} />
          </i>
          <span className="eqv gone">
            <Icon name="nas" size={22} />
            <b>all {nasVolUsed} lost</b>
          </span>
        </div>

        <span className="chip">
          <Icon name="clock" size={13} />
          Cloud backup actions arrive in phase 3
        </span>

        <div className="sact">
          <button type="button" className="btn primary" onClick={() => setRaidOpen(false)}>
            Got it
          </button>
        </div>
      </Sheet>
    </Shell>
  );
}
