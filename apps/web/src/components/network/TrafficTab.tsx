import type { NetworkView, SecurityEvent, TrafficView } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppContext } from '../../context/AppContext';
import { formatBytes, type IconName } from '../../lib/format';
import { formatLogTimeShort, nodeDisplayName } from '../../lib/network';
import { trafficPair, wanChart } from '../../lib/networkTraffic';
import { Icon } from '../Icon';
import { NetworkSheet } from './NetworkSheet';

const eventIcon: Record<SecurityEvent['kind'], IconName> = {
  probe: 'radar',
  blocked: 'ban',
  upnp: 'door',
  device: 'plus',
  scan: 'eye',
  dns: 'globe',
  login: 'key',
  other: 'alert',
};

function WanPanel({ wan }: { wan: TrafficView['wan'] }) {
  const { mode } = useAppContext();
  const { bars, maximum, hasSamples } = wanChart(wan, mode === 'demo');
  const [hour, setHour] = useState<number>();
  const current = hour != null ? bars[hour] : undefined;
  const value = (n: number | null | undefined) => (n == null ? '—' : formatBytes(n));
  const name = current ? `${current.ago} h ago` : 'WAN · 24 hours';
  const inbound = value(current ? current.inbound : wan.inBytes24h),
    outbound = value(current ? current.outbound : wan.outBytes24h);
  return (
    <section className="tile nw-panel">
      <div className="kw-heading">
        <h3>WAN · 24 hours</h3>
        <small>{current ? name : 'Router traffic'}</small>
      </div>
      <div className="nw-wan-totals">
        <span className="nw-name">
          <b>{inbound}</b>
          <small>Inbound</small>
        </span>
        <span className="nw-name">
          <b>{outbound}</b>
          <small>Outbound</small>
        </span>
        {hasSamples && <small>±{formatBytes(maximum)} / h</small>}
      </div>
      {!hasSamples ? (
        <small className="nw-empty">Waiting for hourly router counters</small>
      ) : (
        <>
          <div className="nw-bars" onPointerLeave={() => setHour(undefined)}>
            {bars.map(({ ago, inbound, outbound }, i) => (
              <span key={ago} data-active={i === hour}>
                <span>
                  <i style={{ height: `${((inbound ?? 0) * 100) / maximum}%` }} />
                </span>
                <span>
                  <i style={{ height: `${((outbound ?? 0) * 100) / maximum}%` }} />
                </span>
              </span>
            ))}
            <input
              type="range"
              min={0}
              max={bars.length - 1}
              value={hour ?? bars.length - 1}
              aria-label="Inspect hourly WAN traffic"
              aria-valuetext={`${name} · ${inbound} inbound · ${outbound} outbound`}
              onChange={(e) => setHour(e.currentTarget.valueAsNumber)}
              onFocus={(e) => setHour(e.currentTarget.valueAsNumber)}
              onBlur={() => setHour(undefined)}
              onPointerMove={(e) => {
                if (e.pointerType === 'touch') return;
                const rect = e.currentTarget.getBoundingClientRect();
                setHour(
                  Math.min(
                    bars.length - 1,
                    Math.max(0, Math.floor(((e.clientX - rect.left) * bars.length) / rect.width)),
                  ),
                );
              }}
            />
          </div>
          <div className="nw-times">
            {['24 h ago', '18 h', '12 h', '6 h', 'Now'].map((label) => (
              <small key={label}>{label}</small>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function EventInfo({ event }: { event: SecurityEvent }) {
  const tone = event.severity === 'crit' ? 'nw-bad' : event.severity === 'warn' ? 'nw-warn' : 'nw-neutral';
  return (
    <>
      <span className={`nw-stamp ${tone}`}>
        <Icon name={event.severity === 'info' ? eventIcon[event.kind] : 'alert'} size={17} />
      </span>
      <span className="nw-name">
        <b>{event.title}</b>
        <small>{event.verdict}</small>
      </span>
      <small title={event.time}>{formatLogTimeShort(event.time)}</small>
    </>
  );
}

export function TrafficTab({ network }: { network: NetworkView }) {
  const nav = useNavigate();
  const [eventId, setEventId] = useState<string>();
  const { wan, talkers, blocked, events } = network.traffic;
  const event = events.find((e) => e.id === eventId);
  const host = (id?: string) =>
    id ? network.nodes.find((n) => n.id === id || n.hostId === id || n.label === id) : undefined;
  const eventHost = host(event?.hostId);
  const hostId = eventHost?.hostId ?? event?.hostId;
  const largest = Math.max(1, ...talkers.flatMap((t) => [t.inBytes, t.outBytes]));
  const blockPeak = Math.max(1, ...blocked.map((b) => b.count));
  return (
    <div className="nw-split">
      <div className="nw-stack">
        <WanPanel wan={wan} />
        <section className="tile nw-panel">
          <div className="kw-heading">
            <h3>Top talkers</h3>
            <small>Host traffic</small>
          </div>
          {!talkers.length && <small>No host counters yet</small>}
          {talkers.map((t) => {
            const node = host(t.hostId);
            const pair = trafficPair(t.inBytes, t.outBytes);
            return (
              <button
                type="button"
                key={t.hostId}
                className="nw-row nw-talker"
                onClick={() => nav(`/hosts/${encodeURIComponent(node?.hostId ?? t.hostId)}?tab=connections`)}
              >
                <span className="nw-name">
                  <b>{node ? nodeDisplayName(node) : t.hostId}</b>
                  <small>
                    {pair.total} {pair.unit}
                  </small>
                </span>
                <span className="nw-dual" aria-hidden="true">
                  <i style={{ width: `${(t.inBytes * 45) / largest}%` }} />
                  <i style={{ width: `${(t.outBytes * 45) / largest}%` }} />
                </span>
                <span className="nw-name">
                  <b>
                    <span>{pair.inbound}</span> / <span>{pair.outbound}</span>
                  </b>
                  <small>{pair.unit} in / out</small>
                </span>
              </button>
            );
          })}
        </section>
      </div>
      <div className="nw-stack">
        <section className="tile nw-panel">
          <div className="kw-heading">
            <h3>Blocked</h3>
          </div>
          {!blocked.length && <small>No counters reported</small>}
          <div className="nw-blocked">
            {blocked.map((b) => (
              <div className="nw-name" key={b.kind}>
                <b>{b.count.toLocaleString()}</b>
                <small>{b.kind}</small>
                <span className="nw-meter">
                  <i style={{ width: `${(b.count * 100) / blockPeak}%` }} />
                </span>
              </div>
            ))}
          </div>
        </section>
        <section className="tile nw-panel">
          <div className="kw-heading">
            <h3>Events</h3>
            <button className="kw-text" type="button" onClick={() => nav('/logs')}>
              Logs
              <Icon name="chev" size={13} />
            </button>
          </div>
          {!events.length && <small>No reported events</small>}
          {events.map((e) => (
            <button type="button" key={e.id} className="nw-row" onClick={() => setEventId(e.id)}>
              <EventInfo event={e} />
              <Icon name="chev" size={14} />
            </button>
          ))}
        </section>
      </div>
      {event && (
        <NetworkSheet
          title="Traffic event"
          icon={eventIcon[event.kind]}
          onClose={() => setEventId(undefined)}
          summary={
            <div className="nw-row">
              <EventInfo event={event} />
            </div>
          }
          fields={[
            ['Host', eventHost ? nodeDisplayName(eventHost) : event.hostId],
            ['Time', event.time],
            ['Verdict', event.verdict],
          ]}
          actions={
            <>
              {hostId && (
                <button type="button" className="btn soft" onClick={() => nav(`/hosts/${encodeURIComponent(hostId)}`)}>
                  Open host
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                onClick={() => nav(hostId ? `/logs?host=${encodeURIComponent(hostId)}` : '/logs')}
              >
                <Icon name="arrRight" size={16} />
                {hostId ? 'Host logs' : 'Logs'}
              </button>
            </>
          }
        />
      )}
    </div>
  );
}
