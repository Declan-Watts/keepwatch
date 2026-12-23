import type { BackupDestination, BackupItem } from '@keepwatch/shared';

export const nightOffsets = Array.from({ length: 14 }, (_, index) => index - 13);

/** Oldest night is at the left. Missing collector data is different from a reported zero. */
export function nightHistory(nights: string) {
  return nights
    .slice(-14)
    .padStart(14, '?')
    .split('')
    .map((v) => (v === '1' ? 'copy' : v === '0' ? 'none' : 'unknown'));
}

export const uncovered = (item: BackupItem) =>
  item.status !== 'unknown' && item.cloud === false && item.localCopies.length === 0;
export function itemLabel(item: BackupItem) {
  if (item.vmid == null) return item.name;
  return `${item.name} · ${item.group === 'Containers' ? 'LXC' : 'VM'} ${item.vmid}`;
}
export type BackupSort = 'source' | 'name' | 'size' | 'gaps';
export function coverageGroups(items: BackupItem[], gapsOnly: boolean, sort: BackupSort) {
  const groups = new Map<string, BackupItem[]>();
  for (const item of items) {
    if (gapsOnly && !uncovered(item)) continue;
    const group = groups.get(item.group) ?? [];
    group.push(item);
    groups.set(item.group, group);
  }
  for (const group of groups.values()) {
    if (sort === 'name') group.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (sort === 'size') group.sort((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1));
    if (sort === 'gaps') group.sort((a, b) => Number(uncovered(b)) - Number(uncovered(a)));
  }
  return [...groups.entries()];
}

/** A cloud flag describes off-site coverage, not which of multiple remotes holds the copy. */
export function cloudTarget(destinations: BackupDestination[]) {
  const cloud = destinations.filter((d) => d.kind === 'cloud');
  if (cloud.length === 1) return cloud[0];
}

export function storedAt(item: BackupItem, dest: BackupDestination, destinations: BackupDestination[]) {
  if (dest.kind === 'cloud') return item.cloud === true && dest.id === cloudTarget(destinations)?.id;
  const name = dest.name.toLowerCase();
  if (!name) return false;
  return item.localCopies.some((raw) => {
    const copy = raw.toLowerCase();
    if (copy === name || copy.endsWith(` to ${name}`)) return true;
    return dest.kind === 'nas' && copy === 'nas snapshots' && destinations.filter((d) => d.kind === 'nas').length === 1;
  });
}
