import type { Drift } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { Trend } from './Trend';

export function Drifts({ items, hostName }: { items: Drift[]; hostName: (id: string) => string }) {
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string | null>(null);
  const d = items.find((i) => i.id === selected);
  const close = () => setSelected(null);
  return (
    <>
      <div className="kw-drifts">
        {items.map((d) => (
          <button className="kw-drift" key={d.id} type="button" onClick={() => setSelected(d.id)}>
            <small>
              {hostName(d.hostId)} · {d.metric}
            </small>
            <span>
              <strong>
                {Number(d.now.toFixed(2))}
                <small>{d.unit}</small>
              </strong>
              <Icon name={d.direction === 'better' ? 'arrDown' : 'arrUp'} size={17} />
            </span>
            <Trend values={d.series.values} tone={d.direction === 'better' ? 'ok' : 'warn'} dot={false} />
          </button>
        ))}
      </div>
      <Sheet open={!!d} className="fit" onClose={close} ariaLabel="Slow drift">
        {d && (
          <>
            <header className="shead">
              <h2>{d.metric}</h2>
              <button type="button" className="xbtn" aria-label="Close" onClick={close}>
                <Icon name="x" />
              </button>
            </header>
            <p>
              {hostName(d.hostId)} · {d.label}
            </p>
            <strong className="kw-reading">
              {Number(d.now.toFixed(2))}
              {d.unit}
            </strong>
            <Trend width={440} height={156} values={d.series.values} tone={d.direction === 'better' ? 'ok' : 'warn'} />
            <div className="kw-meta">
              <span>{d.series.values.filter((v) => v != null).length} samples</span>
              <span>{d.direction === 'better' ? 'Improving' : 'Worsening'}</span>
            </div>
            {d.etaDays != null && (
              <p>
                Projected to reach {d.threshold != null ? d.threshold + d.unit : 'the threshold'} in{' '}
                {Math.ceil(d.etaDays)} {Math.ceil(d.etaDays) === 1 ? 'day' : 'days'}.
              </p>
            )}
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate(`/hosts/${encodeURIComponent(d.hostId)}?tab=metrics`)}
            >
              Host metrics
              <Icon name="arrRight" />
            </button>
          </>
        )}
      </Sheet>
    </>
  );
}
