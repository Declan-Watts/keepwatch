import type { HostSummary, OverviewView } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApprovals, useLogs, useNetwork, useOverview } from '../api/queries';
import { Drifts } from '../components/Drifts';
import { Grove } from '../components/Grove';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Ring, type RingTone, StatusIcon } from '../components/Ring';
import { Shell, useInbox } from '../components/Shell';
import { displaySummary } from '../components/settings/metadata';
import { Trend } from '../components/Trend';
import { findingDrift, findingGlyph, severityTone } from '../lib/findings';
import { formatDuration, hostDisplayName, hostGlyph, pct, statusToTone } from '../lib/format';
import { historyWindow } from '../lib/historyWindow';
import { pendingApprovals } from '../lib/runFlow';

const clock = (when: string) =>
  Number.isNaN(Date.parse(when))
    ? when
    : new Date(when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
function Dial({
  value,
  total,
  label,
  info,
  tone,
  to,
}: {
  value: number;
  total: number;
  label: string;
  info: string;
  tone: RingTone;
  to: string;
}) {
  const navigate = useNavigate();
  const segs =
    total > 0 && total <= 16 ? Array.from({ length: total }, (_, n) => (n < value ? tone : null)) : undefined;
  return (
    <button type="button" onClick={() => navigate(to)} className="kw-dial">
      <span>
        <Ring size={110} stroke={8} segs={segs} tone={tone} frac={total ? value / total : 0} />
        <b>
          {total ? value : '—'}
          {total > 0 && <small>/{total}</small>}
        </b>
      </span>
      <span>
        <b>{label}</b>
        <small>{info}</small>
      </span>
    </button>
  );
}
function Health({ ov }: { ov: OverviewView }) {
  const { data } = useNetwork();
  const net = data?.status === 'ready' ? data.data : null;
  const tested = net?.forwards.filter((f) => f.probe) ?? [];
  return (
    <section className="kw-health kw-panel">
      <Dial
        label="Online"
        info={`${ov.hosts.total} machines`}
        tone={ov.hosts.up === ov.hosts.total ? 'ok' : 'crit'}
        value={ov.hosts.up}
        total={ov.hosts.total}
        to="/hosts"
      />
      <Dial
        label="Off-site"
        info="Backup items"
        tone="sky"
        value={ov.offsite.covered}
        total={ov.offsite.total}
        to="/backups"
      />
      <Dial
        label="Answering"
        info={
          net?.probe?.lastRunAt
            ? `Probe · ${clock(net.probe.lastRunAt)}`
            : tested.length
              ? 'Outside probe'
              : 'No probe results'
        }
        tone="warn"
        value={tested.filter((f) => f.probe?.state === 'open').length}
        total={tested.length}
        to="/network?tab=exposure"
      />
    </section>
  );
}
function Machine({ host: h }: { host: HostSummary }) {
  const go = useNavigate();
  const disk = h.disk && h.disk.total > 0 ? pct(h.disk.used, h.disk.total) : null;
  const tone = statusToTone(h.status);
  const pressure = disk !== null && disk >= 85;
  const history = historyWindow(pressure ? h.disk30d : h.cpu24h);
  const label =
    h.status === 'down'
      ? 'Offline'
      : h.status === 'unknown'
        ? 'Unknown'
        : disk !== null && disk >= 85
          ? `Disk ${disk}%`
          : (h.reason ??
            (h.cpuPct != null
              ? `CPU ${Math.round(h.cpuPct)}%`
              : h.uptimeSeconds != null
                ? formatDuration(h.uptimeSeconds)
                : 'Online'));
  return (
    <button type="button" className="kw-machine hover" onClick={() => go(`/hosts/${encodeURIComponent(h.id)}`)}>
      <span className="kw-meta">
        <span className={`kw-stamp t-${tone}`}>
          <Icon name={hostGlyph(h)} size={17} />
        </span>
        <StatusIcon tone={tone} />
      </span>
      <b>{hostDisplayName(h)}</b>
      <small title={label}>{label}</small>
      {history && h.status !== 'down' ? (
        <span title={`${pressure ? 'Disk' : 'CPU'} · ${history.label}`}>
          <Trend
            values={history.values}
            tone={tone === 'warn' ? 'warn' : tone === 'crit' ? 'crit' : 'ok'}
            dot={false}
          />
        </span>
      ) : (
        <span className="kw-no-sample">—</span>
      )}
    </button>
  );
}
function Briefing({ ov }: { ov: OverviewView }) {
  const navigate = useNavigate();
  const open = useInbox();
  const { data: approvals } = useApprovals();
  const pending = pendingApprovals(approvals);
  const [timeline, setTimeline] = useState(false);
  const { data: log } = useLogs({ limit: 12 }, { enabled: timeline });
  const top = ov.findings[0];
  const first = pending[0];
  const count = ov.findings.length + pending.length;
  const name = (id: string) =>
    hostDisplayName(
      ov.hostSummaries.find((h) => h.id === id),
      id,
    );
  const focus = top?.hostId ? name(top.hostId) : 'Home lab';
  const goPrimary = () => (top ? open(top) : first ? open('inbox') : navigate('/assistant'));
  return (
    <>
      <div className="kw-meta kw-overline">
        <small>Home lab · {clock(ov.generatedAt)}</small>
        <div className="kw-mode">
          <button type="button" aria-pressed={!timeline} onClick={() => setTimeline(false)}>
            Briefing
          </button>
          <button type="button" aria-pressed={timeline} onClick={() => setTimeline(true)}>
            Timeline
          </button>
        </div>
      </div>
      <div className="kw-briefing">
        <div className="kw-lead">
          <section className="kw-priority">
            <Grove mood={top?.severity === 'crit' ? 'alert' : top ? 'concerned' : first ? 'asking' : 'all-clear'} />
            <div>
              <small>Hoot · {focus}</small>
              <h2>{top?.title ?? (first ? 'Approval requested' : 'All clear')}</h2>
              <small>{top?.basedOn.join(' · ') || first?.tool || 'No outstanding findings'}</small>
              <button type="button" className="btn primary" onClick={goPrimary}>
                <Icon name="arrRight" size={17} />
                {top ? 'Review finding' : first ? 'Review request' : 'Open assistant'}
              </button>
            </div>
          </section>
          <Health ov={ov} />
          <section className="kw-panel kw-fleet">
            <div className="kw-heading">
              <h2>{timeline ? 'Latest events' : 'Machines'}</h2>
              <button type="button" className="kw-text" onClick={() => navigate(timeline ? '/logs' : '/hosts')}>
                {timeline ? 'All logs' : 'All hosts'}
                <Icon name="chev" size={14} />
              </button>
            </div>
            {timeline ? (
              log?.status === 'ready' && log.data.lines.length ? (
                log.data.lines.map((l) => (
                  <button
                    type="button"
                    className="kw-list-row"
                    key={l.id}
                    onClick={() => navigate(`/logs?host=${encodeURIComponent(l.hostId)}`)}
                  >
                    <time>{clock(l.time)}</time>
                    <span>
                      <b>
                        {name(l.hostId)} · {l.source}
                      </b>
                      <small>{l.message}</small>
                    </span>
                    <Icon name="chev" />
                  </button>
                ))
              ) : (
                <p>No recent events.</p>
              )
            ) : (
              <div className="kw-machines">
                {ov.hostSummaries.map((h) => (
                  <Machine key={h.id} host={h} />
                ))}
                {!ov.hostSummaries.length && <p>Waiting for hosts.</p>}
              </div>
            )}
          </section>
        </div>
        <div className="kw-secondary">
          <section className="kw-panel kw-queue">
            <div className="kw-heading">
              <h2>Needs you</h2>
              <button className="kw-text" type="button" onClick={() => open('inbox')}>
                {count} {count === 1 ? 'item' : 'items'}
                <Icon name="chev" size={14} />
              </button>
            </div>
            {first && (
              <button className="kw-list-row" type="button" onClick={() => open('inbox')}>
                <Hoot mood="asking" size={40} />
                <span>
                  <b>{first.kind === 'mcp-tool' ? 'MCP approval' : 'Action approval'}</b>
                  <small>{displaySummary(first.args) ?? first.plan?.hostId ?? first.tool}</small>
                </span>
                <b className="kw-count">{pending.length}</b>
                <Icon name="chev" size={14} />
              </button>
            )}
            {ov.findings.slice(0, 6).map((f) => (
              <button className="kw-list-row" type="button" key={f.id} onClick={() => open(f)}>
                <span className={`kw-stamp t-${severityTone(f.severity)}`}>
                  <Icon name={findingGlyph(f)} size={19} />
                </span>
                <span>
                  <b>{f.title}</b>
                  <small>
                    {[f.hostId && name(f.hostId), findingDrift(f, ov.drifts)?.label ?? f.basedOn[0]]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                <StatusIcon tone={severityTone(f.severity)} />
                <Icon name="chev" size={14} />
              </button>
            ))}
            {ov.findings.length > 6 && (
              <button type="button" className="kw-text" onClick={() => open('inbox')}>
                View all {count} <Icon name="chev" size={14} />
              </button>
            )}
            {!count && <small>No findings or requests.</small>}
          </section>
          <section className="kw-panel kw-drift-wrap">
            <div className="kw-heading">
              <h2>Slow drift</h2>
              <button type="button" className="kw-text" onClick={() => navigate('/monitors')}>
                Monitors <Icon name="chev" size={14} />
              </button>
            </div>
            {ov.drifts.length ? <Drifts items={ov.drifts} hostName={name} /> : <p>No trends to review.</p>}
          </section>
        </div>
      </div>
    </>
  );
}
export function OverviewPage() {
  const { data, isLoading } = useOverview();
  return (
    <Shell title="Overview">
      {data ? <Briefing ov={data} /> : <PageState loading={isLoading} label="lab state" />}
    </Shell>
  );
}
