import { type DemoSet, demoLab } from '@keepwatch/fixtures';
import * as fixture from '@keepwatch/fixtures/api';
import { DAY, epoch, iso } from '../time';

function fixtureTime(value: string | undefined, set: DemoSet): string | undefined {
  if (!value) return;
  const clock = demoLab[set].now;
  const now = epoch(new Date(clock.iso));
  const relative = /^(\d+) (min|days?|weeks?)(?: ago)?$/.exec(value);
  if (relative) {
    const unit = relative[2] ?? '';
    return iso(now - Number(relative[1]) * (unit === 'min' ? 60 : unit.startsWith('week') ? 7 * DAY : DAY));
  }
  const midnight = epoch(new Date(`${clock.iso.slice(0, 10)}T00:00:00${clock.iso.slice(19)}`));
  if (value === 'today') return iso(midnight);
  const local = /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?(\d{1,2}):(\d{2})(?: (am|pm))?(?: today| tonight)?$/.exec(value);
  if (!local) return;
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const offset = local[1] ? (weekdays.indexOf(clock.label.slice(0, 3)) - weekdays.indexOf(local[1]) + 7) % 7 : 0;
  const hours = Number(local[2]);
  const hour = local[4] ? (hours % 12) + (local[4] === 'pm' ? 12 : 0) : hours;
  return iso(midnight - offset * DAY + hour * 3600 + Number(local[3]) * 60);
}

export function demoSnapshot(set: DemoSet) {
  const view = fixture.overview(set);
  const raw = fixture.backups(set);
  const items = raw.items.map((item) => ({ ...item, lastGood: fixtureTime(item.lastGood, set) }));
  const backupById = new Map(items.map((item) => [item.id, item]));
  const details = view.hostSummaries.flatMap(({ id }) => {
    const detail = fixture.hostDetail(id, set);
    if (!detail) return [];
    return [
      {
        ...detail,
        backups: detail.backups?.flatMap((item) => {
          const normalized = backupById.get(item.id);
          return normalized ? [normalized] : [];
        }),
      },
    ];
  });
  return {
    view,
    details,
    ...fixture.apps(set),
    services: fixture.services(set),
    monitors: fixture.monitors(set).monitors,
    backups: {
      ...raw,
      items,
      jobs: raw.jobs.map((job) => ({ ...job, time: fixtureTime(job.time, set) ?? demoLab[set].now.iso })),
    },
    findings: fixture.findings(set).map((finding) => ({ ...finding, since: fixtureTime(finding.since, set) })),
    collectors: fixture.collectors(set),
  };
}
