import type { ActionsView } from '@keepwatch/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useState } from 'react';
import { actionErrorText } from '../../api/actionsClient';
import { fetchJson, isBrowserDemo } from '../../api/client';
import { queryKeys, useHosts } from '../../api/queries';
import { hostDisplayName } from '../../lib/format';
import { Icon } from '../Icon';

/* Mirrors the PowerSchedule contract proposed for @keepwatch/shared (apps/server/src/schedules.ts). */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export interface ScheduleRun {
  action: 'off' | 'on';
  slot: string;
  at: string;
  status: 'running' | 'done' | 'skipped' | 'failed';
  note?: string;
  runId?: string;
}

export interface PowerSchedule {
  id: string;
  hostId: string;
  off: string;
  on: string;
  days: Weekday[];
  active: boolean;
  createdAt: string;
  nextOff?: string;
  nextOn?: string;
  lastRun?: ScheduleRun;
}

const title = (day: Weekday) => day[0]?.toUpperCase() + day.slice(1);

/** "Every day", "Mon–Fri", "Sat–Sun", or "Mon, Wed, Fri" (same as the server's preview). */
export function daysLabel(days: readonly Weekday[]): string {
  if (days.length === 7) return 'Every day';
  const index = days.map((day) => WEEKDAYS.indexOf(day));
  const contiguous = index.every((n, i) => i === 0 || n === (index[i - 1] ?? 0) + 1);
  const first = days[0];
  const last = days.at(-1);
  if (contiguous && days.length > 1 && first && last) return `${title(first)}–${title(last)}`;
  return days.map(title).join(', ');
}

const slotTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "Off Fri 23:30" for whichever of stop/start comes first, or "Paused". */
export function nextLabel(s: PowerSchedule): string {
  if (!s.active) return 'Paused';
  const next = [
    { verb: 'Off', at: s.nextOff },
    { verb: 'On', at: s.nextOn },
  ]
    .filter((n): n is { verb: string; at: string } => Boolean(n.at))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return next ? `${next.verb} ${slotTime.format(new Date(next.at))}` : '—';
}

/** History rows have three cells; schedule rows add pause and delete. */
const ROW: CSSProperties = { gridTemplateColumns: 'auto minmax(0, 1fr) auto auto auto' };

type ViewWithSchedules = ActionsView & { schedules?: PowerSchedule[] };
type Change = { id: string; verb: 'pause' | 'resume' | 'delete' };

/** Pause, resume and delete are the owner's own clicks: no plan or approval (the schedule was approved when saved). */
function useScheduleControl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, verb }: Change) => {
      const url = `/api/schedules/${encodeURIComponent(id)}`;
      if (isBrowserDemo()) {
        // Browser demo: change the cached list only.
        qc.setQueryData<ViewWithSchedules>(queryKeys.actions, (view) =>
          view
            ? {
                ...view,
                schedules: (view.schedules ?? []).flatMap((s) =>
                  s.id !== id ? [s] : verb === 'delete' ? [] : [{ ...s, active: verb === 'resume' }],
                ),
              }
            : view,
        );
        return;
      }
      if (verb === 'delete') await fetchJson(url, { method: 'DELETE' });
      else await fetchJson(url, { method: 'PATCH', body: JSON.stringify({ active: verb === 'resume' }) });
    },
    onSuccess: () => {
      if (!isBrowserDemo()) void qc.invalidateQueries({ queryKey: queryKeys.actions, exact: true });
    },
  });
}

/** The Schedules list for Actions (all guests) and a host's Actions tab (`hostId`). Nothing when there are none. */
export function ScheduleList({ schedules, hostId }: { schedules?: PowerSchedule[]; hostId?: string }) {
  const { data: hosts = [] } = useHosts();
  const control = useScheduleControl();
  const [confirm, setConfirm] = useState<string | null>(null);
  const list = (schedules ?? []).filter((s) => !hostId || s.hostId === hostId);
  if (list.length === 0) return null;
  const busy = (id: string) => control.isPending && control.variables?.id === id;
  return (
    <>
      <h3 className="sec">
        <Icon name="moon" size={15} />
        Schedules
        <span className="count">{list.length}</span>
      </h3>
      <div className="tile hist">
        {list.map((s) => {
          const failed = s.lastRun?.status === 'failed';
          const tone = !s.active ? 'off' : failed ? 'crit' : 'ok';
          return (
            <div className="hrow2" key={s.id} style={ROW}>
              <span className={`hres t-${tone}`}>
                <Icon name={s.active ? 'moon' : 'pause'} size={13} />
              </span>
              <span className="hn">
                <b>
                  {hostDisplayName(
                    hosts.find((h) => h.id === s.hostId),
                    s.hostId,
                  )}
                </b>
                <small>
                  {s.off} off · {s.on} on · {daysLabel(s.days)}
                </small>
              </span>
              <span className="hr">
                <small>{nextLabel(s)}</small>
                {failed && (
                  <span className="chip t-crit" title={s.lastRun?.note}>
                    {s.lastRun?.action === 'off' ? 'Stop failed' : 'Start failed'}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="xbtn sm"
                title={s.active ? 'Pause' : 'Resume'}
                aria-label={`${s.active ? 'Pause' : 'Resume'} schedule`}
                disabled={busy(s.id)}
                onClick={() => control.mutate({ id: s.id, verb: s.active ? 'pause' : 'resume' })}
              >
                <Icon name={s.active ? 'pause' : 'play'} size={15} />
              </button>
              <button
                type="button"
                className="xbtn sm"
                title={confirm === s.id ? 'Click again to delete' : 'Delete'}
                aria-label={confirm === s.id ? 'Confirm delete schedule' : 'Delete schedule'}
                disabled={busy(s.id)}
                onBlur={() => setConfirm(null)}
                onClick={() => {
                  if (confirm !== s.id) return setConfirm(s.id);
                  setConfirm(null);
                  control.mutate({ id: s.id, verb: 'delete' });
                }}
              >
                <Icon name={confirm === s.id ? 'check' : 'x'} size={15} />
              </button>
            </div>
          );
        })}
      </div>
      {control.error && <small className="ferr">{actionErrorText(control.error)}</small>}
    </>
  );
}
