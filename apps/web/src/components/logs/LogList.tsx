import type { LogLevel, LogLine } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { IconName } from '../../lib/format';
import { formatLogTimeShort } from '../../lib/network';
import { Icon } from '../Icon';

const LEVEL_META: Record<LogLevel, { tone: 'sky' | 'warn' | 'crit'; icon: IconName }> = {
  info: { tone: 'sky', icon: 'check' },
  warn: { tone: 'warn', icon: 'alert' },
  error: { tone: 'crit', icon: 'x' },
};

const HOST_GLYPH: Record<string, IconName> = {
  gateway: 'router',
  router: 'router',
  pve: 'server',
  devbox: 'code',
  media: 'play',
  edge: 'route',
  home: 'home',
  homeassistant: 'home',
  games: 'game',
  rclone: 'sync',
  nas: 'nas',
  cams: 'camera',
  cameras: 'camera',
};

interface LogListProps {
  lines: LogLine[];
  more?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onFilterHost?: (hostId: string) => void;
  hideHostChip?: boolean;
  emptyLabel?: string;
}

export function LogList({
  lines,
  more = false,
  loadingMore = false,
  onLoadMore,
  onFilterHost,
  hideHostChip = false,
  emptyLabel = 'No matches',
}: LogListProps) {
  const navigate = useNavigate();
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (lines.length === 0) {
    return (
      <div className="tile lrows">
        <div className="allgood">
          <Icon name="search" size={15} />
          <b>{emptyLabel}</b>
        </div>
      </div>
    );
  }

  return (
    <div className="tile lrows">
      {lines.map((line) => {
        const meta = LEVEL_META[line.level];
        const expanded = expandedId === line.id;
        const hostRouteId = line.hostId === 'gateway' ? 'router' : line.hostId;
        const glyph = HOST_GLYPH[line.hostId] ?? 'server';
        return (
          <div key={line.id} className={`lrow-wrap l-${line.level}${expanded ? ' open' : ''}`}>
            <button
              type="button"
              className={`lrow l-${line.level}${hideHostChip ? ' no-host' : ''}`}
              onClick={() => setExpandedId((prev) => (prev === line.id ? null : line.id))}
              aria-expanded={expanded}
            >
              <small className="lt">{formatLogTimeShort(line.time)}</small>
              <span className={`lv t-${meta.tone}`}>
                <Icon name={meta.icon} size={11} />
              </span>
              {!hideHostChip && (
                <span className="lh">
                  <Icon name={glyph} size={13} />
                  {line.hostId}
                </span>
              )}
              <small className="ls">{line.source}</small>
              <b className="lm">{line.message}</b>
            </button>

            {expanded && (
              <div className="lrow-detail">
                <p className="lrow-msg">{line.message}</p>
                <div className="lrow-meta">
                  <span className="chip">
                    <Icon name="clock" size={11} />
                    {line.time}
                  </span>
                  <span className={`chip t-${meta.tone}`}>{line.level}</span>
                  <span className="chip">{line.source}</span>
                  <div className="lrow-acts">
                    {onFilterHost && !hideHostChip && (
                      <button type="button" className="chip hover" onClick={() => onFilterHost(line.hostId)}>
                        <Icon name="search" size={11} />
                        Only {line.hostId}
                      </button>
                    )}
                    <button type="button" className="chip hover" onClick={() => navigate(`/hosts/${hostRouteId}`)}>
                      <Icon name="ext" size={11} />
                      Open {line.hostId}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {more && onLoadMore && (
        <div className="lmore">
          <button type="button" className="btn soft sm" onClick={onLoadMore} disabled={loadingMore}>
            <Icon name="refresh" size={14} />
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
