import type { AgentRun } from '@keepwatch/shared';

/** Bound the chart to recent sessions while keeping every running session. Older runs stay in the list. */
export function runTimeline(runs: AgentRun[], now?: number) {
  const sessions = runs
    .flatMap((run) => {
      const start = Date.parse(run.startedAt);
      if (!Number.isFinite(start)) return [];
      const duration = run.durationSeconds;
      const end =
        run.status === 'running' && now != null
          ? Math.max(now, start)
          : duration != null && Number.isFinite(duration)
            ? start + Math.max(0, duration) * 1000
            : undefined;
      return [{ run, start, end }];
    })
    .sort((a, b) => b.start - a.start);
  const running = sessions.filter((s) => s.run.status === 'running');
  const finished = sessions.filter((s) => s.run.status !== 'running').slice(0, Math.max(0, 5 - running.length));
  const items = [...running, ...finished];
  if (!items.length) return null;
  const start = Math.min(...items.map((s) => s.start));
  const end = Math.max(start + 1000, ...items.map((s) => s.end ?? s.start));
  const span = end - start;
  return {
    start,
    end,
    span,
    rows: items.map((s) => ({
      ...s,
      left: ((s.start - start) / span) * 100,
      width: s.end == null ? undefined : ((s.end - s.start) / span) * 100,
    })),
  };
}
