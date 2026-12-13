import type { LogLine } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppContext } from '../../context/AppContext';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { eventTime } from './timeline';

interface LogListProps {
  lines: LogLine[];
  nearby?: LogLine[];
  title?: string;
  query?: string;
  more?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onFilterHost?: (hostId: string) => void;
  onReset?: () => void;
  hideHostChip?: boolean;
  emptyLabel?: string;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const term = query.trim().toLowerCase();
  const i = text.toLowerCase().indexOf(term);
  if (!term || i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + term.length)}</mark>
      {text.slice(i + term.length)}
    </>
  );
}

function LogRecord({
  line,
  nearby,
  onChoose,
  onFilterHost,
  onClose,
}: {
  line: LogLine;
  nearby: LogLine[];
  onChoose: (line: LogLine) => void;
  onFilterHost?: LogListProps['onFilterHost'];
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { mode } = useAppContext();
  const host = mode === 'demo' && line.hostId === 'gateway' ? 'router' : line.hostId;
  const i = nearby.findIndex((l) => l.id === line.id);
  const start = Math.max(0, Math.min(i - 2, nearby.length - 5));
  const context = nearby.slice(start, start + 5);
  return (
    <Sheet open className="log-record" onClose={onClose} ariaLabel="Log record">
      <div className="kw-heading">
        <h2>Log record</h2>
        <button type="button" className="xbtn" onClick={onClose} aria-label="Close">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="kw-inline">
        <span className="log-chip" data-level={line.level}>
          {line.level}
        </span>
        <span className="svc-name">
          <b>
            {line.hostId} · {line.source}
          </b>
          <small>{line.time}</small>
        </span>
      </div>
      <code>{line.message}</code>
      {onFilterHost && (
        <button
          className="kw-text"
          type="button"
          onClick={() => {
            onClose();
            onFilterHost(line.hostId);
          }}
        >
          <Icon name="search" size={15} />
          Only {line.hostId}
        </button>
      )}
      {context.length > 1 && (
        <section>
          <h3>Nearby events</h3>
          {context.map((other) => (
            <button
              className="svc-row"
              type="button"
              key={other.id}
              onClick={() => onChoose(other)}
              aria-current={other.id === line.id ? 'true' : undefined}
            >
              <span className="svc-icon">
                <Icon name="logs" size={17} />
              </span>
              <span className="svc-name">
                <b>
                  {eventTime(other.time)} · {other.hostId}
                </b>
                <small>{other.message}</small>
              </span>
            </button>
          ))}
        </section>
      )}
      <div className="sact">
        <button className="btn soft" type="button" onClick={() => navigate(`/hosts/${encodeURIComponent(host)}`)}>
          Host
        </button>
        <button className="btn primary" type="button" onClick={() => navigate('/network?tab=traffic')}>
          <Icon name="arrRight" size={15} />
          Traffic
        </button>
      </div>
    </Sheet>
  );
}

export function LogList({
  lines,
  nearby = lines,
  title = 'Host logs',
  query = '',
  more = false,
  loadingMore = false,
  onLoadMore,
  onFilterHost,
  onReset,
  hideHostChip = false,
  emptyLabel = 'No matching lines',
}: LogListProps) {
  const [line, setLine] = useState<LogLine>();
  return (
    <section className="kw-panel log-events">
      <div className="kw-heading">
        <h3>{title}</h3>
        <span className="log-chip">{lines.length.toLocaleString()}</span>
      </div>
      {!lines.length && (
        <div className="olog-empty">
          <Icon name="search" size={16} />
          <b>{emptyLabel}</b>
          {onReset && (
            <button className="btn soft" type="button" onClick={onReset}>
              Reset filters
            </button>
          )}
        </div>
      )}
      {lines.map((l) => (
        <button type="button" key={l.id} className="olog-event" onClick={() => setLine(l)}>
          <small title={l.time}>{eventTime(l.time)}</small>
          <span className="log-chip" data-level={l.level}>
            {l.level}
          </span>
          <span className="svc-name">
            {!hideHostChip && (
              <b>
                <Highlight query={query} text={l.hostId} />
              </b>
            )}
            <small>
              <Highlight query={query} text={l.source} />
            </small>
          </span>
          <code>
            <Highlight query={query} text={l.message} />
          </code>
        </button>
      ))}
      {more && onLoadMore && (
        <div className="olog-more">
          <button type="button" className="btn soft" onClick={onLoadMore} disabled={loadingMore}>
            <Icon name="refresh" size={15} />
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
      {line && (
        <LogRecord
          line={line}
          nearby={nearby}
          onChoose={setLine}
          onClose={() => setLine(undefined)}
          onFilterHost={!hideHostChip ? onFilterHost : undefined}
        />
      )}
    </section>
  );
}
