import type { HostDetail, HostSummary, NetworkView, PortForward } from '@keepwatch/shared';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppContext } from '../../context/AppContext';
import { formatBytes, formatTimeAgo } from '../../lib/format';
import { nodeGlyph, shortSiteName } from '../../lib/network';
import {
  doorId,
  includesPort,
  networkGraph,
  socketId,
  type TraceGraph,
  type TraceLink,
  traceConnections,
  WAN_OUT,
} from '../../lib/networkTrace';
import { Icon } from '../Icon';
import { PagedList } from '../PagedList';
import { NetworkCanvas } from './NetworkCanvas';
import { NetworkSheet } from './NetworkSheet';

interface NetworkMapProps {
  network: NetworkView;
  graph?: TraceGraph;
  hosts?: HostSummary[];
  pveDetail?: HostDetail;
  nasDetail?: HostDetail;
  focusNodeId?: string;
  onTrace?: (key: string | null) => void;
  onSelectForward?: (forward: PortForward) => void;
  scanning?: boolean;
  compact?: boolean;
  routes?: boolean;
  forwardOpen?: boolean;
}

export interface TraceControls {
  graph: TraceGraph;
  focus?: string;
  visible?: Set<string>;
  state: (key: string) => string;
  button: (key: string, content: ReactNode, className: string) => ReactNode;
  select: (key: string) => void;
  preview: (id: string | undefined) => void;
  showPorts: (id: string) => void;
}

function TraceSummary({
  graph,
  active,
  origin,
  probe,
}: {
  graph: TraceGraph;
  active?: Set<string>;
  origin?: string;
  probe?: string;
}) {
  const links = graph.links.filter((l) => l.group && (!active || active.has(l.id)));
  const stopped = links.filter((l) => l.stop).length;
  const count = links.length - stopped;
  const labels = origin
    ? [...graph.nodes.values()].filter((n) => active?.has(n.id) && !n.door && n.id !== origin)
    : [...new Set(links.map((l) => l.group))]
        .filter((g) => g !== 'Blocked')
        .map((g) => ({ id: g, label: `${g} · ${links.filter((l) => l.group === g).length}` }));
  return (
    <div className="nw-summary" role="status">
      <span className="nw-stamp">
        <Icon name={origin ? 'route' : 'globe'} size={18} />
      </span>
      <div className="nw-name">
        <b>{origin ? graph.names.get(origin) : 'All connections'}</b>
        <small>{origin ? 'Connected paths' : probe ? `Outside probe · ${formatTimeAgo(probe)}` : 'No probe yet'}</small>
      </div>
      <div className={`nw-summary-list${origin ? ' nw-traced' : ''}`} title={labels.map((n) => n.label).join(', ')}>
        {labels.map(({ label, id }) => (
          <span key={id}>{label}</span>
        ))}
      </div>
      <span className="nw-tag nw-ok">
        {count} {count === 1 ? 'link' : 'links'}
      </span>
      {stopped > 0 && <span className="nw-tag nw-bad">{stopped} stopped</span>}
    </div>
  );
}

function RouteRow({ link, controls }: { link: TraceLink; controls: TraceControls }) {
  const { graph, visible, state, button } = controls;
  const first = link.door && graph.gateway ? graph.gateway : link.from;
  const unmatched = link.door && doorId(link.door) === link.to;
  const endpoint = (id: string) => button(id, graph.names.get(id), 'nw-endpoint');
  const sockets =
    graph.nodes
      .get(link.to)
      ?.ports.filter((p) => includesPort(link.ports, p) && (!visible || visible.has(socketId(link.to, p)))) ?? [];
  const info =
    link.source?.attempts24h != null
      ? `${link.source.attempts24h} blocked`
      : (link.stop ?? (link.source?.bytes24h != null ? formatBytes(link.source.bytes24h) : link.via));
  return (
    <div className={`nw-route${state(link.id)}`} data-trace={link.id}>
      {button(
        link.id,
        <span className={`nw-stamp${link.stop ? ' nw-bad' : ''}`}>
          <Icon name={link.stop ? 'ban' : 'arrRight'} size={17} />
        </span>,
        'nw-direction',
      )}
      <div className="nw-route-copy">
        <div>
          {endpoint(first)}
          <Icon name="arrRight" size={14} />
          {unmatched ? <b>{link.door?.targetIp ?? link.door?.targetHostId ?? 'Unmapped'}</b> : endpoint(link.to)}
        </div>
        <div>
          {link.door
            ? button(
                doorId(link.door),
                <>
                  <Icon name="door" size={13} />
                  {link.door.externalPort}/{link.door.protocol}
                </>,
                'nw-port',
              )
            : sockets.length
              ? sockets.map((p) => button(socketId(link.to, p), p, 'nw-port'))
              : button(link.id, link.ports, 'nw-port')}
          {link.via && link.via !== info && <small>{link.via}</small>}
        </div>
      </div>
      {info && <span className={`nw-tag${link.stop ? ' nw-bad' : ''}`}>{info}</span>}
    </div>
  );
}

