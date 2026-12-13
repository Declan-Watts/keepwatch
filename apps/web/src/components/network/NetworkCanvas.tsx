import type { HostDetail } from '@keepwatch/shared';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useBackups } from '../../api/queries';
import { formatUsageParts, hostKindLabel, pct, statusToTone } from '../../lib/format';
import { nodeGlyph } from '../../lib/network';
import { type ConnectionPath, connectionPaths, type MapBounds, mapLanes } from '../../lib/networkGeometry';
import { socketId, type TraceNode, WAN_OUT } from '../../lib/networkTrace';
import { Icon } from '../Icon';
import { StatusIcon } from '../Ring';
import type { TraceControls } from './NetworkMap';

interface Props {
  controls: TraceControls;
  pve?: HostDetail;
  nas?: HostDetail;
  compact: boolean;
  scanning?: boolean;
  summary: ReactNode;
  children: ReactNode;
}

function usageLabel({ used, total }: { used: number; total: number }) {
  const u = formatUsageParts(used, total);
  return `${u.used} / ${u.total} ${u.unit}`;
}

function NodeCard({
  item,
  controls,
  nas,
  cloud,
  scanning,
}: {
  item: TraceNode;
  controls: TraceControls;
  nas?: HostDetail;
  cloud?: string;
  scanning?: boolean;
}) {
  const { id, node, door, host, label } = item;
  const { graph, button, state, visible } = controls;
  const group = graph.forwardGroups.get(id);
  if (group) {
    const rules = group.members.filter((m) => !visible || visible.has(m.id));
    const stopped = rules.filter(
      (m) => graph.outgoing.get(m.id)?.some((l) => l.stop) || graph.incoming.get(m.id)?.some((l) => l.stop),
    ).length;
    return (
      <div className={`nw-node nw-door nw-bundle${state(id)}`} data-node={id} data-trace={id}>
        {button(
          id,
          <>
            <span className={`nw-stamp ${stopped ? 'nw-bad' : 'nw-warn'}`}>
              <Icon name={stopped ? 'alert' : 'door'} size={17} />
            </span>
            <span className="nw-name">
              <b>{label}</b>
              <small>
                {rules.length} forwards{stopped ? ` · ${stopped} stopped` : ''}
              </small>
            </span>
            <Icon name="chev" size={14} />
          </>,
          'nw-node-main',
        )}
      </div>
    );
  }
  const vol = node?.hostId === nas?.id ? nas?.volumes?.[0] : undefined;
  const exits = graph.outgoing.get(id) ?? [];
  const blocked = exits.filter((e) => e.stop === 'Blocked').reduce((sum, e) => sum + (e.source?.attempts24h ?? 0), 0);
  const target = door ? graph.nodes.get(exits[0]?.to ?? '') : undefined;
  const subtitle = door
    ? (target?.label ?? door.targetIp ?? door.targetHostId ?? 'Unknown listener')
    : blocked
      ? `${blocked} blocked`
      : id === WAN_OUT
        ? 'Outbound'
        : node?.kind === 'internet'
          ? 'WAN'
          : (vol?.layout ??
            cloud ??
            (host?.vmid ? `${hostKindLabel(host.kind)} ${host.vmid}` : (host?.ip ?? node?.kind)));
  const ports = item.ports.filter((p) => !visible || visible.has(socketId(id, p)));
  const tone = door && exits.some((l) => l.stop) ? 'crit' : statusToTone(door?.risk ?? node?.status ?? 'unknown');
  const icon = door ? 'door' : node ? nodeGlyph(node) : 'globe';
  const more = ports.length > 3;
  return (
    <div className={`nw-node${door ? ' nw-door' : ''}${state(id)}`} data-node={id} data-trace={id}>
      {button(
        id,
        <>
          <span className={`nw-stamp${door ? ' nw-warn' : !node?.hostId ? ' nw-blue' : ''}`}>
            <Icon name={icon} size={17} />
          </span>
          <span className="nw-name">
            <b>{door ? `${door.externalPort}/${door.protocol}` : label}</b>
            <small title={subtitle}>{subtitle}</small>
          </span>
          {(door || node?.hostId) && <StatusIcon tone={door && scanning ? 'sky' : tone} />}
        </>,
        'nw-node-main',
      )}
      {ports.length > 0 && (
        <div className="nw-ports" data-collapsed={more}>
          {ports.slice(0, more ? 2 : undefined).map((port) => button(socketId(id, port), port, 'nw-port'))}
          {more && (
            <button
              className="nw-port"
              type="button"
              aria-label="Show all ports"
              aria-haspopup="dialog"
              title={`Show all ${ports.length} ports on ${label}`}
              onClick={() => controls.showPorts(id)}
            >
              <span className="nw-wide-count">+{ports.length - 2}</span>
              <span className="nw-narrow-count">+{ports.length - 1}</span>
            </button>
          )}
        </div>
      )}
      {vol && vol.usage.total > 0 && (
        <div className="nw-capacity">
          <span className="nw-meter">
            <i style={{ width: `${pct(vol.usage.used, vol.usage.total)}%` }} />
          </span>
          <small>{usageLabel(vol.usage)}</small>
        </div>
      )}
    </div>
  );
}

