import { Hoot } from './Hoot';

/** Calm loading / failed state for a page's main query. */
export function PageState({ loading, label }: { loading: boolean; label: string }) {
  return (
    <div className="tile empty">
      <Hoot mood={loading ? 'thinking' : 'concerned'} size={56} />
      <b>{loading ? `Loading ${label}…` : `Could not load ${label}`}</b>
    </div>
  );
}
