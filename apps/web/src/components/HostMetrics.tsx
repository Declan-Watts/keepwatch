import type { HostDetail, Series } from '@keepwatch/shared';
import { useMonitors } from '../api/queries';
import { historyWindow } from '../lib/historyWindow';
import { metrics, reading, usageLabel } from '../lib/hostComparison';
import type { RingTone } from './Ring';
import { Trend } from './Trend';

function HistoryChart({ series, unit, tone }: { series?: Series; unit: string; tone: RingTone }) {
  const chart = historyWindow(series);
  const values = chart?.values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!chart || !values?.length) return <div className="kw-empty-slot">No history reported.</div>;
  const percent = unit === '%';
  const max = percent ? Math.max(100, Math.ceil(Math.max(...values))) : Math.max(...values);
  const min = percent ? Math.min(0, Math.floor(Math.min(...values))) : Math.min(...values);
  const ticks = max === min ? [max] : [max, min];
  return (
    <div className="kw-history">
      <div>
        {ticks.map((tick) => (
          <small key={tick}>
            {Number(tick.toFixed(2))}
            {unit}
          </small>
        ))}
      </div>
      <Trend values={chart.values} min={min} max={max} width={360} height={180} tone={tone} dot={false} />
      <div className="kw-meta">
        <small>{chart.axisStart}</small>
        <small>Now</small>
      </div>
    </div>
  );
}
export function HostMetrics({ host: h }: { host: HostDetail }) {
  const { data } = useMonitors();
  const drifts = data?.drifts.filter((d) => d.hostId === h.id) ?? [];
  const charts = { CPU: h.history?.cpu ?? h.cpu24h, RAM: h.history?.memoryPct, Disk: h.history?.diskPct };
  return (
    <div className="kw-stack">
      <div className="kw-metric-row">
        {metrics.map((key) => {
          const value = reading(h, key);
          return (
            <section className="kw-panel kw-host-metric" key={key}>
              <h2>{key}</h2>
              <strong>{value == null ? '—' : `${Math.round(value)}%`}</strong>
              <small>{key === 'CPU' ? 'Current load' : usageLabel(key === 'RAM' ? h.memory : h.disk)}</small>
              <HistoryChart
                series={charts[key]}
                unit="%"
                tone={key === 'CPU' ? 'ok' : key === 'RAM' ? 'sky' : 'warn'}
              />
            </section>
          );
        })}
      </div>
      {!!drifts.length && (
        <div className="kw-drift-history">
          {drifts.map((d) => (
            <section className="kw-panel" key={d.id}>
              <div className="kw-heading">
                <h2>{d.metric}</h2>
                <span className={`kw-note t-${d.direction === 'better' ? 'ok' : 'warn'}`}>{d.label}</span>
              </div>
              <HistoryChart series={d.series} unit={d.unit} tone={d.direction === 'better' ? 'ok' : 'warn'} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
