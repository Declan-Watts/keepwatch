import type { HostSummary, ServiceSummary } from '@keepwatch/shared';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useHosts, useServices } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { Shell } from '../components/Shell';
import { hostDisplayName, hostGlyph } from '../lib/format';

type ServiceFilter = 'all' | 'running' | 'stopped';

function serviceTone(svc: ServiceSummary): 'ok' | 'warn' | 'off' {
  if (svc.state !== 'running') return 'off';
  return svc.restarts && svc.restarts > 0 ? 'warn' : 'ok';
}

export function ServicesPage() {
  const navigate = useNavigate();
  const { data: services = [], isLoading } = useServices();
  const { data: hosts = [] } = useHosts();
  const [filter, setFilter] = useState<ServiceFilter>('all');

  const hostMap = useMemo(() => new Map<string, HostSummary>(hosts.map((h) => [h.id, h])), [hosts]);

  const runningCount = services.filter((s) => s.state === 'running').length;
  const stoppedCount = services.length - runningCount;
  const totalPorts = services.reduce((acc, s) => acc + s.ports.length, 0);
  const publicCount = services.filter((s) => s.ports.some((p) => p.public)).length;

  const filtered = useMemo(() => {
    if (filter === 'all') return services;
    if (filter === 'running') return services.filter((s) => s.state === 'running');
    return services.filter((s) => s.state !== 'running');
  }, [services, filter]);

  // Group by hostId and distribute into up to 4 balanced columns (matching Glance's masonry columns)
  const columns = useMemo(() => {
    const grouped = new Map<string, ServiceSummary[]>();
    for (const svc of filtered) {
      const list = grouped.get(svc.hostId) ?? [];
      list.push(svc);
      grouped.set(svc.hostId, list);
    }
    const entries = [...grouped.entries()].sort((a, b) => b[1].length - a[1].length);
    const cols: [string, ServiceSummary[]][][] = [[], [], [], []];
    const heights = [0, 0, 0, 0];

    for (const entry of entries) {
      let minIdx = 0;
      for (let i = 1; i < heights.length; i += 1) {
        if ((heights[i] ?? 0) < (heights[minIdx] ?? 0)) minIdx = i;
      }
      cols[minIdx]?.push(entry);
      heights[minIdx] = (heights[minIdx] ?? 0) + entry[1].length + 2;
    }
    return cols.filter((col) => col.length > 0);
  }, [filtered]);

  return (
    <Shell title="Services">
      {isLoading ? (
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading services…</b>
        </div>
      ) : (
        <>
          <div className="svtop">
            <div className="tile sstat t-ok">
              <span className="sg">
                <Icon name="play" size={20} />
              </span>
              <b>{runningCount}</b>
              <span>Running</span>
            </div>
            <div className="tile sstat t-off">
              <span className="sg">
                <Icon name="pause" size={20} />
              </span>
              <b>{stoppedCount}</b>
              <span>Stopped</span>
            </div>
            <div className="tile sstat">
              <span className="sg">
                <Icon name="port" size={20} />
              </span>
              <b>{totalPorts}</b>
              <span>Ports</span>
            </div>
            <div className="tile sstat t-warn">
              <span className="sg">
                <Icon name="globe" size={20} />
              </span>
              <b>{publicCount}</b>
              <span>Public</span>
            </div>
            <nav className="seg" aria-label="Filter services">
              {(['all', 'running', 'stopped'] as const).map((k) => (
                <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
                  {k === 'all' ? 'All' : k === 'running' ? 'Running' : 'Stopped'}
                </button>
              ))}
            </nav>
          </div>

          {columns.length === 0 ? (
            <div className="tile empty">
              <Hoot mood="curious" size={56} />
              <b>No matching services</b>
            </div>
          ) : (
            <div className="svcols">
              {columns.map((col, colIdx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Masonry column slots
                <div key={`col-${colIdx}`} className="svcol">
                  {col.map(([hostId, list]) => {
                    const host = hostMap.get(hostId);
                    const down = host?.status === 'down';
                    return (
                      <div key={hostId} className={`tray svtray t-${down ? 'down' : 'ok'}`}>
                        <button
                          type="button"
                          className="trayhead"
                          onClick={() => navigate(`/hosts/${hostId}?tab=containers`)}
                        >
                          <Icon name={hostGlyph(host)} size={16} />
                          <b>{hostDisplayName(host, hostId)}</b>
                          {down && (
                            <span className="chip t-crit">
                              <Icon name="x" size={11} />
                              down
                            </span>
                          )}
                          <span className="mini">{list.length}</span>
                          <Icon name="chev" size={14} className="chev" />
                        </button>
                        <div className="srows">
                          {list.map((svc) => {
                            const t = serviceTone(svc);
                            return (
                              <div key={svc.id} className={`srow t-${t}`}>
                                <i className="dot" />
                                <b>{svc.name}</b>
                                <span className="pchips">
                                  {svc.ports.slice(0, 2).map((p) => (
                                    <code
                                      key={`${p.port}-${p.protocol}`}
                                      className={p.public ? 'pub t-ok' : undefined}
                                      title={p.public ? 'Open to the internet' : undefined}
                                    >
                                      {p.public && <Icon name="globe" size={11} />}
                                      {p.port}
                                    </code>
                                  ))}
                                  {svc.ports.length > 2 && <code>+{svc.ports.length - 2}</code>}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Shell>
  );
}