function RouteList({ controls }: { controls: TraceControls }) {
  const { graph, visible } = controls;
  const links = graph.links.filter((l) => l.group && (!visible || visible.has(l.id)));
  const groups = [...new Set(links.map((l) => l.group))];
  const left = groups.filter((g) => g === 'Inbound' || g.startsWith('Behind '));
  const right = groups
    .filter((g) => !left.includes(g))
    .sort((a, b) => Number(a === 'Blocked') - Number(b === 'Blocked'));
  const group = (g: string) => (
    <section className="tile nw-panel" key={g}>
      <h3>{g}</h3>
      <PagedList
        key={controls.focus}
        items={links.filter((l) => l.group === g)}
        label={`${g} routes`}
        size={10}
        search={{
          placeholder: 'Endpoint, service or port',
          text: (l) =>
            [
              graph.names.get(l.from),
              graph.names.get(l.to),
              l.ports,
              l.via,
              l.door?.targetIp,
              l.door?.service,
              l.door && `${l.door.externalPort}/${l.door.protocol}`,
            ].join(' '),
        }}
      >
        {(page) => page.map((l) => <RouteRow key={l.id} link={l} controls={controls} />)}
      </PagedList>
    </section>
  );
  if (!links.length)
    return (
      <div className="tile nw-panel">
        <h3>No reported connections</h3>
        <small>Switch to Map to see endpoints and listeners.</small>
      </div>
    );
  return (
    <div className={`nw-route-grid${!left.length || !right.length ? ' nw-one' : ''}`}>
      {left.length > 0 && <div className="nw-stack">{left.map(group)}</div>}
      {right.length > 0 && <div className="nw-stack">{right.map(group)}</div>}
    </div>
  );
}

