import type { LogLevel, LogLine } from '@keepwatch/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { networkApiClient } from '../api/networkClient';
import { useHosts, useLogs } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { LogList } from '../components/logs/LogList';
import { Shell } from '../components/Shell';
import { hostDisplayName, type IconName } from '../lib/format';
import { countLogLevels, filterLogLines, minLevelParam } from '../lib/network';

const LEVELS: Array<{ key: LogLevel; label: string; tone: 'sky' | 'warn' | 'crit'; icon: IconName }> = [
  { key: 'info', label: 'Info', tone: 'sky', icon: 'check' },
  { key: 'warn', label: 'Warn', tone: 'warn', icon: 'alert' },
  { key: 'error', label: 'Error', tone: 'crit', icon: 'x' },
];

export function LogsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [rawQuery, setRawQuery] = useState(() => searchParams.get('q') ?? '');
  const [debouncedQuery, setDebouncedQuery] = useState(rawQuery);
  const [selectedHost, setSelectedHost] = useState(() => searchParams.get('host') ?? '');
  const [levels, setLevels] = useState<Record<LogLevel, boolean>>({
    info: true,
    warn: true,
    error: true,
  });
  const [pagedState, setPagedState] = useState<{
    key: string;
    lines: LogLine[];
    more: boolean | null;
  }>({ key: '', lines: [], more: null });
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(rawQuery), 220);
    return () => window.clearTimeout(t);
  }, [rawQuery]);

  const { data: hosts = [] } = useHosts();

  const serverQuery = useMemo(
    () => ({
      q: debouncedQuery.trim() || undefined,
      host: selectedHost || undefined,
      level: minLevelParam(levels),
      limit: 200,
    }),
    [debouncedQuery, selectedHost, levels],
  );

  const filterKey = JSON.stringify(serverQuery);
  const extraLines = pagedState.key === filterKey ? pagedState.lines : [];
  const hasMoreOverride = pagedState.key === filterKey ? pagedState.more : null;

  // Also fetch unfiltered counts for level badges when a text/host filter isn't hiding them
  const { data: logsRes, isLoading } = useLogs(serverQuery);

  const updateHost = useCallback(
    (nextHost: string) => {
      setSelectedHost(nextHost);
      const nextParams = new URLSearchParams(searchParams);
      if (nextHost) nextParams.set('host', nextHost);
      else nextParams.delete('host');
      setSearchParams(nextParams, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const toggleLevel = (lv: LogLevel) => {
    setLevels((prev) => {
      const next = { ...prev, [lv]: !prev[lv] };
      // Keep at least one level selected so the view never goes blank by accident
      if (!next.info && !next.warn && !next.error) {
        return { info: true, warn: true, error: true };
      }
      return next;
    });
  };

  const logsView = logsRes?.status === 'ready' ? logsRes.data : null;

  const mergedLines = useMemo(() => {
    if (!logsView) return [];
    if (extraLines.length === 0) return logsView.lines;
    const seen = new Set(logsView.lines.map((l) => l.id));
    return [...logsView.lines, ...extraLines.filter((l) => !seen.has(l.id))];
  }, [logsView, extraLines]);

  const counts = useMemo(() => countLogLevels(mergedLines), [mergedLines]);

  const visibleLines = useMemo(
    () =>
      filterLogLines(mergedLines, {
        q: rawQuery,
        levels,
        host: selectedHost || undefined,
      }),
    [mergedLines, rawQuery, levels, selectedHost],
  );

  const hostOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of hosts) {
      const key = h.id === 'router' ? 'gateway' : h.id;
      map.set(key, hostDisplayName(h));
    }
    for (const l of mergedLines) {
      if (!map.has(l.hostId)) map.set(l.hostId, l.hostId);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [hosts, mergedLines]);

  const hasMore = hasMoreOverride ?? Boolean(logsView?.more);

  const handleLoadMore = async () => {
    if (loadingMore || mergedLines.length === 0) return;
    const last = mergedLines[mergedLines.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const nextRes = await networkApiClient.getLogs({
        ...serverQuery,
        before: last.time,
      });
      if (nextRes.status === 'ready') {
        setPagedState((prev) => ({
          key: filterKey,
          lines: [...(prev.key === filterKey ? prev.lines : []), ...nextRes.data.lines],
          more: nextRes.data.more,
        }));
      } else {
        setPagedState((prev) => ({
          key: filterKey,
          lines: prev.key === filterKey ? prev.lines : [],
          more: false,
        }));
      }
    } finally {
      setLoadingMore(false);
    }
  };

  if (isLoading) {
    return (
      <Shell title="Logs">
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading logs…</b>
        </div>
      </Shell>
    );
  }

  if (!logsView) {
    return (
      <Shell title="Logs">
        <div className="soon-wrap">
          <div className="tile soon-card">
            <Hoot mood="sleepy" size={84} tone="light" />
            <h2>Collecting logs</h2>
            <p>Waiting for host log streams.</p>
          </div>
        </div>
      </Shell>
    );
  }

  const buckets = logsView.histogram.buckets;
  const maxBucket = Math.max(1, ...buckets.map((b) => b.info + b.warn + b.error));
  const histW = 1060;
  const histH = 96;
  const bw = buckets.length > 0 ? histW / buckets.length : histW;

  return (
    <Shell title="Logs">
      {/* Toolbar: search pill, level chips, host filter, window */}
      <div className="ltools">
        <label className="search">
          <Icon name="search" size={17} />
          <input
            type="search"
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search logs"
          />
          {rawQuery && (
            <button type="button" className="lclear" onClick={() => setRawQuery('')} aria-label="Clear search">
              <Icon name="x" size={14} />
            </button>
          )}
        </label>

        <div className="lchips">
          {LEVELS.map((lv) => {
            const on = levels[lv.key];
            return (
              <button
                key={lv.key}
                type="button"
                className={`lchip t-${lv.tone}${on ? ' on' : ''}`}
                onClick={() => toggleLevel(lv.key)}
                aria-pressed={on}
              >
                <Icon name={lv.icon} size={13} />
                {lv.label}
                <i>{counts[lv.key]}</i>
              </button>
            );
          })}

          <label className={`lhost-select${selectedHost ? ' on' : ''}`}>
            <Icon name="server" size={13} />
            <select value={selectedHost} onChange={(e) => updateHost(e.target.value)} aria-label="Filter by host">
              <option value="">All hosts</option>
              {hostOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>

          <span className="chip lwin">
            <Icon name="clock" size={13} />
            24 h
          </span>
        </div>
      </div>

      {/* Stacked histogram */}
      {buckets.length > 0 && (
        <div className="tile lhtile">
          <svg
            className="lhist"
            width={histW}
            height={histH}
            viewBox={`0 0 ${histW} ${histH}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="Log volume over 24 hours"
          >
            {buckets.map((b, i) => {
              const x = i * bw + 1.5;
              const w = Math.max(2, bw - 3);
              const sc = (v: number) => (v / maxBucket) * (histH - 4);
              const inf = sc(b.info);
              const wn = sc(b.warn);
              const er = b.error > 0 ? Math.max(sc(b.error), 4) : 0;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: sequential histogram time buckets
                <g key={i}>
                  <title>{`${b.info} info · ${b.warn} warn · ${b.error} error`}</title>
                  <rect className="hi" x={x} y={histH - inf} width={w} height={inf} rx={3} />
                  {b.warn > 0 && <rect className="hw" x={x} y={histH - inf - wn} width={w} height={wn} rx={2} />}
                  {b.error > 0 && (
                    <rect className="he" x={x} y={Math.max(0, histH - inf - wn - er)} width={w} height={er} rx={2} />
                  )}
                </g>
              );
            })}
          </svg>
          <div className="ticks">
            <span>24 h ago</span>
            <span>12:00</span>
            <span>now</span>
          </div>
        </div>
      )}

      {/* Log rows */}
      <LogList
        lines={visibleLines}
        more={hasMore}
        loadingMore={loadingMore}
        onLoadMore={() => void handleLoadMore()}
        onFilterHost={(h) => updateHost(h)}
      />
    </Shell>
  );
}
