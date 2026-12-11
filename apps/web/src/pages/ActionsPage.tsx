import { useActions } from '../api/queries';
import { ActionsBoard } from '../components/actions/ActionsBoard';
import { PageState } from '../components/PageState';
import { Shell } from '../components/Shell';

export function ActionsPage() {
  const { data, isLoading } = useActions();
  return (
    <Shell title="Actions">
      {data ? <ActionsBoard view={data} /> : <PageState loading={isLoading} label="actions" />}
    </Shell>
  );
}
