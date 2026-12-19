import type { LogLevel, LogsQuery, LogsView } from '@keepwatch/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { networkApiClient } from '../api/networkClient';
import { useHosts, useLogs } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { LogList } from '../components/logs/LogList';
import { allLevels, logTimeline, mergeLogPages, toggleLevel } from '../components/logs/timeline';
import { Shell } from '../components/Shell';
import { useAppContext } from '../context/AppContext';
import { formatDuration, formatInterval, hostDisplayName } from '../lib/format';
import { countLogLevels, filterLogLines, minLevelParam } from '../lib/network';

const levelLabels = { info: 'Info', warn: 'Warn', error: 'Error' } as const;
const keys = Object.keys(levelLabels) as LogLevel[];

function Histogram({
  timeline,
  interval,
  onSelect,
}: {
  timeline: ReturnType<typeof logTimeline>;
  interval: number | null;
  onSelect: (interval: number | null) => void;
}) {
  const { bars, peak } = timeline;
  const ticks = [...new Set([0, 0.25, 0.5, 0.75].map((n) => Math.floor(bars.length * n)))];
  const [index, setIndex] = useState(0);
  return (
    <>
      <div className="olog-bars">
        {bars.map((bar, i) => {
          const label = `${bar.label} – ${bar.until} · ${bar.info} info, ${bar.warn} warn, ${bar.error} error`;
          return (
            <button
              key={bar.time}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={interval === i}
              tabIndex={i === Math.min(index, bars.length - 1) ? 0 : -1}
              onClick={() => onSelect(i === interval ? null : i)}
              onFocus={() => setIndex(i)}
              onKeyDown={(e) => {
                const target =
                  e.key === 'ArrowLeft'
                    ? i - 1
                    : e.key === 'ArrowRight'
                      ? i + 1
                      : e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? bars.length - 1
                          : null;
                if (e.key === 'Escape') onSelect(null);
                if (target == null) return;
                e.preventDefault();
                e.currentTarget.parentElement?.querySelectorAll('button').item(target)?.focus();
              }}
            >
              {keys.map(
                (key) =>
                  bar[key] > 0 && <i key={key} data-level={key} style={{ height: `${(bar[key] * 85) / peak}%` }} />,
              )}
            </button>
          );
        })}
      </div>
      <div className="olog-ticks">
        {ticks.map((i) => (
          <small key={bars[i]?.time}>{bars[i]?.label}</small>
        ))}
        <small>Now</small>
      </div>
    </>
  );
}