function Wires({ paths, controls }: { paths: ConnectionPath[]; controls: TraceControls }) {
  const { graph, state, select, preview } = controls;
  return (
    <svg className="nw-wires" aria-label="Network connections">
      <title>Network connections</title>
      {paths.map(({ id: pathId, link, path, cx, cy }) => {
        const bundle = graph.forwardGroups.get(link.from) ?? graph.forwardGroups.get(link.to);
        const id = bundle?.id ?? pathId;
        const title = [graph.names.get(id), !bundle && link.ports, link.stop].filter(Boolean).join(' · ');
        return (
          <a
            key={pathId}
            href={`/network?focus=${encodeURIComponent(id)}`}
            tabIndex={0}
            aria-label={title}
            data-trace={id}
            className={`nw-wire${link.stop ? ' nw-stopped' : link.door && link.group ? ' nw-forward' : ''}${state(id)}`}
            onFocus={() => preview(id)}
            onBlur={() => preview(undefined)}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              select(id);
            }}
            onKeyDown={(e) => {
              if (e.key === ' ') {
                e.preventDefault();
                select(id);
              }
            }}
          >
            <title>{title}</title>
            <path d={path} className="nw-hit" />
            <path d={path} className="nw-ink" />
            <circle cx={cx} cy={cy} r={3} />
          </a>
        );
      })}
    </svg>
  );
}

