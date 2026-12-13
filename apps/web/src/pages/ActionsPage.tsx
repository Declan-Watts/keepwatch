import { useSearchParams } from 'react-router-dom';
import { useActions } from '../api/queries';
import { ActionsBoard } from '../components/actions/ActionsBoard';
import { PageState } from '../components/PageState';
import { Shell } from '../components/Shell';

const tabs = [
  ['runbooks', 'Runbooks'],
  ['schedules', 'Schedules'],
  ['history', 'History'],
] as const;

export function ActionsPage() {
  const { data, isLoading } = useActions();
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(([id]) => id === params.get('tab'))?.[0] ?? 'runbooks';
  const book = data?.runbooks.find((r) => r.id === params.get('runbook'));
  const host = params.get('host') ?? undefined;
  const target =
    book && !book.unavailable && (!host || book.targets.includes(host))
      ? { runbookId: book.id, hostId: host }
      : undefined;
  const select = (id: string) => setParams(id === 'runbooks' ? {} : { tab: id }, { replace: true });
  const navigation = (
    <nav className="seg" aria-label="Action views">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          className={id === tab ? 'on' : ''}
          aria-pressed={id === tab}
          onClick={() => select(id)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
  return (
    <Shell title="Actions" tabs={navigation}>
      {data ? (
        <ActionsBoard
          key={params.toString()}
          view={data}
          tab={tab}
          initialTarget={target}
          onDismissTarget={params.has('runbook') ? () => select(tab) : undefined}
          onHistory={() => select('history')}
        />
      ) : (
        <PageState loading={isLoading} label="actions" />
      )}
    </Shell>
  );
}
