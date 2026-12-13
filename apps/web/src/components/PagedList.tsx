import { type ReactNode, useState } from 'react';
import { Icon } from './Icon';

interface PagedListProps<T> {
  items: T[];
  label: string;
  size: number;
  search?: { placeholder: string; text: (item: T) => string };
  children: (items: T[]) => ReactNode;
}

// Search the complete collection before slicing. Keep each host or route
// group independent, and clamp the page as a live collector removes items.
export function PagedList<T>({ items, label, size, search, children }: PagedListProps<T>) {
  const [index, setIndex] = useState(0);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const filtered = search && term ? items.filter((item) => search.text(item).toLowerCase().includes(term)) : items;
  const count = filtered.length;
  const page = Math.min(index, Math.max(0, Math.ceil(count / size) - 1));
  const start = page * size;
  const end = Math.min(count, start + size);
  const showSearch = search && (items.length > size || query);
  return (
    <>
      {(showSearch || count > size) && (
        <div className="kw-list-tools">
          {showSearch && (
            <div className="kw-input">
              <Icon name="search" size={16} />
              <input
                type="search"
                aria-label={`Search ${label}`}
                placeholder={search.placeholder}
                value={query}
                onChange={(e) => {
                  setQuery(e.currentTarget.value);
                  setIndex(0);
                }}
              />
            </div>
          )}
          <div className="kw-page-controls">
            <small role="status">{count ? `${start + 1}–${end} of ${count}` : 'No matches'}</small>
            {count > size && (
              <>
                <button
                  type="button"
                  aria-label={`Previous ${label}`}
                  disabled={!page}
                  onClick={() => setIndex(page - 1)}
                >
                  <Icon name="chevL" size={16} />
                </button>
                <button
                  type="button"
                  aria-label={`Next ${label}`}
                  disabled={end === count}
                  onClick={() => setIndex(page + 1)}
                >
                  <Icon name="chev" size={16} />
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {children(filtered.slice(start, end))}
    </>
  );
}
