import type { HostDetail, HostSummary, NetworkView, PortForward, TopologyNode, VirtualHost } from '@keepwatch/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatBytes, statusToTone } from '../../lib/format';
import {
  buildMapEdges,
  findDefaultTraceTarget,
  layoutTopology,
  MAP_HEIGHT,
  MAP_WIDTH,
  type NodeBox,
  nodeDisplayName,
  nodeGlyph,
  pointOnBezier,
  type RenderedEdge,
  routerDoorY,
  shortSiteName,
  type TracedPath,
  tracePath,
} from '../../lib/network';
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

const NAS_SHARES = ['photos', 'archive', 'homes', 'media'];

export function NetworkMap({
  network,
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState({ w: compact ? 760 : 1140, h: compact ? 460 : 668 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hostById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const primaryPool = pveDetail?.pools?.[1] ?? pveDetail?.pools?.[0];
  const hasPool = Boolean(primaryPool && network.nodes.some((n) => n.kind === 'hypervisor'));

  const boxes = useMemo(
    () => layoutTopology(network.nodes, network.forwards, { hasHypervisorPool: hasPool }),
    [network.nodes, network.forwards, hasPool],
  );

  const traceTargetPort = useMemo(() => {
    if (!tracedPath?.vhost) return undefined;
    const parts = tracedPath.vhost.upstream.split(':');
    return parts[1];
  }, [tracedPath]);

  const edges = useMemo(() => buildMapEdges(network, boxes, traceTargetPort), [network, boxes, traceTargetPort]);

  const fitScale = useMemo(() => {
    const padX = compact ? 12 : 24;
    const padY = compact ? 12 : 20;
    const sx = (boxSize.w - padX) / MAP_WIDTH;
    const sy = (boxSize.h - padY) / MAP_HEIGHT;
    return Math.max(0.26, Math.min(1.05, Math.min(sx, sy)));
  }, [boxSize.w, boxSize.h, compact]);

  const effectiveScale = fitScale * zoom;
  const baseLeft = (boxSize.w - MAP_WIDTH * effectiveScale) / 2;
  const baseTop = (boxSize.h - MAP_HEIGHT * effectiveScale) / 2;

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const zoomBy = useCallback((delta: number) => {
    setZoom((z) => Math.max(0.65, Math.min(2.4, Number((z + delta).toFixed(2)))));
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [role="button"], .mcontrols, .minspector, .pathcard, .mlegend-wrap')) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      d.moved = true;
    }
    setPan({ x: d.origX + dx, y: d.origY + dy });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!d.moved) {
      setSelectedNodeId(null);
    }
    dragRef.current = null;
    setDragging(false);
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 0.15 : -0.15);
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

    const labelPt = edge.label && edge.pts && !isOff ? pointOnBezier(edge.pts, edge.labelT ?? 0.5) : null;
    const labelW = edge.label ? edge.label.length * 7 + 16 : 0;
    const xMark =
      !isOff && (edge.mark ?? (edge.cut && edge.pts ? pointOnBezier(edge.pts, edge.label ? 0.25 : 0.5) : null));

    return (
      <g key={edge.id} className={cls}>
        <path className="mh" d={edge.d} strokeWidth={edge.width + 10} />
        <path className="ml" d={edge.d} strokeWidth={edge.width} />
        {labelPt && edge.label && (
          <g className="mlbl" transform={`translate(${labelPt[0]} ${labelPt[1]})`}>
            <rect x={-labelW / 2} y={-10.5} width={labelW} height={21} rx={10.5} />
            <text textAnchor="middle" y={4.2}>
              {edge.label}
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
          {primaryPool && (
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
            const top = routerDoorY(box, idx) - box.y - 15;
            return (
              <button
                key={f.id}
                type="button"
                className={`mdoor t-${ft}`}
                style={{ top }}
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
        </div>
      );
    }

    if (box.shape === 'nas') {
      const disks = nasDetail?.disks;
      const vol = nasDetail?.volumes?.[0];
      const volPct = vol ? Math.round((vol.usage.used / vol.usage.total) * 100) : 62;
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
          <span className="mbar">
            <i style={{ width: `${volPct}%` }} />
          </span>
          {vol && !vol.redundancy && (
            <span className={`mraid t-${raidTone}`}>
              <Icon name="alert" size={13} />
              {vol.layout || 'RAID 0'}
            </span>
          )}
          <span className="mshares">
            {NAS_SHARES.map((sh) => (
              <span key={sh}>
                <Icon name="folder" size={13} />
                {sh}
              </span>
            ))}
          </span>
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
          {ports.slice(0, 2).map((p) => (
            <code key={p}>{p}</code>
          ))}
          {ports.length > 2 && <code className="more">+{ports.length - 2}</code>}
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
      onWheel={onWheel}
    >
      <div
        className={`mapc${tracedPath ? ' tracing' : ''}${focusedSets ? ' focused' : ''}${scanning ? ' scanning' : ''}`}
        style={{
          width: '100%',
          height: '100%',
        }}
      >
        <div
          className="mworld"
          style={{
            transform: `translate(${baseLeft + pan.x}px, ${baseTop + pan.y}px) scale(${effectiveScale})`,
          }}
        >
          <svg
            className="medges"
            width={MAP_WIDTH}
            height={MAP_HEIGHT}
            viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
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
        <button type="button" onClick={() => zoomBy(-0.2)} aria-label="Zoom out" title="Zoom out">
          −
        </button>
        <button type="button" onClick={resetView} aria-label="Fit map" title="Fit to view">
          Fit
        </button>
        <button type="button" onClick={() => zoomBy(0.2)} aria-label="Zoom in" title="Zoom in">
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
          Trace {defaultTrace.vhost ? shortSiteName(defaultTrace.vhost.host) : defaultTrace.targetNodeId}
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
