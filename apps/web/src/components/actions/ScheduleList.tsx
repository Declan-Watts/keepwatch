import type { PowerSchedule } from '@keepwatch/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { actionErrorText } from '../../api/actionsClient';
import { fetchJson, getDemoSet, isBrowserDemo } from '../../api/client';
import { updateDemoSchedule } from '../../api/demoActions';
import { queryKeys, useHosts } from '../../api/queries';
import { formatTimeAgo, hostDisplayName } from '../../lib/format';
import { runLabel } from '../../lib/powerSchedule';
import { Icon } from '../Icon';
import { PowerWeek } from './PowerWeek';

const slotTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

export function nextLabel(s: PowerSchedule): string {
  if (!s.active) return 'Paused';
  const next = [
    { verb: 'Next off', at: s.nextOff },
    { verb: 'Next on', at: s.nextOn },
  ]
    .filter((n): n is { verb: string; at: string } => Boolean(n.at) && Number.isFinite(Date.parse(n.at ?? '')))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return next ? `${next.verb} ${slotTime.format(new Date(next.at))}` : 'Active';
}

type Change = { id: string; verb: 'pause' | 'resume' | 'delete' };

/** These controls operate on an already approved schedule. */
function useScheduleControl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, verb }: Change) => {
      if (isBrowserDemo()) return updateDemoSchedule(getDemoSet(), id, verb);
      const url = `/api/schedules/${encodeURIComponent(id)}`;
      if (verb === 'delete') await fetchJson(url, { method: 'DELETE' });
      else await fetchJson(url, { method: 'PATCH', body: JSON.stringify({ active: verb === 'resume' }) });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.actions, exact: true }),
  });
}

export function ScheduleList({
  schedules = [],
  hostId,
  onNew,
  onEdit,
  showEmpty = false,
}: {
  schedules?: PowerSchedule[];
  hostId?: string;
  onNew?: () => void;
  onEdit?: (schedule: PowerSchedule) => void;
  showEmpty?: boolean;
}) {
  const { data: hosts = [] } = useHosts();
  const control = useScheduleControl();
  const [confirm, setConfirm] = useState<string | null>(null);
  const list = schedules.filter((s) => !hostId || s.hostId === hostId);
  if (!list.length && !showEmpty && !onNew) return null;
  return (
    <section className="tile kw-schedules">
      <div className="kw-act-heading">
        <h3>Power schedules</h3>
        {onNew && (
          <button type="button" className="btn primary sm" onClick={onNew}>
            <Icon name="plus" size={16} />
            New schedule
          </button>
        )}
      </div>
      {!list.length && <small>No schedules yet</small>}
      <div className="kw-schedule-grid">
        {list.map((s) => {
          const failed = s.lastRun?.status === 'failed';
          const busy = control.isPending;
          const name = hostDisplayName(
            hosts.find((h) => h.id === s.hostId),
            s.hostId,
          );
          return (
            <article key={s.id} className="kw-schedule" data-paused={!s.active}>
              <div className="kw-schedule-controls">
                <span className="kw-backup-icon">
                  <Icon name={s.active ? 'moon' : 'pause'} size={19} />
                </span>
                <span>
                  <b>{name}</b>
                  <small title="Next event in your local time">{nextLabel(s)}</small>
                </span>
                <button
                  type="button"
                  className="xbtn"
                  title={s.active ? 'Pause' : 'Resume'}
                  aria-label={s.active ? 'Pause schedule' : 'Resume schedule'}
                  disabled={busy}
                  onClick={() => control.mutate({ id: s.id, verb: s.active ? 'pause' : 'resume' })}
                >
                  <Icon name={s.active ? 'pause' : 'play'} size={17} />
                </button>
                <button
                  type="button"
                  className="xbtn"
                  title={confirm === s.id ? 'Click again to delete' : 'Delete'}
                  aria-label={confirm === s.id ? 'Confirm delete schedule' : 'Delete schedule'}
                  disabled={busy}
                  onBlur={() => setConfirm(null)}
                  onClick={() => {
                    if (confirm !== s.id) return setConfirm(s.id);
                    setConfirm(null);
                    control.mutate({ id: s.id, verb: 'delete' });
                  }}
                >
                  <Icon name={confirm === s.id ? 'check' : 'x'} size={17} />
                </button>
              </div>
              <div className="kw-time-range">
                <strong title={`Off ${s.off}, on ${s.on} in lab time`}>
                  {s.off} – {s.on}
                </strong>
                <span className={s.active ? 'kw-cover-good' : 'kw-cover-muted'}>{s.active ? 'Active' : 'Paused'}</span>
              </div>
              <PowerWeek window={s} compact />
              {onEdit && (
                <button
                  type="button"
                  className="kw-text"
                  disabled={busy}
                  onClick={() => onEdit(s)}
                  aria-label={`Edit schedule for ${name}`}
                >
                  Edit schedule
                </button>
              )}
              {s.lastRun ? (
                <small className={failed ? 'kw-note t-crit kw-bad' : ''}>
                  {failed && <Icon name="alert" size={15} />}
                  {[runLabel(s.lastRun), formatTimeAgo(s.lastRun.at), s.lastRun.note].filter(Boolean).join(' · ')}
                </small>
              ) : (
                <small>No runs yet</small>
              )}
              {confirm === s.id && <small role="status">Press the checkmark to delete this schedule.</small>}
            </article>
          );
        })}
      </div>
      {control.error && (
        <small className="ferr" role="alert">
          {actionErrorText(control.error)}
        </small>
      )}
    </section>
  );
}
