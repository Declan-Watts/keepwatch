import type { HostDetail, HostSummary, NetworkView, PortForward, TopologyNode, VirtualHost } from '@keepwatch/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatBytes, statusToTone } from '../../lib/format';
import { clampView, defaultView, fitView, fitWidthView, type MapView, zoomAt } from '../../lib/mapView';
import {
  buildMapEdges,
  findDefaultTraceTarget,
  layoutTopology,
  layoutTopologyVertical,
  mapDoors,
  mapWorldSize,
  type NodeBox,
  nasCardHeight,
  nodeDisplayName,
  nodeGlyph,
  placeEdgeLabels,
  pointOnBezier,
  type RenderedEdge,
  routerDoorSlot,
  routerDoorY,
  shortSiteName,
  type TracedPath,
  tracePath,
} from '../../lib/network';
import { PHONE_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Icon } from '../Icon';
import { StatusIcon } from '../Ring';

interface NetworkMapProps {
  network: NetworkView;
  hosts?: HostSummary[];
  pveDetail?: HostDetail;
  nasDetail?: HostDetail;
  focusNodeId?: string;
  tracedPath?: TracedPath | null;
  onTrace?: (targetNodeId: string, vhost?: VirtualHost) => void;
  onClearTrace?: () => void;
  onSelectForward?: (forward: PortForward) => void;
  scanning?: boolean;
  compact?: boolean;
}

/** Demo NAS shares; a live NAS shows its own volumes instead (shares are not part of HostDetail yet). */
const DEMO_NAS_SHARES = ['photos', 'archive', 'homes', 'media'];

/** Overlay controls that keep their own pointer handling (never start a pan). */
const OVERLAY = '.mcontrols, .minspector, .pathcard, .mlegend-wrap, .mtrace';

interface Gesture {
  pointers: Map<number, { x: number; y: number }>;
  start: MapView;
  /** Single-pointer drag origin. */
  origin?: { x: number; y: number };
  /** Two-pointer pinch: starting distance and midpoint. */
  pinch?: { dist: number; mid: { x: number; y: number } };
  moved: boolean;
}