export function NetworkCanvas({ controls, pve, nas, compact, scanning, summary, children }: Props) {
  const { graph, visible, button } = controls;
  const { data: backups } = useBackups();
  const lanes = useMemo(() => mapLanes(graph, visible), [graph, visible]);
  const stage = useRef<HTMLDivElement>(null),
    world = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [paths, setPaths] = useState<ConnectionPath[]>([]);
  const [fit, setFit] = useState(1);
  const [zoom, setZoom] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  const ignoreClick = useRef(false);
  const zoomBy = useCallback(
    (value: number) => setZoom((v) => Math.min(2.4, Math.max(Math.min(0.5, fit), (v ?? fit) * value))),
    [fit],
  );
  const { links } = lanes;
  const resetView = useCallback(() => {
    setZoom(undefined);
    stage.current?.scrollTo(0, 0);
  }, []);
  const focusedOn = controls.focus;
  useLayoutEffect(() => {
    // A selection changes the whole diagram. Keep refreshes of the same
    // selection at the user's zoom and pan position.
    if (focusedOn || !compact) resetView();
  }, [focusedOn, compact, resetView]);
  useLayoutEffect(() => {
    const canvas = world.current,
      frame = stage.current;
    if (!canvas || !frame) return;
    const redraw = () => {
      // Scale the finished layout. Changing CSS zoom during measurement
      // can wrap a port chip and make Fit oscillate between two heights.
      const width = frame.offsetWidth,
        height = canvas.offsetHeight;
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      const available = Number.parseFloat(getComputedStyle(frame).maxHeight);
      const factor = Number.isFinite(available) && height ? Math.min(1, (available - 2) / height) : 1;
      setFit(Math.floor(factor * 1000) / 1000);
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = canvas.offsetWidth / rect.width;
      const bounds = new Map<string, MapBounds>();
      for (const el of canvas.querySelectorAll<HTMLElement>('[data-node]')) {
        const box = el.getBoundingClientRect();
        if (el.dataset.node)
          bounds.set(el.dataset.node, {
            x: (box.left - rect.left) * ratio,
            y: (box.top - rect.top) * ratio,
            width: box.width * ratio,
            height: box.height * ratio,
          });
      }
      const vertical = getComputedStyle(canvas).flexDirection === 'column';
      setPaths(connectionPaths(bounds, links, vertical, vertical ? canvas.offsetWidth : canvas.offsetHeight));
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    window.addEventListener('resize', redraw);
    observer.observe(canvas);
    observer.observe(frame);
    for (const el of canvas.querySelectorAll('[data-node]')) observer.observe(el);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', redraw);
    };
  }, [links]);
  useEffect(() => {
    const frame = stage.current;
    if (!frame) return;
    // Trackpads can signal pinch via a modified wheel event. Ordinary scrolling
    // remains native, including on a long phone map.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    let pinch = 0;
    const touch = (e: TouchEvent) => {
      const a = e.touches[0],
        b = e.touches[1];
      if (!a || !b) {
        pinch = 0;
        return;
      }
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch && distance > 0) {
        e.preventDefault();
        zoomBy(distance / pinch);
      }
      pinch = distance;
    };
    frame.addEventListener('wheel', wheel, { passive: false });
    frame.addEventListener('touchstart', touch);
    frame.addEventListener('touchmove', touch, { passive: false });
    frame.addEventListener('touchend', touch);
    return () => {
      frame.removeEventListener('wheel', wheel);
      frame.removeEventListener('touchstart', touch);
      frame.removeEventListener('touchmove', touch);
      frame.removeEventListener('touchend', touch);
    };
  }, [zoomBy]);
  const finish = () => {
    gesture.current = undefined;
    setDragging(false);
    window.setTimeout(() => {
      ignoreClick.current = false;
    }, 0);
  };
  function cards(items: TraceNode[]) {
    if (!items.length) return null;
    return (
      <div className={`nw-lane${items[0]?.door || graph.forwardGroups.has(items[0]?.id ?? '') ? ' nw-doors' : ''}`}>
        {items.map((n) => {
          const usage =
            n.node?.kind === 'cloud'
              ? backups?.destinations.find(
                  (d) => d.kind === 'cloud' && (n.id === `cloud:${d.id}` || n.node?.label === d.name),
                )?.usage
              : undefined;
          return (
            <NodeCard
              key={n.id}
              item={n}
              controls={controls}
              nas={nas}
              scanning={scanning}
              cloud={usage?.total ? usageLabel(usage) : undefined}
            />
          );
        })}
      </div>
    );
  }
  const scale = zoom ?? fit;
  const columns = Math.max(1, ...lanes.clusters.map((c) => c.columns.length));
  return (
    <div className="tile nw-panel nw-map-panel">
      <div className="nw-tools">
        {!compact && (
          <>
            <span className="nw-tag nw-ok">
              <Icon name="route" size={13} />
              Flow
            </span>
            <span className="nw-tag nw-bad">
              <Icon name="ban" size={13} />
              Blocked
            </span>
            <span className="nw-tag nw-warn">
              <Icon name="door" size={13} />
              Forward
            </span>
          </>
        )}
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
          <span className="nw-minus" aria-hidden="true">
            −
          </span>
        </button>
        <button type="button" aria-label="Fit map" onClick={resetView}>
          Fit
        </button>
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      {!compact && summary}
      <div
        ref={stage}
        className={`nw-stage${dragging ? ' nw-dragging' : ''}`}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button === 0) {
            ignoreClick.current = false;
            gesture.current = {
              x: e.clientX,
              y: e.clientY,
              left: e.currentTarget.scrollLeft,
              top: e.currentTarget.scrollTop,
            };
          }
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g || !e.buttons) return;
          const dx = e.clientX - g.x,
            dy = e.clientY - g.y;
          if (Math.hypot(dx, dy) < 5 && !dragging) return;
          if (!dragging) {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            ignoreClick.current = true;
          }
          e.currentTarget.scrollTo(g.left - dx, g.top - dy);
        }}
        onPointerCancel={finish}
        onPointerUp={finish}
        onClickCapture={(e) => {
          if (ignoreClick.current) {
            e.preventDefault();
            e.stopPropagation();
            ignoreClick.current = false;
          }
        }}
      >
        <div
          className="nw-scaled"
          style={{
            width: size.width ? size.width * scale : undefined,
            height: size.height ? size.height * scale : undefined,
          }}
        >
          <div
            ref={world}
            className="nw-world"
            style={{ width: size.width || '100%', transform: `scale(${scale})` }}
            data-busy={lanes.doors.length > 4}
          >
            <Wires paths={paths} controls={controls} />
            {cards(lanes.boundary)}
            {cards(lanes.doors)}
            {lanes.clusters.length > 0 && (
              <div className="nw-clusters" data-columns={columns}>
                {lanes.clusters.map(({ heading, columns }) => {
                  const pool = heading?.node?.hostId === pve?.id ? (pve?.pools?.[1] ?? pve?.pools?.[0]) : undefined;
                  return (
                    <div
                      key={heading?.id ?? columns[0]?.[0]?.id}
                      className={`nw-cluster${heading ? ' nw-group' : ''}${columns.length ? '' : ' nw-standalone'}`}
                    >
                      {heading && (
                        <div data-node={heading.id} className="nw-hypervisor">
                          {button(
                            heading.id,
                            <>
                              <Icon name="server" size={16} />
                              <b>{heading.label}</b>
                              <small>
                                {columns.flat().length} guests
                                {heading.host?.cpuPct != null ? ` · ${Math.round(heading.host.cpuPct)}% CPU` : ''}
                              </small>
                              {pool && (
                                <small>
                                  {pool.name} · {usageLabel(pool.usage)}
                                </small>
                              )}
                            </>,
                            'nw-group-label',
                          )}
                        </div>
                      )}
                      {columns.map((col) => (
                        <div key={col[0]?.id} className="nw-group-col">
                          {cards(col)}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
            {cards(lanes.exits)}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}
