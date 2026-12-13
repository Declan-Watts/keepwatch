import type { NetworkView, PortForward, TopologyNode } from '@keepwatch/shared';

/** Exposure "house" geometry. The demo lab keeps its hand-placed Glance layout; live labs get a grid that grows. */

export const HOUSE_W = 836;
export const HOUSE_MIN_H = 696;
export const HOUSE_TOP = 214;
const ROW = 80;
const DOOR_GAP = 60;
const COL_A = 480;
const COL_B = 656;

export interface HouseHost {
  node: TopologyNode;
  x: number;
  /** Vertical centre of the tile. */
  y: number;
  w: number;
  ports: string[];
}

export interface HouseLayout {
  hosts: HouseHost[];
  doorYs: number[];
  height: number;
  /** Host walled off from the outside (blocked edge with attempts), drawn with a cut line. */
  blockedId?: string;
}

const DEMO_HOSTS: Record<string, { x: number; y: number; w: number; ports: string[] }> = {
  edge: { x: COL_A, y: 214, w: 150, ports: ['443', '80'] },
  media: { x: COL_A, y: 294, w: 150, ports: ['32400', '+6'] },
  games: { x: COL_A, y: 414, w: 150, ports: ['25565', '8080'] },
  devbox: { x: COL_B, y: 214, w: 140, ports: ['8475', '5183'] },
  home: { x: COL_B, y: 294, w: 140, ports: ['8123'] },
  nas: { x: COL_B, y: 374, w: 140, ports: ['445', '2049'] },
  rclone: { x: COL_B, y: 454, w: 140, ports: ['out'] },
  cams: { x: COL_A, y: 590, w: 150, ports: [] },
};

const OUTSIDE: ReadonlySet<TopologyNode['kind']> = new Set(['internet', 'router', 'hypervisor', 'cloud']);

function shortPorts(ports: number[] | undefined): string[] {
  const list = ports ?? [];
  if (list.length === 0) return ['out'];
  return list.length > 2 ? [String(list[0]), `+${list.length - 1}`] : list.map(String);
}

export function houseLayout(network: NetworkView): HouseLayout {
  const inside = network.nodes.filter((n) => !OUTSIDE.has(n.kind));
  const blockedEdge = network.edges.find(
    (e) => !e.allowed && (e.attempts24h ?? 0) > 0 && inside.some((n) => n.id === e.from),
  );
  const blockedId = blockedEdge?.from;
  const doorCount = network.forwards.length;
  const doorYs = network.forwards.map((_, i) =>
    doorCount <= 4 ? HOUSE_TOP + i * ROW : HOUSE_TOP + i * Math.max(DOOR_GAP, Math.round(240 / (doorCount - 1))),
  );
  const lastDoor = doorYs.at(-1) ?? HOUSE_TOP;

  // Demo lab: every inside node has a hand-placed spot.
  if (inside.length > 0 && inside.every((n) => DEMO_HOSTS[n.id])) {
    const hosts = inside.map((node) => ({ node, ...(DEMO_HOSTS[node.id] as (typeof DEMO_HOSTS)[string]) }));
    const bottom = Math.max(lastDoor, ...hosts.map((h) => h.y));
    return { hosts, doorYs, height: Math.max(HOUSE_MIN_H, bottom + 106), blockedId };
  }

  // Live lab: forward targets fill column A in door order, everything else column B, the blocked host last.
  const targetOrder = new Map<string, number>();
  network.forwards.forEach((f, i) => {
    if (f.targetHostId && !targetOrder.has(f.targetHostId)) targetOrder.set(f.targetHostId, i);
  });
  const regular = inside.filter((n) => n.id !== blockedId);
  const colA = regular
    .filter((n) => targetOrder.has(n.id))
    .sort((a, b) => (targetOrder.get(a.id) ?? 0) - (targetOrder.get(b.id) ?? 0));
  const colB = regular.filter((n) => !targetOrder.has(n.id));
  // Balance the columns when one side is much longer.
  while (colB.length > colA.length + 1) {
    const moved = colB.shift();
    if (moved) colA.push(moved);
  }
  while (colA.length > colB.length + 1 && colA.length > targetOrder.size) {
    const moved = colA.pop();
    if (moved) colB.unshift(moved);
  }
  const hosts: HouseHost[] = [
    ...colA.map((node, i) => ({ node, x: COL_A, y: HOUSE_TOP + i * ROW, w: 150, ports: shortPorts(node.ports) })),
    ...colB.map((node, i) => ({ node, x: COL_B, y: HOUSE_TOP + i * ROW, w: 140, ports: shortPorts(node.ports) })),
  ];
  const rows = Math.max(colA.length, colB.length, 1);
  let bottom = Math.max(lastDoor, HOUSE_TOP + (rows - 1) * ROW);
  const blockedNode = blockedId ? inside.find((n) => n.id === blockedId) : undefined;
  if (blockedNode) {
    bottom += ROW + 36;
    hosts.push({ node: blockedNode, x: COL_A, y: bottom, w: 150, ports: [] });
  }
  return { hosts, doorYs, height: Math.max(HOUSE_MIN_H, bottom + 106), blockedId };
}

/** Roof-and-walls outline for a house of the given height. */
export function houseShellPath(height: number): string {
  const b = height - 32;
  return `M196 ${b} V196 Q196 183 208 177 L494 68 Q506 63 518 68 L804 177 Q816 183 816 196 V${b} Q816 ${b + 12} 804 ${b + 12} H208 Q196 ${b + 12} 196 ${b} Z`;
}

// Some routers report the same reverse proxy once per protocol. Fold
// identical site directories only, leaving the rules and probes independent.
export function siteDirectories(forwards: PortForward[]) {
  const groups = new Map<string, { forward: PortForward; protocols: Set<string> }>();
  for (const forward of forwards) {
    if (!forward.vhosts?.length) continue;
    const key = JSON.stringify([
      forward.externalPort,
      forward.targetHostId,
      forward.targetIp,
      forward.targetPort,
      forward.vhosts.map((s) => JSON.stringify([s.host, s.upstream, s.login, !!s.publicOk])).sort(),
    ]);
    const group = groups.get(key) ?? { forward, protocols: new Set<string>() };
    group.protocols.add(forward.protocol);
    if (forward.protocol === 'tcp') group.forward = forward;
    groups.set(key, group);
  }
  return [...groups.values()];
}