export function NetworkMap({
  network: fullNetwork,
  hosts = [],
  pveDetail,
  nasDetail,
  focusNodeId,
  tracedPath = null,
  onTrace,
  onClearTrace,
  onSelectForward,
  scanning = false,
  compact = false,
}: NetworkMapProps) {
  const navigate = useNavigate();
  // Busy routers would draw dozens of doors: the map shows the ones that matter, Exposure lists them all.
  const { doors, hidden: hiddenDoors } = useMemo(() => mapDoors(fullNetwork.forwards), [fullNetwork.forwards]);
  const network = useMemo(() => ({ ...fullNetwork, forwards: doors }), [fullNetwork, doors]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  /** Phones get the same map flowing top to bottom in one column. */
  const vertical = useMediaQuery(PHONE_QUERY);
  const [boxSize, setBoxSize] = useState({ w: compact ? 760 : 1140, h: compact ? 460 : 668 });
  /** null = the default view for the current size (fit on desktop, readable on phone). */
  const [userView, setUserView] = useState<MapView | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [hoverEdgeId, setHoverEdgeId] = useState<string | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
        setUserView(null);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hostById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const primaryPool = pveDetail?.pools?.[1] ?? pveDetail?.pools?.[0];
  const hasPool = Boolean(primaryPool && network.nodes.some((n) => n.kind === 'hypervisor'));

  const boxes = useMemo(() => {
    const demoNas = network.nodes.some((n) => n.id === 'nas');
    const vol = nasDetail?.volumes?.[0];
    // Desktop: the NAS card is as tall as what it shows (phone keeps its fixed column card).
    const nasHeight = vertical
      ? undefined
      : nasCardHeight({
          bays: Boolean(nasDetail?.disks?.length),
          bar: Boolean(vol && vol.usage.total > 0),
          raid: Boolean(vol && !vol.redundancy),
          shares: demoNas ? DEMO_NAS_SHARES.length : (nasDetail?.volumes?.length ?? 0),
        });
    return (vertical ? layoutTopologyVertical : layoutTopology)(network.nodes, network.forwards, {
      hasHypervisorPool: hasPool,
      extraDoors: hiddenDoors ? 1 : 0,
      compactNas: !demoNas && !nasDetail?.disks?.length && !nasDetail?.volumes?.length,
      nasHeight,
    });
  }, [network.nodes, network.forwards, hasPool, nasDetail, hiddenDoors, vertical]);
  const world = useMemo(() => mapWorldSize(boxes, vertical), [boxes, vertical]);

  const traceTargetPort = useMemo(() => {
    if (!tracedPath?.vhost) return undefined;
    const parts = tracedPath.vhost.upstream.split(':');
    return parts[1];
  }, [tracedPath]);

  const edges = useMemo(
    () => buildMapEdges(network, boxes, traceTargetPort, vertical),
    [network, boxes, traceTargetPort, vertical],
  );

  const view = useMemo(
    () => userView ?? (vertical ? fitWidthView(boxSize, world) : defaultView(boxSize, world)),
    [userView, boxSize, world, vertical],
  );

  // Phone: a new trace starts at the top of the column, where its path begins.
  useEffect(() => {
    if (vertical && tracedPath) setUserView(null);
  }, [vertical, tracedPath]);

  const resetView = useCallback(
    () => setUserView(vertical ? fitWidthView(boxSize, world) : fitView(boxSize, world)),
    [boxSize, world, vertical],
  );

  const zoomBy = useCallback(
    (factor: number) => setUserView(zoomAt(view, view.s * factor, boxSize.w / 2, boxSize.h / 2, boxSize, world)),
    [view, boxSize, world],
  );

  const localPoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const startPinch = (g: Gesture) => {
    const [a, b] = [...g.pointers.values()];
    if (!a || !b) return;
    g.start = view;
    g.origin = undefined;
    g.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest(OVERLAY)) return;
    const p = localPoint(e);
    const g: Gesture = gestureRef.current ?? { pointers: new Map(), start: view, moved: false };
    g.pointers.set(e.pointerId, p);
    gestureRef.current = g;
    if (g.pointers.size === 2) {
      // Second finger: switch to pinch and own both pointers so node taps don't fire.
      e.currentTarget.setPointerCapture(e.pointerId);
      g.moved = true;
      startPinch(g);
    } else if (g.pointers.size === 1) {
      g.start = view;
      g.origin = p;
      g.moved = false;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g?.pointers.has(e.pointerId)) return;
    const p = localPoint(e);
    g.pointers.set(e.pointerId, p);
    if (g.pinch && g.pointers.size >= 2) {
      const [a, b] = [...g.pointers.values()];
      if (!a || !b) return;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(g.start, g.start.s * (dist / g.pinch.dist), g.pinch.mid.x, g.pinch.mid.y, boxSize, world);
      setUserView(
        clampView(
          { ...zoomed, x: zoomed.x + mid.x - g.pinch.mid.x, y: zoomed.y + mid.y - g.pinch.mid.y },
          boxSize,
          world,
        ),
      );
      return;
    }
    if (!g.origin) return;
    const dx = p.x - g.origin.x;
    const dy = p.y - g.origin.y;
    if (!g.moved && Math.hypot(dx, dy) > 4) {
      // A real drag (not a tap): capture so it continues outside nodes, and swallow the click that follows.
      g.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    }
    if (g.moved) setUserView(clampView({ s: g.start.s, x: g.start.x + dx, y: g.start.y + dy }, boxSize, world));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g?.pointers.has(e.pointerId)) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    g.pointers.delete(e.pointerId);
    if (g.pointers.size > 0) {
      // Pinch → one finger left: continue as a drag from here.
      const [rest] = [...g.pointers.values()];
      g.pinch = undefined;
      g.origin = rest;
      g.start = view;
      return;
    }
    if (g.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    } else if (!(e.target as HTMLElement | null)?.closest('button')) {
      setSelectedNodeId(null);
    }
    gestureRef.current = null;
    setDragging(false);
  };

  const onClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    setUserView(
      zoomAt(
        view,
        view.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15),
        e.clientX - rect.left,
        e.clientY - rect.top,
        boxSize,
        world,
      ),
    );
  };

  const tracedEdgeSet = useMemo(() => (tracedPath ? new Set(tracedPath.edgeIds) : null), [tracedPath]);
  const tracedNodeSet = useMemo(() => (tracedPath ? new Set(tracedPath.nodeIds) : null), [tracedPath]);

  const focusedSets = useMemo(() => {
    const activeFocus = focusNodeId ?? selectedNodeId;
    if (!activeFocus || tracedPath) return null;
    const litEdges = new Set(edges.filter((e) => e.ends.includes(activeFocus)).map((e) => e.id));
    const nearNodes = new Set<string>([activeFocus]);
    for (const e of edges) {
      if (e.ends.includes(activeFocus)) {
        for (const end of e.ends) nearNodes.add(end);
      }
    }
    return { focus: activeFocus, litEdges, nearNodes };
  }, [focusNodeId, selectedNodeId, tracedPath, edges]);

  // Port pills only for traced or focused edges (and hovered ones on desktop), never piled up. Phones have no hover,
  // so a tap on a node or Trace shows them.
  const labelSpots = useMemo(() => {
    const lit = tracedEdgeSet ?? focusedSets?.litEdges;
    const ids = new Set<string>();
    for (const e of edges) {
      if (lit?.has(e.id) || (!vertical && e.id === hoverEdgeId)) ids.add(e.id);
    }
    return placeEdgeLabels(edges, ids);
  }, [edges, vertical, tracedEdgeSet, focusedSets, hoverEdgeId]);

  const defaultTrace = useMemo(() => findDefaultTraceTarget(network), [network]);

  const selectedNode: TopologyNode | undefined = useMemo(
    () => (selectedNodeId ? network.nodes.find((n) => n.id === selectedNodeId) : undefined),
    [selectedNodeId, network.nodes],
  );

  const selectedNodeSummary = useMemo(() => {
    if (!selectedNode) return null;
    const connected = network.edges.filter((e) => e.from === selectedNode.id || e.to === selectedNode.id);
    const blocked = connected.filter((e) => !e.allowed);
    const totalBytes = connected.reduce((acc, e) => acc + (e.bytes24h ?? 0), 0);
    const canTrace =
      selectedNode.id !== 'internet' &&
      selectedNode.kind !== 'hypervisor' &&
      tracePath(network, selectedNode.id) !== null;
    return { count: connected.length, blockedCount: blocked.length, totalBytes, canTrace };
  }, [selectedNode, network]);

  // Combined SVG path for <animateMotion> travelling amber dot
  const traceMotionPath = useMemo(() => {
    if (!tracedPath) return null;
    const segments = tracedPath.edgeIds
      .map((id) => edges.find((e) => e.id === id)?.d)
      .filter((d): d is string => Boolean(d));
    if (segments.length === 0) return null;
    return segments.join(' ').replace(/ M/g, ' L');
  }, [tracedPath, edges]);

  const camsBlockedAttempts = useMemo(() => {
    const blk = network.edges.find((e) => e.from === 'cams' && !e.allowed);
    return blk?.attempts24h ?? 0;
  }, [network.edges]);

  const nodeDimClass = (id: string): string => {
    if (tracedNodeSet) {
      return tracedNodeSet.has(id) ? '' : ' off';
    }
    if (focusedSets) {
      if (focusedSets.focus === id) return ' focus';
      if (id === 'pve') return '';
      return focusedSets.nearNodes.has(id) ? '' : ' off';
    }
    return '';
  };

  const handleNodeClick = (node: TopologyNode) => {
    if (compact) {
      if (node.hostId) navigate(`/hosts/${node.hostId}`);
      return;
    }
    setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
  };

  const renderEdge = (edge: RenderedEdge) => {
    const isLit = tracedEdgeSet ? tracedEdgeSet.has(edge.id) : focusedSets ? focusedSets.litEdges.has(edge.id) : false;
    const isOff = tracedEdgeSet
      ? !tracedEdgeSet.has(edge.id)
      : focusedSets
        ? !focusedSets.litEdges.has(edge.id)
        : false;

    const cls = [
      'me',
      edge.kind,
      edge.tone ? `t-${edge.tone}` : '',
      edge.cut ? 'cut' : '',
      isLit ? 'lit' : '',
      isOff ? 'off' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const spot = labelSpots.get(edge.id);
    const xMark =
      !isOff && (edge.mark ?? (edge.cut && edge.pts ? pointOnBezier(edge.pts, edge.label ? 0.25 : 0.5) : null));

    return (
      <g key={edge.id} className={cls}>
        <path
          className="mh"
          d={edge.d}
          strokeWidth={edge.width + 10}
          onPointerEnter={edge.label ? () => setHoverEdgeId(edge.id) : undefined}
          onPointerLeave={edge.label ? () => setHoverEdgeId((id) => (id === edge.id ? null : id)) : undefined}
        />
        <path className="ml" d={edge.d} strokeWidth={edge.width} />
        {spot && (
          <g className="mlbl" transform={`translate(${spot.x} ${spot.y})`}>
            <rect x={-spot.w / 2} y={-10.5} width={spot.w} height={21} rx={10.5} />
            <text textAnchor="middle" y={4.2}>
              {spot.text}
            </text>
          </g>
        )}
        {xMark && (
          <g className="mx" transform={`translate(${xMark[0]} ${xMark[1]})`}>
            <circle r={10} />
            <path d="M-3.6 -3.6 3.6 3.6M3.6 -3.6 -3.6 3.6" />
          </g>
        )}
      </g>
    );
  };

  /** Desktop: a door per row down the router. Phone: wrapping chips, 3 per row. */
  const doorStyle = (box: NodeBox, idx: number): React.CSSProperties => {
    if (!vertical) return { top: routerDoorY(box, idx) - box.y - 15 };
    const slot = routerDoorSlot(box, idx, true);
    return { left: slot.x - box.x, top: slot.y - box.y, width: slot.w, height: slot.h, right: 'auto' };
  };

  const renderNode = (node: TopologyNode) => {
    const box: NodeBox | undefined = boxes[node.id];
    if (!box) return null;
    const dim = nodeDimClass(node.id);
    const st = node.status === 'down' ? 'down' : statusToTone(node.status);
    const label = nodeDisplayName(node);
    const glyph = nodeGlyph(node);
    const hostInfo = node.hostId ? hostById.get(node.hostId) : undefined;

    if (box.shape === 'group') {
      const cpu = hostInfo?.cpuPct;
      return (
        <div key={node.id} className={`mgrp${dim}`} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
          <button type="button" className="mgh" onClick={() => handleNodeClick(node)}>
            <Icon name={glyph} size={16} />
            <b>{label}</b>
            <StatusIcon tone={st === 'down' ? 'crit' : st} size={10} />
            {cpu != null && <small>{Math.round(cpu)}%</small>}
          </button>
          {primaryPool && (!pveDetail || !node.hostId || node.hostId === pveDetail.id) && (
            <button
              type="button"
              className="mn pool"
              style={{
                left: 22,
                top: box.h - 92,
                width: box.w - 44,
                height: 70,
              }}
              onClick={() => navigate(`/hosts/${node.hostId ?? node.id}`)}
            >
              <span className="mg">
                <Icon name="db" size={17} />
              </span>
              <b>{primaryPool.name}</b>
              <span className="mbar">
                <i style={{ width: `${Math.round((primaryPool.usage.used / primaryPool.usage.total) * 100)}%` }} />
              </span>
              <small>
                {(primaryPool.usage.used / 1024 ** 4).toFixed(1)}/{(primaryPool.usage.total / 1024 ** 4).toFixed(1)} TB
              </small>
            </button>
          )}
        </div>
      );
    }

    if (box.shape === 'pill') {
      return (
        <div
          key={node.id}
          className={`mn netpill${dim}`}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
        >
          <Icon name={glyph} size={20} />
          <span className="netpill-label">{label}</span>
        </div>
      );
    }

    if (box.shape === 'circle') {
      const cls = node.kind === 'internet' ? 'net' : 'drive';
      return (
        <div
          key={node.id}
          className={`mn ${cls}${dim}`}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
        >
          <Icon name={glyph} size={node.kind === 'internet' ? 38 : 34} />
          <b className="cap">{label}</b>
        </div>
      );
    }

    if (box.shape === 'router') {
      return (
        <div
          key={node.id}
          className={`mn router${dim}`}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
        >
          <button type="button" className="mhd" onClick={() => handleNodeClick(node)}>
            <span className={`mg t-${st === 'down' ? 'crit' : st}`}>
              <Icon name="router" size={17} />
            </span>
            <b>{label}</b>
          </button>
          {network.forwards.map((f, idx) => {
            const ft = scanning
              ? 'scan'
              : f.risk === 'ok'
                ? 'ok'
                : f.risk === 'crit' || f.risk === 'down'
                  ? 'crit'
                  : 'warn';
            const doorIcon = f.risk === 'ok' ? 'lock' : f.risk === 'crit' ? 'x' : 'unlock';
            return (
              <button
                key={f.id}
                type="button"
                className={`mdoor t-${ft}`}
                style={doorStyle(box, idx)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectForward?.(f);
                }}
                title={`${f.externalPort}/${f.protocol} → ${f.targetHostId ?? f.targetIp ?? ''}`}
              >
                <i>
                  <Icon name={doorIcon} size={12} />
                </i>
                <b>{f.externalPort}</b>
              </button>
            );
          })}
          {hiddenDoors > 0 && (
            <button
              type="button"
              className="mdoor more"
              style={doorStyle(box, network.forwards.length)}
              onClick={(ev) => {
                ev.stopPropagation();
                navigate('/network?tab=exposure');
              }}
              title={`${hiddenDoors} more open ports`}
            >
              <b>+{hiddenDoors}</b>
            </button>
          )}
        </div>
      );
    }

    if (box.shape === 'nas') {
      const disks = nasDetail?.disks;
      const vol = nasDetail?.volumes?.[0];
      const volPct = vol && vol.usage.total > 0 ? Math.round((vol.usage.used / vol.usage.total) * 100) : null;
      const shares = node.id === 'nas' ? DEMO_NAS_SHARES : (nasDetail?.volumes ?? []).map((v) => v.name);
      const raidTone = node.status === 'crit' ? 'crit' : 'warn';
      return (
        <button
          key={node.id}
          type="button"
          className={`mn nasn t-${st}${dim}`}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          onClick={() => handleNodeClick(node)}
        >
          <span className="mhd">
            <span className={`mg t-${st}`}>
              <Icon name={glyph} size={17} />
            </span>
            <b>{label}</b>
            <StatusIcon tone={st === 'down' ? 'crit' : st} size={10} />
          </span>
          {disks && disks.length > 0 && (
            <span className="mbays">
              {disks.map((d) => (
                <i key={d.id} className={d.empty ? 'e' : `t-${statusToTone(d.status)}`} />
              ))}
            </span>
          )}
          {volPct !== null && (
            <span className="mbar">
              <i style={{ width: `${volPct}%` }} />
            </span>
          )}
          {vol && !vol.redundancy && (
            <span className={`mraid t-${raidTone}`}>
              <Icon name="alert" size={13} />
              {vol.layout || 'RAID 0'}
            </span>
          )}
          {shares.length > 0 && (
            <span className="mshares">
              {shares.slice(0, 4).map((sh) => (
                <span key={sh}>
                  <Icon name="folder" size={13} />
                  {sh}
                </span>
              ))}
            </span>
          )}
        </button>
      );
    }

    if (box.shape === 'cams') {
      return (
        <button
          key={node.id}
          type="button"
          className={`mn cams${dim}`}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          onClick={() => handleNodeClick(node)}
        >
          <span className="mhd">
            <span className={`mg t-${st}`}>
              <Icon name={glyph} size={17} />
            </span>
            <b>{label}</b>
            {camsBlockedAttempts > 0 && (
              <span className="mblk">
                <Icon name="ban" size={13} />
                {camsBlockedAttempts}
              </span>
            )}
          </span>
        </button>
      );
    }

    // Standard VM / LXC card
    const ports = node.ports ?? [];
    const shown = vertical ? 1 : 2;
    return (
      <button
        key={node.id}
        type="button"
        className={`mn vm t-${st}${dim}`}
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
        onClick={() => handleNodeClick(node)}
      >
        <span className="mhd">
          <span className={`mg t-${st}`}>
            <Icon name={glyph} size={17} />
          </span>
          <b>{label}</b>
          <StatusIcon tone={st === 'down' ? 'crit' : st} size={10} />
        </span>
        <span className="mports">
          {ports.slice(0, shown).map((p) => (
            <code key={p}>{p}</code>
          ))}
          {ports.length > shown && <code className="more">+{ports.length - shown}</code>}
          {ports.length === 0 && <code className="more">out only</code>}
        </span>
      </button>
    );
  };

  // Render groups first so children sit cleanly on top of the pve container
  const orderedNodes = useMemo(() => {
    const groups: TopologyNode[] = [];
    const rest: TopologyNode[] = [];
    for (const n of network.nodes) {
      if (boxes[n.id]?.shape === 'group') groups.push(n);
      else rest.push(n);
    }
    return [...groups, ...rest];
  }, [network.nodes, boxes]);

  const probeAt = network.probe?.lastRunAt;

  return (
    <div
      ref={containerRef}
      className={`tile maptile${compact ? ' compact' : ''}${dragging ? ' dragging' : ''}${tracedPath ? ' is-tracing' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={onClickCapture}
      onWheel={onWheel}
    >
      <div
        className={`mapc${vertical ? ' vert' : ''}${tracedPath ? ' tracing' : ''}${focusedSets ? ' focused' : ''}${scanning ? ' scanning' : ''}`}
        style={{
          width: '100%',
          height: '100%',
        }}
      >
        <div
          className="mworld"
          style={{
            width: world.w,
            height: world.h,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
          }}
        >
          <svg
            className="medges"
            width={world.w}
            height={world.h}
            viewBox={`0 0 ${world.w} ${world.h}`}
            aria-hidden="true"
          >
            {edges.map(renderEdge)}
            {traceMotionPath && (
              <circle className="mtrav" r={6}>
                <animateMotion dur="2.6s" repeatCount="indefinite" path={traceMotionPath} />
              </circle>
            )}
          </svg>
          {orderedNodes.map(renderNode)}
        </div>
      </div>

      {/* Pan / Zoom / Fit controls */}
      <div className="mcontrols" role="toolbar" aria-label="Map zoom controls">
        <button type="button" onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out" title="Zoom out">
          −
        </button>
        <button type="button" onClick={resetView} aria-label="Fit map" title="Fit to view">
          Fit
        </button>
        <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in">
          +
        </button>
      </div>

      {/* Node inspector (hover/tap a node) */}
      {!compact && selectedNode && selectedNodeSummary && !tracedPath && (
        <section className="minspector" aria-label={`${nodeDisplayName(selectedNode)} inspector`}>
          <div className="minsp-head">
            <span className={`mg t-${selectedNode.status === 'down' ? 'crit' : statusToTone(selectedNode.status)}`}>
              <Icon name={nodeGlyph(selectedNode)} size={16} />
            </span>
            <div>
              <b>{nodeDisplayName(selectedNode)}</b>
              <small>
                {selectedNodeSummary.count} links
                {selectedNodeSummary.totalBytes > 0 ? ` · ${formatBytes(selectedNodeSummary.totalBytes)}` : ''}
                {selectedNodeSummary.blockedCount > 0 ? ` · ${selectedNodeSummary.blockedCount} blocked` : ''}
              </small>
            </div>
            <button
              type="button"
              className="xbtn sm"
              onClick={() => setSelectedNodeId(null)}
              aria-label="Close inspector"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          {selectedNode.ports && selectedNode.ports.length > 0 && (
            <div className="mports">
              {selectedNode.ports.map((p) => (
                <code key={p}>{p}</code>
              ))}
            </div>
          )}
          <div className="minsp-acts">
            {selectedNodeSummary.canTrace && onTrace && (
              <button
                type="button"
                className="btn primary sm"
                onClick={() => {
                  setSelectedNodeId(null);
                  onTrace(selectedNode.id);
                }}
              >
                <Icon name="route" size={14} />
                Trace
              </button>
            )}
            {selectedNode.hostId && (
              <button type="button" className="btn soft sm" onClick={() => navigate(`/hosts/${selectedNode.hostId}`)}>
                <Icon name="ext" size={14} />
                Host
              </button>
            )}
          </div>
        </section>
      )}

      {/* Legend (collapses to pill on phone) */}
      {!compact && !tracedPath && !selectedNode && (
        <div className={`mlegend-wrap${legendOpen ? ' open' : ''}`}>
          <button
            type="button"
            className="mlegend-toggle"
            onClick={() => setLegendOpen((o) => !o)}
            aria-expanded={legendOpen}
          >
            <Icon name="route" size={14} />
            Legend
          </button>
          <div className="mlegend">
            <span>
              <i className="lg flow" />
              Flow
            </span>
            <span>
              <i className="lg blk" />
              Blocked
            </span>
            <span>
              <i className="lg door" />
              Open door
            </span>
            <span>
              <i className="lg trace" />
              Traced
            </span>
          </div>
        </div>
      )}

      {/* Trace CTA button */}
      {!compact && !tracedPath && defaultTrace && onTrace && (
        <button
          type="button"
          className="mtrace"
          onClick={() => {
            setSelectedNodeId(null);
            onTrace(defaultTrace.targetNodeId, defaultTrace.vhost);
          }}
        >
          <Icon name="route" size={16} />
          Trace{' '}
          {defaultTrace.vhost
            ? shortSiteName(defaultTrace.vhost.host)
            : nodeDisplayName(
                network.nodes.find((n) => n.id === defaultTrace.targetNodeId) ?? {
                  id: defaultTrace.targetNodeId,
                  label: defaultTrace.targetNodeId,
                },
              )}
        </button>
      )}

      {/* Floating Path Card when tracing */}
      {!compact && tracedPath && (
        <aside className="pathcard" aria-label="Traced path">
          <button type="button" className="xbtn" onClick={() => onClearTrace?.()} aria-label="Close trace">
            <Icon name="x" size={16} />
          </button>
          <div className="hops">
            {tracedPath.hops.map((hop, idx) => {
              const isEnd = idx === tracedPath.hops.length - 1;
              return (
                <div key={hop.nodeId} className="hop-group">
                  <div className={`hop${isEnd ? ' end' : ''}`}>
                    <span>
                      <Icon name={nodeGlyph({ id: hop.nodeId, kind: hop.kind })} size={24} />
                    </span>
                    <b>{hop.label}</b>
                  </div>
                  {hop.portToNext && (
                    <div className="hlink">
                      <i />
                      <code>{hop.portToNext}</code>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="pend">
            {tracedPath.vhost && (
              <span className="chip">
                <Icon name="globe" size={13} />
                {shortSiteName(tracedPath.vhost.host)}
              </span>
            )}
            {tracedPath.vhost && !tracedPath.vhost.login && !tracedPath.vhost.publicOk && (
              <span className="chip t-warn">
                <Icon name="unlock" size={13} />
                No login
              </span>
            )}
            {probeAt && (
              <span className="chip">
                <Icon name="radar" size={13} />
                Probe {probeAt}
              </span>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