export function LogsPage() {
  const { mode, demoSet } = useAppContext();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const selectedHost = params.get('host') ?? '';
  const [debounced, setDebounced] = useState(query);
  const [levels, setLevels] = useState(allLevels);
  const [selection, setSelection] = useState<{ index: number; histogram: LogsView['histogram'] } | null>(null);
  const interval = selection?.index ?? null;
  const { data: hosts = [] } = useHosts();
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  function update(key: 'q' | 'host', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setSelection(null);
  }
  function clear() {
    setParams({}, { replace: true });
    setDebounced('');
    setLevels(allLevels);
    setSelection(null);
  }
  const alias = (host: string) => (mode === 'demo' && host === 'router' ? 'gateway' : host);
  const host = alias(selectedHost);
  const base: LogsQuery = { q: debounced.trim() || undefined, host: host || undefined, limit: 200 };
  const minimum = minLevelParam(levels);
  // Keep the exact server window while drilling down, even if the clock advances or a page refetches.
  const frozen = selection && logTimeline(selection.histogram, levels);
  const selected = frozen?.bars[selection?.index ?? 0];
  const request = { ...base, level: minimum, ...selected?.bounds };
  // Narrow high-severity queries on the server so they also find older events.
  // The API supports a minimum severity. The client handles exact combinations.
  const broad = useLogs(base, { enabled: !!minimum });
  const logs = useInfiniteQuery({
    queryKey: ['logs', 'pages', mode, demoSet, request],
    initialPageParam: {} as Pick<LogsQuery, 'before' | 'beforeId'>,
    queryFn: ({ pageParam }) => networkApiClient.getLogs({ ...request, ...pageParam }),
    getNextPageParam: (page, _pages, previous) => {
      if (page.status !== 'ready' || !page.data.more) return;
      const last = page.data.lines.at(-1);
      if (last && last.id !== previous.beforeId) return { before: last.time, beforeId: last.id };
    },
    staleTime: 10000,
  });
  const head = logs.data?.pages[0];
  const view = head?.status === 'ready' ? head.data : null;
  const merged = useMemo(
    () => mergeLogPages(logs.data?.pages.map((p) => (p.status === 'ready' ? p.data.lines : [])) ?? []),
    [logs.data],
  );
  const sample = Boolean(query.trim() || host);
  const matches = filterLogLines(merged, { q: query, host, levels });
  const overview = minimum && broad.data?.status === 'ready' ? mergeLogPages([broad.data.data.lines, merged]) : merged;
  const counts = countLogLevels(overview);
  const timeline = frozen ?? (view && logTimeline(view.histogram, levels));
  const options = new Map<string, string>();
  for (const h of hosts) options.set(alias(h.id), hostDisplayName(h));
  for (const l of overview) if (!options.has(l.hostId)) options.set(l.hostId, l.hostId);
  if (host && !options.has(host)) options.set(host, host);
  const all = levels.info && levels.warn && levels.error;
  const seconds = (view?.histogram.stepSeconds ?? 0) * (timeline?.bars.length ?? 0);
  return (
    <Shell title="Logs">
      <div className="orch-log">
        <div className="log-tools">
          <div className="kw-input">
            <Icon name="search" size={17} />
            <input
              placeholder="Search logs or source"
              type="search"
              aria-label="Search logs"
              value={query}
              onChange={(e) => update('q', e.target.value)}
            />
          </div>
          <select
            className="kw-utility"
            aria-label="Filter by host"
            value={host}
            onChange={(e) => update('host', e.target.value)}
          >
            <option value="">All hosts</option>
            {[...options]
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
          </select>
          <button className="kw-utility" type="button" onClick={clear}>
            <Icon name="x" size={14} />
            Clear
          </button>
        </div>
        {!view || !timeline ? (
          <div className="tile empty">
            <Hoot mood={logs.isLoading ? 'thinking' : 'sleepy'} size={56} />
            <b>{logs.isLoading ? 'Loading logs…' : 'Collecting logs'}</b>
            {!logs.isLoading && <small>Waiting for host log streams.</small>}
          </div>
        ) : (
          <>
            <section className="kw-panel">
              <div className="kw-heading">
                <h3>{seconds === 86400 ? '24 hours' : seconds ? formatDuration(seconds) : 'Events'}</h3>
                <small>
                  {selected
                    ? `${selected.label} – ${selected.until}`
                    : `${sample ? 'Filtered events' : 'All events'} · ${formatInterval(view.histogram.stepSeconds)}`}
                </small>
              </div>
              <div className="olog-levels">
                <button
                  type="button"
                  className={all ? 'btn primary' : 'btn soft'}
                  aria-pressed={all}
                  onClick={() => setLevels(allLevels)}
                >
                  All {overview.length}
                </button>
                {keys.map((key) => {
                  const active = !all && levels[key];
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={active}
                      className={active ? 'btn primary' : 'btn soft'}
                      onClick={() => setLevels((prev) => toggleLevel(prev, key))}
                    >
                      {levelLabels[key]} {counts[key]}
                    </button>
                  );
                })}
                {selected && (
                  <button className="btn soft" type="button" onClick={() => setSelection(null)}>
                    <Icon name="x" size={14} />
                    All hours
                  </button>
                )}
              </div>
              {timeline.bars.length > 0 && (
                <Histogram
                  timeline={timeline}
                  interval={interval}
                  onSelect={(index) =>
                    setSelection(index === null ? null : { index, histogram: selection?.histogram ?? view.histogram })
                  }
                />
              )}
            </section>
            <LogList
              lines={matches}
              nearby={overview}
              title={sample || selected || !all ? 'Matching events' : 'Sampled events'}
              query={query}
              onFilterHost={(id) => update('host', id)}
              more={logs.hasNextPage}
              loadingMore={logs.isFetchingNextPage}
              onLoadMore={() => void logs.fetchNextPage()}
              onReset={clear}
            />
          </>
        )}
      </div>
    </Shell>
  );
}
