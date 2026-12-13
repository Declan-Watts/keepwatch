import type { Disk, HostDetail } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatBytes, statusToTone } from '../lib/format';
import { historyWindow } from '../lib/historyWindow';
import { usageLabel } from '../lib/hostComparison';
import { Icon } from './Icon';
import { StatusIcon } from './Ring';
import { Sheet } from './Sheet';
import { Trend } from './Trend';

const temp = (d: Disk) => (d.tempC != null ? `${d.tempC} °C` : '—');
const name = (d: Disk) => d.slot ?? d.id;

function DiskData({ d }: { d: Disk }) {
  const history = historyWindow(d.badSectorHistory);
  return (
    <section className="kw-panel kw-bay-detail" aria-live="polite">
      <div className="kw-heading">
        <h2>
          {name(d)} · {d.empty ? 'Empty' : d.model || 'Drive'}
        </h2>
        <StatusIcon tone={statusToTone(d.status)} />
      </div>
      {d.empty ? (
        <div className="kw-empty-slot">
          <Icon name="plus" size={30} />
          No drive installed
        </div>
      ) : (
        <>
          <div className="kw-drive-data">
            <div>
              <b>{temp(d)}</b>
              <small>Temperature</small>
            </div>
            <div>
              <b>{d.powerOnHours?.toLocaleString() ?? '—'}</b>
              <small>Power-on hours</small>
            </div>
            <div>
              <b>{d.badSectors ?? '—'}</b>
              <small>Bad sectors</small>
            </div>
            {d.pendingSectors != null ? (
              <div>
                <b>{d.pendingSectors}</b>
                <small>Pending</small>
              </div>
            ) : (
              <div>
                <b>{formatBytes(d.sizeBytes)}</b>
                <small>Capacity</small>
              </div>
            )}
          </div>
          {history ? (
            <div className="kw-drive-trace">
              <Trend
                values={history.values}
                min={0}
                tone={d.status === 'ok' ? 'ok' : 'warn'}
                width={430}
                height={108}
                dot={false}
              />
              <div className="kw-meta">
                <small>{history.axisStart}</small>
                <small>Bad sectors</small>
                <small>Now</small>
              </div>
            </div>
          ) : (
            <small className="kw-muted">No sector history reported.</small>
          )}
        </>
      )}
    </section>
  );
}

export function DriveBays({ host }: { host: HostDetail }) {
  const [selected, setSelected] = useState<string>();
  const [risk, setRisk] = useState<string>();
  const go = useNavigate();
  const disks = host.disks ?? [];
  const current =
    disks.find((d) => d.id === selected) ??
    disks.find((d) => d.status === 'crit') ??
    disks.find((d) => d.status === 'warn') ??
    disks.find((d) => !d.empty) ??
    disks[0];
  const volume = host.volumes?.find((v) => v.id === risk);
  if (!current) return null;
  return (
    <div className="kw-chassis">
      <section className="kw-panel">
        <div className="kw-heading">
          <h2>Drive bays</h2>
          <small className="kw-muted">{[host.model, `${disks.length} reported`].filter(Boolean).join(' · ')}</small>
        </div>
        <div className="kw-case" style={{ gridTemplateColumns: `repeat(${Math.min(4, disks.length)},minmax(0,1fr))` }}>
          {disks.map((d) => (
            <button
              type="button"
              key={d.id}
              aria-pressed={current.id === d.id}
              data-status={d.status}
              data-empty={!!d.empty}
              onClick={() => setSelected(d.id)}
            >
              <span className="kw-drive" aria-hidden="true">
                {d.empty ? (
                  '+'
                ) : (
                  <>
                    <span />
                    <i />
                    <b />
                  </>
                )}
              </span>
              <span>
                {name(d)}
                <small>{d.empty ? 'Empty' : d.tempC != null ? temp(d) : formatBytes(d.sizeBytes)}</small>
              </span>
            </button>
          ))}
        </div>
        {host.volumes?.map((v) => (
          <div className="kw-meta kw-volume" key={v.id}>
            <span>
              <b>
                {v.layout || v.name} · {v.redundancy ? 'Redundant' : 'No redundancy'}
              </b>
              <small className="kw-muted">{usageLabel(v.usage)} used</small>
            </span>
            <button type="button" className="btn soft" onClick={() => setRisk(v.id)}>
              <Icon name={v.redundancy ? 'disk' : 'alert'} size={15} />
              {v.redundancy ? 'Details' : 'View risk'}
            </button>
          </div>
        ))}
      </section>
      <DiskData d={current} />
      <Sheet open={!!volume} ariaLabel="Volume details" onClose={() => setRisk(undefined)} className="fit">
        {volume && (
          <>
            <div className="shead">
              <h2>
                {volume.name} · {volume.layout}
              </h2>
              <button type="button" className="xbtn" aria-label="Close" onClick={() => setRisk(undefined)}>
                <Icon name="x" />
              </button>
            </div>
            <b>{usageLabel(volume.usage)} used</b>
            {!volume.redundancy && (
              <div className="kw-note t-warn">
                <Icon name="alert" />A single drive failure could lose the data on this volume. Check that each share
                has a separate copy.
              </div>
            )}
            {disks
              .filter((d) => !d.empty)
              .map((d) => (
                <button
                  type="button"
                  key={d.id}
                  className="kw-list-row"
                  onClick={() => {
                    setRisk(undefined);
                    setSelected(d.id);
                  }}
                >
                  <StatusIcon tone={statusToTone(d.status)} />
                  <span>
                    <b>
                      {name(d)} · {d.model}
                    </b>
                    <small>{d.badSectors == null ? 'Sector count unavailable' : `${d.badSectors} bad sectors`}</small>
                  </span>
                  <Icon name="chev" />
                </button>
              ))}
            <button className="btn primary" type="button" onClick={() => go('/backups')}>
              Review backup coverage
            </button>
          </>
        )}
      </Sheet>
    </div>
  );
}