function TraceInspector({
  graph,
  origin,
  network,
  onClose,
  onSelect,
}: {
  graph: TraceGraph;
  origin: string;
  network: NetworkView;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const nav = useNavigate();
  const link = graph.byLink.get(origin);
  const socket = graph.sockets.get(origin);
  const node = socket?.node ?? graph.nodes.get(origin);
  const host = node?.host;
  const routes = node
    ? [...(graph.incoming.get(node.id) ?? []), ...(graph.outgoing.get(node.id) ?? [])].filter(
        (l) => l.group && (!socket || l.from === node.id || includesPort(l.ports, socket.port)),
      )
    : [];
  const wan = network.traffic.wan;
  const title = graph.names.get(origin) ?? 'Connection';
  const group = graph.forwardGroups.get(origin);
  if (group)
    return (
      <NetworkSheet title={title} icon="door" onClose={onClose} fields={[]}>
        <h3>Choose a rule to trace</h3>
        {group.members.map(
          ({ door, id }) =>
            door && (
              <button type="button" className="nw-row" key={id} onClick={() => onSelect(id)}>
                <span className="nw-stamp nw-warn">
                  <Icon name="door" size={16} />
                </span>
                <span className="nw-name">
                  <b>
                    {door.externalPort}/{door.protocol}
                  </b>
                  <small>
                    {door.targetIp ?? group.label}:{door.targetPort} · {door.service ?? door.source}
                  </small>
                </span>
                <Icon name="chev" size={16} />
              </button>
            ),
        )}
      </NetworkSheet>
    );
  const hostId = node?.node?.hostId;
  const fields: [string, string | undefined][] = [];
  if (link) {
    fields.push(
      ['From', graph.names.get(link.from)],
      ['To', graph.names.get(link.to)],
      ['Ports', link.ports],
      [link.stop === 'Blocked' ? 'Stopped by' : 'Via', link.via],
      ['Traffic · 24 h', link.source?.bytes24h != null ? formatBytes(link.source.bytes24h) : undefined],
      ['Attempts · 24 h', link.source?.attempts24h?.toLocaleString()],
    );
  } else if (node?.node?.kind === 'internet' || node?.id === WAN_OUT) {
    fields.push(
      ['WAN address', wan.ip],
      ['Inbound · 24 h', formatBytes(wan.inBytes24h)],
      ['Outbound · 24 h', formatBytes(wan.outBytes24h)],
    );
  } else if (node) {
    fields.push(
      ['Address', host?.ip],
      ['Type', node.node?.kind.toUpperCase()],
      ['Status', node.node?.status],
      ['Listening ports', node.ports.join(', ') || undefined],
    );
    for (const [site, key] of graph.sites)
      if (key === origin) fields.push([site.host, site.login ? 'Login' : site.publicOk ? 'Public' : 'No login']);
  }
  const action = hostId
    ? { label: 'Open host', path: `/hosts/${encodeURIComponent(hostId)}?tab=connections` }
    : node?.node?.kind === 'cloud'
      ? { label: 'Destinations', path: '/backups?tab=destinations' }
      : { label: 'Traffic', path: '/network?tab=traffic' };
  return (
    <NetworkSheet
      title={title}
      icon={node?.node ? nodeGlyph(node.node) : 'route'}
      onClose={onClose}
      fields={fields}
      summary={
        link && (
          <span className={`nw-tag ${link.stop ? 'nw-bad' : 'nw-ok'}`}>
            {link.stop ?? (link.source?.allowed ? 'Allowed' : 'Configured')}
          </span>
        )
      }
      actions={
        <button className="btn primary" type="button" onClick={() => nav(action.path)}>
          {action.label}
        </button>
      }
    >
      {routes.length > 0 && <h3>Direct connections</h3>}
      {routes.map((l) => (
        <button key={l.id} type="button" className="nw-row" onClick={() => onSelect(l.id)}>
          <span className={`nw-stamp${l.stop ? ' nw-bad' : ''}`}>
            <Icon name={l.stop ? 'ban' : 'route'} size={17} />
          </span>
          <span className="nw-name">
            <b>{graph.names.get(l.id)}</b>
            <small>
              {l.ports} · {l.stop ?? l.via ?? l.group}
            </small>
          </span>
          <Icon name="chev" size={16} />
        </button>
      ))}
    </NetworkSheet>
  );
}

export function NetworkMap({
  network,
  graph: provided,
  hosts,
  pveDetail,
  nasDetail,
  compact = false,
  focusNodeId,
  onTrace,
  onSelectForward,
  scanning,
  routes,
  forwardOpen,
}: NetworkMapProps) {
  const { mode } = useAppContext();
  const navigate = useNavigate();
  const graph = useMemo(
    () => provided ?? networkGraph(network, hosts, mode === 'demo'),
    [provided, network, hosts, mode],
  );
  const focus = focusNodeId && graph.names.has(focusNodeId) ? focusNodeId : undefined;
  const [preview, setPreview] = useState<string>();
  const [inspecting, setInspecting] = useState(false);
  const [portOwner, setPortOwner] = useState<string>();
  const portNode = portOwner ? graph.nodes.get(portOwner) : undefined;
  const focusBar = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => (focus ? traceConnections(graph, focus) : undefined), [graph, focus]);
  const origin = preview && graph.names.has(preview) ? preview : focus;
  const active = useMemo(
    () => (origin === focus ? selected : origin ? traceConnections(graph, origin) : undefined),
    [graph, origin, focus, selected],
  );
  const select = useCallback(
    (key: string) => {
      if (compact) {
        const host = graph.nodes.get(key)?.node?.hostId;
        navigate(host ? `/hosts/${encodeURIComponent(host)}` : `/network?focus=${encodeURIComponent(key)}`);
        return;
      }
      setInspecting(false);
      setPreview(undefined);
      onTrace?.(key);
    },
    [onTrace, compact, navigate, graph],
  );
  const clear = useCallback(() => {
    setPreview(undefined);
    setInspecting(false);
    onTrace?.(null);
  }, [onTrace]);
  useEffect(() => {
    if (!focus || compact || forwardOpen || inspecting) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="dialog"]')) clear();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [clear, focus, compact, forwardOpen, inspecting]);
  useEffect(() => {
    if (!focus || compact) return;
    const bar = focusBar.current;
    if (bar && bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start' });
  }, [focus, compact]);
  const state = (id: string) => {
    if (id === origin) return ' nw-origin';
    if (!active) return '';
    return active.has(id) ? ' nw-lit' : ' nw-dim';
  };
  const controls: TraceControls = {
    graph,
    focus,
    select,
    state,
    visible: selected,
    preview: setPreview,
    showPorts: (id) => {
      setPreview(undefined);
      setPortOwner(id);
    },
    button: (key, content, className) => (
      <button
        key={key}
        type="button"
        data-trace={key}
        className={className + state(key)}
        aria-pressed={key === focus}
        aria-label={graph.names.get(key)}
        title={graph.names.get(key)}
        onFocus={() => setPreview(key)}
        onBlur={() => setPreview(undefined)}
        onClick={() => select(key)}
      >
        {content}
      </button>
    ),
  };
  const group = focus ? graph.forwardGroups.get(focus) : undefined;
  const quick = [...graph.sites].find(([site]) => !site.login && !site.publicOk);
  const quickDoor = network.forwards[0];
  const openDetails = () => {
    if (!focus) return;
    const door = graph.nodes.get(focus)?.door ?? graph.byLink.get(focus)?.door;
    if (door && onSelectForward) onSelectForward(door);
    else setInspecting(true);
  };
  const summary = <TraceSummary graph={graph} active={active} origin={origin} probe={network.probe?.lastRunAt} />;
  // Pointer movement, not layout-generated pointerover, owns transient traces.
  const hover = (target: EventTarget | null) =>
    setPreview(
      target instanceof Element ? (target.closest('[data-trace]')?.getAttribute('data-trace') ?? undefined) : undefined,
    );
  return (
    <>
      <div
        className={`nw-map nw-stack${compact ? ' nw-compact' : ''}${focus ? ' nw-focused' : ''}`}
        onPointerMove={(e) => {
          if (e.pointerType !== 'touch' && !e.buttons) hover(e.target);
        }}
        onPointerLeave={() => setPreview(undefined)}
      >
        {focus && !compact && (
          <div className="nw-focus" ref={focusBar}>
            <button type="button" onClick={clear} aria-label="Clear focus">
              <span>
                Focused <b>{graph.names.get(focus)}</b>
              </span>
              <Icon name="x" size={17} />
            </button>
            <button type="button" className="btn primary" onClick={openDetails}>
              <Icon name="chev" size={16} />
              {group ? 'All rules' : 'Details'}
            </button>
          </div>
        )}
        {group && !routes && (
          <div className="nw-choices">
            {group.members.map(
              ({ id, door }) =>
                door &&
                controls.button(
                  id,
                  <>
                    {door.externalPort}/{door.protocol}
                  </>,
                  'nw-port',
                ),
            )}
          </div>
        )}
        {routes ? (
          <>
            {summary}
            <RouteList controls={controls} />
          </>
        ) : (
          <NetworkCanvas
            controls={controls}
            compact={compact}
            pve={pveDetail}
            nas={nasDetail}
            scanning={scanning}
            summary={summary}
          >
            {!compact && !focus && (
              <div className="nw-map-foot">
                <small>
                  {network.forwards.length
                    ? `${network.forwards.length} forwarded ${network.forwards.length === 1 ? 'rule' : 'rules'} · `
                    : ''}
                  Select to trace
                </small>
                {quick ? (
                  <button type="button" className="btn primary" onClick={() => select(quick[1])}>
                    <Icon name="route" size={16} />
                    Trace {shortSiteName(quick[0].host)}
                  </button>
                ) : quickDoor ? (
                  <button type="button" className="btn primary" onClick={() => select(doorId(quickDoor))}>
                    <Icon name="route" size={16} />
                    Trace port {quickDoor.externalPort}
                  </button>
                ) : null}
              </div>
            )}
          </NetworkCanvas>
        )}
      </div>
      {portNode && (
        <NetworkSheet
          title={`${portNode.label} · Ports`}
          icon="plug"
          fields={[]}
          onClose={() => setPortOwner(undefined)}
        >
          <h3>Choose a port to trace</h3>
          <div className="nw-port-picker">
            {portNode.ports
              .filter((port) => !selected || selected.has(socketId(portNode.id, port)))
              .map((port) => (
                <button
                  type="button"
                  key={port}
                  className="nw-port"
                  onClick={() => {
                    setPortOwner(undefined);
                    select(socketId(portNode.id, port));
                  }}
                >
                  {port}
                </button>
              ))}
          </div>
        </NetworkSheet>
      )}
      {inspecting && focus && (
        <TraceInspector
          graph={graph}
          origin={focus}
          network={network}
          onClose={() => setInspecting(false)}
          onSelect={select}
        />
      )}
    </>
  );
}
