import type { HostSummary, Monitor } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useHosts, useMonitors } from '../api/queries';
import { Drifts } from '../components/Drifts';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Bars90, StatusIcon } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { Shell } from '../components/Shell';
import { Trend } from '../components/Trend';
import { hostDisplayName, shortUrl, statusToTone } from '../lib/format';

const latency = (m: Monitor) =>
  m.responseMs != null ? `${m.responseMs} ms` : m.status === 'crit' || m.status === 'down' ? 'Down' : '—';
const uptime = (m: Monitor) => (m.uptime30d == null ? '—' : `${m.uptime30d}%`);
const status = { ok: 'Up', warn: 'Degraded', crit: 'Critical', down: 'Down', unknown: 'Unknown' };

function Latency({ m }: { m: Monitor }) {
  const points = m.latency24h?.values ?? [];
  const samples = points.filter((val): val is number => val != null && Number.isFinite(val));
  if (!samples.length) return <div className="kw-empty-slot">No latency samples yet.</div>;
  const hi = Math.ceil(Math.max(...samples)),
    lo = Math.floor(Math.min(...samples));
  const labels = hi === lo ? [hi] : [hi, Math.round((hi + lo) * 5) / 10, lo];
  return (
    <div className="kw-latency">
      <div>
        {labels.map((v) => (
          <small key={v}>{v} ms</small>
        ))}
      </div>
      <Trend
        values={points}
        width={308}
        height={164}
        tone={m.status === 'down' || m.status === 'crit' ? 'crit' : 'sky'}
        dot={false}
        min={lo}
        max={hi}
      />
      <div className="kw-meta">
        <small>24 h ago</small>
        <small>Now</small>
      </div>
    </div>
  );
}
function Inspection({ m, host, details }: { m: Monitor; host?: HostSummary; details?: () => void }) {
  const go = useNavigate();
  return (
    <>
      <div className="kw-heading">
        <h2>{m.name}</h2>
        <small className="kw-muted">24 h</small>
      </div>
      <div className="kw-meta">
        <span className="kw-inline">
          <StatusIcon tone={statusToTone(m.status)} />
          <span>
            <b>{shortUrl(m.target)}</b>
            <small className="kw-muted">
              {m.kind.toUpperCase()} · {status[m.status]}
            </small>
          </span>
        </span>
        <b className={`kw-note t-${statusToTone(m.status)}`}>{latency(m)}</b>
      </div>
      <Latency m={m} />
      {details ? (
        <button type="button" className="btn primary" onClick={details}>
          <Icon name="arrRight" size={16} />
          Check details
        </button>
      ) : (
        <>
          <dl className="kw-facts">
            <div>
              <dt>Target</dt>
              <dd>{m.target}</dd>
            </div>
            <div>
              <dt>Uptime · 30 days</dt>
              <dd>{uptime(m)}</dd>
            </div>
            <div>
              <dt>Last response</dt>
              <dd>{latency(m)}</dd>
            </div>
            {host && (
              <div>
                <dt>Host</dt>
                <dd>{host.name}</dd>
              </div>
            )}
          </dl>
          {!!m.days.length && (
            <>
              <h3>Last {m.days.length} days</h3>
              <div className="kw-stack">
                {m.days.match(/.{1,30}/g)?.map((days, i) => (
                  <div
                    className="kw-days"
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed chronological intervals
                    key={i}
                  >
                    <small>{m.days.length - i * 30} d</small>
                    <Bars90 days={days} />
                  </div>
                ))}
              </div>
              <div className="kw-inline kw-legend">
                <span>Up</span>
                <span>Degraded</span>
                <span>Down</span>
                <span>No sample</span>
              </div>
            </>
          )}
          {host && (
            <div className="kw-inline">
              <button
                type="button"
                className="btn primary"
                onClick={() => go(`/hosts/${encodeURIComponent(host.id)}?tab=metrics`)}
              >
                Host metrics
              </button>
              <button
                type="button"
                className="btn soft"
                onClick={() => go(`/logs?host=${encodeURIComponent(host.id)}`)}
              >
                View logs
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
export function MonitorsPage() {
  const { data, isLoading } = useMonitors();
  const { data: hosts = [] } = useHosts();
  const [params, setParams] = useSearchParams();
  const [details, setDetails] = useState(false);
  const list = data?.monitors ?? [];
  const issues = list.filter((m) => m.status !== 'ok');
  const current =
    list.find((m) => m.id === params.get('check')) ??
    issues.find((m) => ['crit', 'down'].includes(m.status)) ??
    issues.toSorted((a, b) => (b.responseMs ?? -1) - (a.responseMs ?? -1))[0] ??
    list[0];
  const host = (id?: string) =>
    hosts.find((h) => h.id === id) ?? (id === 'gateway' ? hosts.find((h) => h.kind === 'router') : undefined);
  const select = (m: Monitor) => {
    setParams({ check: m.id }, { replace: true });
    if (window.matchMedia('(max-width:1000px)').matches || current?.id === m.id) setDetails(true);
  };
  return (
    <Shell title="Monitors">
      {!data ? (
        <PageState label="monitors" loading={isLoading} />
      ) : (
        <div className="kw-split kw-checks">
          <div className="kw-stack">
            <section className="kw-panel kw-availability">
              <div className="kw-heading">
                <h2>Availability</h2>
                <span className={`kw-note t-${issues.length ? 'warn' : 'ok'}`}>
                  {issues.length ? `${issues.length} to check` : list.length ? 'All up' : 'No checks'}
                </span>
              </div>
              {list.length ? (
                <>
                  <div className="kw-check-row kw-check-head">
                    <span>Check</span>
                    <span>90 days → now</span>
                    <span>30 days</span>
                    <span>Latency</span>
                  </div>
                  {list.map((m) => (
                    <button
                      type="button"
                      className="kw-check-row"
                      key={m.id}
                      aria-pressed={m.id === current?.id}
                      onClick={() => select(m)}
                    >
                      <span className="kw-inline">
                        <StatusIcon tone={statusToTone(m.status)} />
                        <span>
                          <b>{m.name}</b>
                          <small className="kw-muted">
                            {m.kind.toUpperCase()} · {shortUrl(m.target)}
                          </small>
                        </span>
                      </span>
                      <Bars90 days={m.days} />
                      <b className={`t-${statusToTone(m.status)}`}>{uptime(m)}</b>
                      <span>
                        <b>{latency(m)}</b>
                        {m.latency24h && (
                          <Trend values={m.latency24h.values} tone="sky" width={100} height={26} dot={false} />
                        )}
                      </span>
                    </button>
                  ))}
                </>
              ) : (
                <p>No availability checks reported.</p>
              )}
            </section>
            <section className="kw-panel">
              <div className="kw-heading">
                <h2>Slow drift</h2>
              </div>
              {data.drifts.length ? (
                <Drifts items={data.drifts} hostName={(id) => hostDisplayName(host(id), id)} />
              ) : (
                <p>No active drifts.</p>
              )}
            </section>
          </div>
          {current && (
            <>
              <div className="kw-stack kw-inspect">
                <section className="kw-panel" aria-live="polite">
                  <Inspection m={current} host={host(current.hostId)} details={() => setDetails(true)} />
                </section>
                {!!issues.length && (
                  <section className="kw-panel">
                    <h2>Needs attention</h2>
                    {issues.map((m) => (
                      <button type="button" key={m.id} className="kw-list-row" onClick={() => select(m)}>
                        <StatusIcon tone={statusToTone(m.status)} />
                        <span>
                          <b>{m.name}</b>
                          <small>{shortUrl(m.target)}</small>
                        </span>
                        <b>{latency(m)}</b>
                        <Icon name="chev" size={15} />
                      </button>
                    ))}
                  </section>
                )}
              </div>
              <Sheet
                ariaLabel="Check details"
                open={details}
                onClose={() => setDetails(false)}
                className="kw-check-sheet"
              >
                <div className="shead">
                  <h2>Check details</h2>
                  <button type="button" className="xbtn" aria-label="Close" onClick={() => setDetails(false)}>
                    <Icon name="x" />
                  </button>
                </div>
                <Inspection m={current} host={host(current.hostId)} />
              </Sheet>
            </>
          )}
        </div>
      )}
    </Shell>
  );
}
