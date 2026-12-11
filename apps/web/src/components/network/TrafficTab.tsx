import type { NetworkView, SecurityEvent } from '@keepwatch/shared';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { IconName } from '../../lib/format';
import { formatCompactCount, nodeDisplayName, nodeGlyph } from '../../lib/network';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { Trend } from '../Trend';

const GB = 1024 ** 3;

const EVENT_ICON: Record<SecurityEvent['kind'], IconName> = {
  probe: 'radar',
  blocked: 'ban',
  upnp: 'door',
  device: 'plus',
  scan: 'eye',
  dns: 'globe',
  login: 'key',
  other: 'alert',
};

const BLOCKED_ICONS: IconName[] = ['radar', 'globe', 'key', 'camera'];

interface TrafficTabProps {
  network: NetworkView;
}

export function TrafficTab({ network }: TrafficTabProps) {
  const navigate = useNavigate();
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const { wan, talkers, blocked, events } = network.traffic;
  const nodeMap = useMemo(() => new Map(network.nodes.map((n) => [n.id, n])), [network.nodes]);

  const inValues = wan.in?.values ?? [];
  const outValues = wan.out?.values ?? [];
  const numericAll = [...inValues, ...outValues].filter((v): v is number => v !== null && Number.isFinite(v));
  const maxSeries = numericAll.length > 0 ? Math.max(...numericAll) : 10;
  const hasWan = numericAll.length > 0 || wan.inBytes24h != null || wan.outBytes24h != null;

  const inGb = wan.inBytes24h != null ? Math.round(wan.inBytes24h / GB) : 0;
  const outGb = wan.outBytes24h != null ? Math.round(wan.outBytes24h / GB) : 0;

  const maxTalker = useMemo(() => Math.max(1, ...talkers.map((t) => t.inBytes + t.outBytes)), [talkers]);

  return (
    <div className="trgrid">
      {/* In / Out area chart */}
      <div className="tile traffic wide">
        <div className="io">
          <div>
            <span className="iog in">
              <Icon name="arrDown" size={16} />
            </span>
            <b>{inGb}</b>
            <small>GB in</small>
          </div>
          <div>
            <span className="iog out">
              <Icon name="arrUp" size={16} />
            </span>
            <b>{outGb}</b>
            <small>GB out</small>
          </div>
          <span className="sl">
            <Icon name="clock" size={14} />
            Today
          </span>
        </div>

        {!hasWan ? (
          <div className="ioc-empty">
            <Hoot mood="sleepy" size={44} tone="light" />
            <small>Waiting for router counters</small>
          </div>
        ) : (
          <>
            <div className="ioc">
              <Trend values={inValues} width={780} height={150} tone="sky" min={0} max={maxSeries} dot={false} />
              <Trend
                values={outValues}
                width={780}
                height={150}
                tone="sky"
                min={0}
                max={maxSeries}
                dot={false}
                className="trend-out"
              />
            </div>
            <div className="ticks">
              <span>00</span>
              <span>06</span>
              <span>12</span>
              <span>18</span>
              <span>now</span>
            </div>
          </>
        )}
      </div>

      {/* Blocked counts 2x2 */}
      <div className="blk4">
        {blocked.length === 0 && (
          <div className="tile bk1 zero bk-none">
            <span className="sg">
              <Icon name="shield" size={18} />
            </span>
            <b>0</b>
            <span>blocked</span>
          </div>
        )}
        {blocked.map((b, idx) => (
          <div key={b.kind} className={`tile bk1${b.count === 0 ? ' zero' : ''}`}>
            <span className="sg">
              <Icon name={BLOCKED_ICONS[idx % BLOCKED_ICONS.length] ?? 'shield'} size={18} />
            </span>
            <b>{formatCompactCount(b.count)}</b>
            <span>{b.kind}</span>
          </div>
        ))}
      </div>

      {/* Top talkers */}
      <div className="tile talkers">
        <span className="sl">
          <Icon name="up" size={14} />
          Top talkers
        </span>
        {talkers.length === 0 ? (
          <div className="allgood">
            <Icon name="up" size={15} />
            <b>No host traffic yet</b>
          </div>
        ) : (
          talkers.map((t) => {
            const node = nodeMap.get(t.hostId);
            const inFrac = (t.inBytes / maxTalker) * 100;
            const outFrac = (t.outBytes / maxTalker) * 100;
            const totalGb = Math.round((t.inBytes + t.outBytes) / GB);
            return (
              <button
                key={t.hostId}
                type="button"
                className="tk"
                onClick={() => navigate(`/hosts/${t.hostId}?tab=connections`)}
              >
                <span className="who">
                  <Icon name={node ? nodeGlyph(node) : 'server'} size={15} />
                  {node ? nodeDisplayName(node) : t.hostId}
                </span>
                <span className="tb">
                  <i className="in" style={{ width: `${inFrac.toFixed(1)}%` }} />
                  <i className="out" style={{ width: `${outFrac.toFixed(1)}%` }} />
                </span>
                <b>
                  {totalGb}
                  <small> GB</small>
                </b>
              </button>
            );
          })
        )}
      </div>

      {/* Security events (verdict on tap) */}
      <div className="tile events">
        <span className="sl">
          <Icon name="shield" size={14} />
          Events
        </span>
        {events.length === 0 ? (
          <div className="allgood">
            <Icon name="check" size={15} />
            <b>Nothing unusual</b>
          </div>
        ) : (
          events.map((ev) => {
            const open = expandedEventId === ev.id;
            const sevTone = ev.severity === 'crit' ? 'crit' : ev.severity === 'warn' ? 'warn' : 'ok';
            const hostId = ev.hostId === 'gateway' ? 'router' : ev.hostId;
            return (
              <div key={ev.id} className={`ev-wrap${open ? ' open' : ''}`}>
                <button
                  type="button"
                  className={`ev t-${sevTone}${ev.kind === 'device' ? ' kwev' : ''}`}
                  onClick={() => setExpandedEventId((prev) => (prev === ev.id ? null : ev.id))}
                  aria-expanded={open}
                  title={ev.verdict}
                >
                  <span className="eg">
                    {ev.kind === 'device' ? (
                      <Hoot mood="curious" size={22} tone="light" />
                    ) : (
                      <Icon name={EVENT_ICON[ev.kind] ?? 'alert'} size={15} />
                    )}
                  </span>
                  <b>{ev.title}</b>
                  <small>{ev.time}</small>
                </button>
                {open && (
                  <div className="ev-verdict">
                    <span className={`chip t-${sevTone}`}>
                      <Icon name={sevTone === 'ok' ? 'check' : 'alert'} size={11} />
                      {ev.verdict}
                    </span>
                    {hostId && (
                      <button type="button" className="chip hover" onClick={() => navigate(`/hosts/${hostId}`)}>
                        <Icon name="ext" size={11} />
                        {ev.hostId}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
