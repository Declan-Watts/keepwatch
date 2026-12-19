import type { App } from './types';

export type AppEdit = Partial<Pick<App, 'pinned' | 'name' | 'group' | 'urls' | 'note'>> & {
  hostId?: string | null;
  port?: number | null;
};

/** Null explicitly clears the association. Omitted fields continue to follow the configured app. */
export function applyAppEdit(base: App, patch: AppEdit): App {
  const app = { ...base, ...patch };
  return { ...app, hostId: app.hostId ?? undefined, port: app.port ?? undefined };
}
