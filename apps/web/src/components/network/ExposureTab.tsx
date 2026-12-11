import type { NetworkView, PortForward, Status, TopologyNode, VirtualHost } from '@keepwatch/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { HOUSE_W, houseLayout, houseShellPath } from '../../lib/exposure';
import { statusToTone } from '../../lib/format';
import { nodeDisplayName, nodeGlyph, shortSiteName } from '../../lib/network';
import { PHONE_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';

const GLOBE = { x: 80, y: 340 };
const ROUTER = { x: 196, y: 340 };
/** Demo-only LAN links drawn inside the house (live labs show their links on the Map). */
const DEMO_LAN_LINKS: [string, string][] = [
  ['edge', 'devbox'],
  ['edge', 'home'],
  ['media', 'nas'],
];

const VERDICT_META: Record<Status, { icon: 'lock' | 'unlock' | 'x'; label: string }> = {
  ok: { icon: 'lock', label: 'Guarded' },
  warn: { icon: 'unlock', label: 'Check' },
  crit: { icon: 'x', label: 'No answer' },
  down: { icon: 'x', label: 'No answer' },
  unknown: { icon: 'unlock', label: 'Check' },
};

function houseCurve(x1: number, y1: number, x2: number, y2: number): string {
  const m = (x1 + x2) / 2;
  return `M${x1} ${y1} C${m} ${y1} ${m} ${y2} ${x2} ${y2}`;
}

function doorGlyph(f: PortForward): 'lock' | 'unlock' | 'alert' | 'x' {
  if (f.risk === 'warn' && f.source === 'upnp') return 'alert';
  if (f.risk === 'ok') return 'lock';
  if (f.risk === 'crit' || f.risk === 'down') return 'x';
  return 'unlock';
}

interface ExposureTabProps {
  network: NetworkView;
  selectedForwardId: string | null;
  onSelectForward: (forward: PortForward) => void;
  scanning: boolean;
  probeDone: boolean;
  onRunProbe: () => void;
}

interface ProbePillProps {
  scanning: boolean;
  probeDone: boolean;
  probedAt: string;
  onRunProbe: () => void;
}

function ProbePill({ scanning, probeDone, probedAt, onRunProbe }: ProbePillProps) {
  return (
    <div className={`probe${scanning ? ' on' : ''}${probeDone ? ' done' : ''}`}>
      <span className="pg kwp">
        <Hoot mood={scanning ? 'scanning' : 'idle'} size={24} tone="light" />
      </span>
      <b>{scanning ? 'Probing…' : `Probed ${probedAt}`}</b>
      <button
        type="button"
        className="pbtn"
        onClick={onRunProbe}
        disabled={scanning}
        aria-label="Run outside probe"
        title="Run outside probe"
      >
        <Icon name="refresh" size={14} />
      </button>
    </div>
  );
}

export function ExposureTab({
  network,
  selectedForwardId,
  onSelectForward,
  scanning,
  probeDone,
  onRunProbe,
}: ExposureTabProps) {
  const navigate = useNavigate();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(HOUSE_W);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setStageWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = Math.min(1, stageWidth / HOUSE_W);
  const nodeMap = useMemo(() => new Map(network.nodes.map((n) => [n.id, n])), [network.nodes]);
  const layout = useMemo(() => houseLayout(network), [network]);
  const hostPosById = useMemo(() => new Map(layout.hosts.map((h) => [h.node.id, h])), [layout]);
  const blockedEdge = network.edges.find((e) => !e.allowed && e.from === layout.blockedId);
  const blockedPos = layout.blockedId ? hostPosById.get(layout.blockedId) : undefined;
  const routerNode = network.nodes.find((n) => n.kind === 'router');
  const legendRisks = useMemo(() => [...new Set(network.forwards.map((f) => f.risk))], [network.forwards]);
  const probedAt = network.probe?.lastRunAt ?? '—';
  const houseH = layout.height;
  const openHost = (node: TopologyNode) => node.hostId && navigate(`/hosts/${node.hostId}`);

  const probePill = <ProbePill scanning={scanning} probeDone={probeDone} probedAt={probedAt} onRunProbe={onRunProbe} />;

  const blockedTile = blockedEdge && (
    <button type="button" className="tile blocked hover" onClick={() => navigate(`/hosts/${blockedEdge.from}`)}>
      <span className="bg">
        <Icon name={nodeGlyph(nodeMap.get(blockedEdge.from) ?? { id: blockedEdge.from, kind: 'device' })} size={20} />
      </span>
      <div>
        <b>{nodeDisplayName(nodeMap.get(blockedEdge.from) ?? { id: blockedEdge.from, label: blockedEdge.from })}</b>
        <small>
          <Icon name="shield" size={12} />
          walled off
        </small>
      </div>
      <span className="bn">
        <Icon name="ban" size={18} />
        <b>{blockedEdge.attempts24h ?? 0}</b>
      </span>
    </button>
  );

  if (network.forwards.length === 0) {
    return (
      <div className="nw-grid">
        <div className="tile expo-empty">
          {probePill}
          <Hoot mood="all-clear" size={72} tone="light" />
          <b>No open doors</b>
          <small>Nothing from the internet reaches inside.</small>
        </div>
        {blockedTile && <section className="col side">{blockedTile}</section>}
      </div>
    );
  }

  if (isPhone) {
    // Phone: the same story as the house, as a readable vertical list (doors → where they lead).
    const targeted = new Set(network.forwards.map((f) => f.targetHostId).filter(Boolean));
    const others = layout.hosts.filter((h) => !targeted.has(h.node.id) && h.node.id !== layout.blockedId);
    return (
      <div className={`tile expo-phone${scanning ? ' scanning' : ''}`}>
        {probePill}
        <div className="xp-gate">
          <span className="xp-globe">
            <Icon name="globe" size={22} />
          </span>
          <i className="xp-wire" />
          <button
            type="button"
            className="xp-router hover"
            onClick={() => routerNode && openHost(routerNode)}
            disabled={!routerNode?.hostId}
          >
            <Icon name="router" size={20} />
            <span>{routerNode ? nodeDisplayName(routerNode) : 'gateway'}</span>
          </button>
        </div>
        <div className="xp-house">
          <span className="xp-roof" aria-hidden="true">
            <Icon name="home" size={18} />
          </span>
          {network.forwards.map((f) => {
            const tone = statusToTone(f.risk);
            const target = f.targetHostId ? nodeMap.get(f.targetHostId) : undefined;
            const isSel = selectedForwardId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                className={`xp-door t-${tone} hover${isSel ? ' sel' : ''}`}
                onClick={() => onSelectForward(f)}
              >
                <span className="dg">
                  <Icon name={doorGlyph(f)} size={16} />
                </span>
                <b>{f.externalPort}</b>
                {f.source === 'upnp' && <em>UPnP</em>}
                <Icon name="arrRight" size={14} />
                <span className="xp-to">
                  <Icon name={target ? nodeGlyph(target) : 'server'} size={15} />
                  <span>{target ? nodeDisplayName(target) : (f.targetHostId ?? f.targetIp ?? 'host')}</span>
                </span>
              </button>
            );
          })}
          {others.length > 0 && (
            <div className="xp-inside">
              {others.map(({ node }) => {
                const down = node.status === 'down';
                const tone = down ? 'down' : statusToTone(node.status);
                return (
                  <button
                    key={node.id}
                    type="button"
                    className={`xp-host t-${tone} hover`}
                    onClick={() => openHost(node)}
                  >
                    <Icon name={nodeGlyph(node)} size={15} />
                    <span>{nodeDisplayName(node)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {blockedTile}
      </div>
    );
  }

  return (
    <div className="nw-grid">
      <div
        ref={stageRef}
        className={`tile canvas${scanning ? ' scanning' : ''}`}
        style={{ height: Math.round(houseH * scale) }}
      >
        <div
          className="house-stage"
          style={{
            width: HOUSE_W,
            height: houseH,
            transform: `scale(${scale})`,
          }}
        >
          <svg
            className="house"
            width={HOUSE_W}
            height={houseH}
            viewBox={`0 0 ${HOUSE_W} ${houseH}`}
            aria-hidden="true"
          >
            <path className="shell" d={houseShellPath(houseH)} />
            {[-18, 0, 18].map((d) => (
              <path
                key={d}
                className="ln in"
                d={houseCurve(GLOBE.x + 44, GLOBE.y + d / 2, ROUTER.x - 50, ROUTER.y + d)}
              />
            ))}
            {network.forwards.map((f, idx) => {
              const y = layout.doorYs[idx] ?? 0;
              const to = f.targetHostId ? hostPosById.get(f.targetHostId) : undefined;
              const tone = statusToTone(f.risk);
              const sel = selectedForwardId === f.id ? ' sel' : '';
              return (
                <g key={f.id}>
                  <path className={`ln fw t-${tone}${sel}`} d={houseCurve(ROUTER.x + 50, ROUTER.y, 300, y)} />
                  {to && <path className={`ln fw t-${tone}${sel}`} d={houseCurve(412, y, to.x, to.y)} />}
                </g>
              );
            })}
            {DEMO_LAN_LINKS.map(([a, b]) => {
              const pa = hostPosById.get(a);
              const pb = hostPosById.get(b);
              if (!pa || !pb) return null;
              return <path key={`${a}-${b}`} className="ln lan" d={houseCurve(pa.x + pa.w, pa.y, pb.x, pb.y)} />;
            })}
            {blockedPos && (
              <path
                className="ln blk"
                d={`M${blockedPos.x} ${blockedPos.y} C 380 ${blockedPos.y} 260 ${blockedPos.y} 150 ${blockedPos.y}`}
              />
            )}
          </svg>

          <span className="roof" aria-hidden="true">
            <Icon name="home" size={20} />
          </span>

          {probePill}

          <div className="globe" style={{ left: GLOBE.x - 46, top: GLOBE.y - 46 }}>
            <Icon name="globe" size={34} />
            <small>Internet</small>
          </div>

          <button
            type="button"
            className="router hover"
            style={{ left: ROUTER.x - 50, top: ROUTER.y - 50 }}
            onClick={() => routerNode && openHost(routerNode)}
          >
            <Icon name="router" size={30} />
            <small>{routerNode ? nodeDisplayName(routerNode) : 'gateway'}</small>
          </button>

          {/* Port forward doors */}
          {network.forwards.map((f, idx) => {
            const y = layout.doorYs[idx] ?? 0;
            const tone = statusToTone(f.risk);
            const isSel = selectedForwardId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                className={`doorb t-${tone} hover${isSel ? ' sel' : ''}`}
                style={{ left: 300, top: y - 24 }}
                onClick={() => onSelectForward(f)}
                title={f.service ?? `${f.externalPort}/${f.protocol}`}
              >
                <span className="dg">
                  <Icon name={doorGlyph(f)} size={15} />
                </span>
                <b>{f.externalPort}</b>
                {f.source === 'upnp' && <em>UPnP</em>}
                <i className="sweep" />
              </button>
            );
          })}

          {/* Host tiles inside the house */}
          {layout.hosts.map(({ node, x, y, w, ports }) => {
            const down = node.status === 'down';
            const tone = down ? 'down' : statusToTone(node.status);
            return (
              <button
                key={node.id}
                type="button"
                className={`nhost t-${tone} hover`}
                style={{ left: x, top: y - 32, width: w }}
                onClick={() => openHost(node)}
              >
                <span className="hg">
                  <Icon name={nodeGlyph(node)} size={17} />
                  {down && (
                    <i className="hx">
                      <Icon name="x" size={10} />
                    </i>
                  )}
                </span>
                <span className="hn">
                  <b>{nodeDisplayName(node)}</b>
                  <span className="ports">
                    {ports.map((p) => (
                      <code key={p}>{p}</code>
                    ))}
                  </span>
                </span>
              </button>
            );
          })}

          {blockedPos && (
            <span className="blkx" style={{ left: 196 - 13, top: blockedPos.y - 13 }} aria-hidden="true">
              <Icon name="x" size={12} />
            </span>
          )}

          <div className="legend">
            {legendRisks.map((r) => {
              const meta = VERDICT_META[r];
              return (
                <span key={r} className={`t-${statusToTone(r)}`}>
                  <Icon name={meta.icon} size={13} />
                  {meta.label}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Right sidebar: Doors list + walled-off device */}
      <section className="col side">
        <h3 className="sec">
          <Icon name="door" size={15} />
          Doors
        </h3>
        {network.forwards.map((f) => {
          const tone = statusToTone(f.risk);
          const targetNode = f.targetHostId ? nodeMap.get(f.targetHostId) : undefined;
          const isSel = selectedForwardId === f.id;
          return (
            <button
              key={f.id}
              type="button"
              className={`tile dtile t-${tone} hover${isSel ? ' sel' : ''}`}
              onClick={() => onSelectForward(f)}
            >
              <span className="dg">
                <Icon name={doorGlyph(f)} size={16} />
              </span>
              <b>{f.externalPort}</b>
              <span className="to">
                <Icon name="arrRight" size={13} />
                <Icon name={targetNode ? nodeGlyph(targetNode) : 'server'} size={15} />
              </span>
            </button>
          );
        })}

        {blockedTile}
      </section>
    </div>
  );
}

interface ForwardDetailSheetProps {
  forward: PortForward | null;
  network: NetworkView;
  onClose: () => void;
  onTraceVhost: (vhost: VirtualHost) => void;
  onRunProbe: () => void;
  scanning: boolean;
}

export function ForwardDetailSheet({
  forward,
  network,
  onClose,
  onTraceVhost,
  onRunProbe,
  scanning,
}: ForwardDetailSheetProps) {
  if (!forward) {
    return (
      <Sheet open={false} onClose={onClose} ariaLabel="Port forward details">
        <div />
      </Sheet>
    );
  }

  const tone = statusToTone(forward.risk);
  const targetNode = forward.targetHostId ? network.nodes.find((n) => n.id === forward.targetHostId) : undefined;
  const targetLabel = targetNode ? nodeDisplayName(targetNode) : (forward.targetHostId ?? forward.targetIp ?? 'host');
  const probeOk = forward.probe?.state === 'open';
  const probeAt = forward.probe?.at ?? network.probe?.lastRunAt ?? '—';
  const sites = forward.vhosts;
  const firstRiskyVhost = sites?.find((v) => !v.login && !v.publicOk);
  const serviceShort = forward.service?.split(' ')[0] ?? forward.protocol;

  const authLabel =
    forward.auth === 'login'
      ? 'Login required'
      : forward.auth === 'whitelist'
        ? 'Whitelist on'
        : forward.auth === 'public'
          ? 'Public'
          : 'Mixed auth';

  const proofStep = (
    glyph: 'router' | 'radar' | ReturnType<typeof nodeGlyph>,
    label: string,
    val: string,
    st: 'ok' | 'warn' | 'crit',
  ) => (
    <div className={`pstep t-${st}`}>
      <span>
        <Icon name={glyph} size={18} />
        <i>
          <Icon name={st === 'ok' ? 'check' : st === 'crit' ? 'x' : 'alert'} size={10} />
        </i>
      </span>
      <b>{label}</b>
      <small>{val}</small>
    </div>
  );

  return (
    <Sheet open={Boolean(forward)} onClose={onClose} ariaLabel={`Port ${forward.externalPort} exposure`}>
      <header className="shead">
        <span className={`sg t-${tone}`}>
          <Icon name="door" size={22} />
        </span>
        <div>
          <h2 className="num">{forward.externalPort}</h2>
          <small>
            → {targetLabel} · {serviceShort}
          </small>
        </div>
        <button type="button" className="xbtn" onClick={onClose} aria-label="Close">
          <Icon name="x" size={16} />
        </button>
      </header>

      {/* Proof chain */}
      <div className="proof">
        {proofStep(
          'router',
          'Forward',
          forward.source === 'upnp' ? 'UPnP' : forward.source,
          forward.source === 'upnp' ? 'warn' : 'ok',
        )}
        <i className="pj" />
        {proofStep(
          targetNode ? nodeGlyph(targetNode) : 'server',
          'Listener',
          `${targetLabel}:${forward.targetPort}`,
          probeOk ? 'ok' : 'crit',
        )}
        <i className="pj" />
        {proofStep('radar', 'Probe', probeAt, tone === 'ok' ? 'ok' : tone === 'crit' ? 'crit' : 'warn')}
      </div>

      {/* Probe evidence lines */}
      {forward.probe && forward.probe.detail.length > 0 && (
        <div className="evidence">
          {forward.probe.detail.map((line) => (
            <span key={line} className="chip">
              <Icon name="radar" size={12} />
              {line}
            </span>
          ))}
        </div>
      )}

      {/* Virtual hosts behind reverse proxy */}
      {sites && sites.length > 0 ? (
        <div className="sites">
          <span className="sl">
            <Icon name="globe" size={14} />
            {sites.length} sites
            <span className="sum">
              <i className="t-ok">
                <Icon name="lock" size={12} />
                {sites.filter((s) => s.login).length}
              </i>
              <i className="t-warn">
                <Icon name="unlock" size={12} />
                {sites.filter((s) => !s.login && !s.publicOk).length}
              </i>
            </span>
          </span>
          {sites.map((s) => {
            const st = s.login ? 'ok' : s.publicOk ? 'pub' : 'warn';
            if (st === 'warn') {
              return (
                <button
                  key={s.host}
                  type="button"
                  className="site s-warn"
                  title={`${s.host} → ${s.upstream}`}
                  onClick={() => onTraceVhost(s)}
                >
                  <Icon name="globe" size={16} />
                  <b>{shortSiteName(s.host)}</b>
                  <span className="lk">
                    <Icon name="unlock" size={16} />
                  </span>
                </button>
              );
            }
            return (
              <div key={s.host} className={`site s-${st}`} title={`${s.host} → ${s.upstream}`}>
                <Icon name="globe" size={16} />
                <b>{shortSiteName(s.host)}</b>
                <span className="lk">
                  <Icon name={st === 'ok' ? 'lock' : 'eye'} size={16} />
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={`bigstate t-${tone}`}>
          <Icon name={doorGlyph(forward)} size={26} />
          <b>{forward.probe?.state === 'no-answer' ? 'No answer' : authLabel}</b>
          <small>{forward.service ?? `${forward.externalPort}/${forward.protocol}`}</small>
        </div>
      )}

      <div className="sact">
        {firstRiskyVhost ? (
          <button type="button" className="btn primary" onClick={() => onTraceVhost(firstRiskyVhost)}>
            <Icon name="route" size={18} />
            Trace {shortSiteName(firstRiskyVhost.host)}
          </button>
        ) : (
          <button type="button" className="btn soft" style={{ flex: 1 }} onClick={onRunProbe} disabled={scanning}>
            <Icon name="refresh" size={16} />
            {scanning ? 'Probing…' : 'Run probe'}
          </button>
        )}
      </div>
    </Sheet>
  );
}
