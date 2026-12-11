# Roadmap

Keepwatch is built in phases. Each phase ships something usable; nothing that changes your lab arrives before the
approval flow that guards it.

## Phase 1: foundation, read-only (in progress)

- Monorepo: `apps/server` (Bun, Hono, SQLite), `apps/web` (React, Vite, Tailwind), `packages/shared` (API types),
  `packages/fixtures` (synthetic demo lab).
- Config file (`keepwatch.yaml`), demo mode on the synthetic lab.
- Collectors: Proxmox (hosts, guests, storage, pending changes, backup jobs, snapshots), Beszel (host metrics and
  containers), nginx (app discovery), uptime checks.
- History in SQLite with 1 min → 1 h → 1 day rollups.
- UI ("Glance" design, Hoot the companion): Overview, Hosts + host detail, Services, Apps launcher, Monitors,
  Backups (read-only), Settings.
- MCP server with read-only tools.
- Simple rules for "needs you" findings (disk filling, check down, pending changes, never backed up).

## Phase 2: the agent and the network

- `keepwatch-agent` per host: containers and their ports, listening sockets, firewall rules, logs, SMART.
- NAS collector (Synology DSM): disks, volumes, shares, backup tasks.
- Router collector: port forwards, UPnP mappings; outside probe on a relay you own.
- Network: Map, Exposure, Firewall, Traffic. Logs explorer.

## Phase 3: actions, with approval

- Runbooks that span the hypervisor and the guest: apply pending changes, grow a disk end to end, safe cleanup,
  update containers with snapshot and rollback, restart anywhere, run on many hosts, power schedules.
- Cloud backup switch per item (rclone), with progress and history.
- MCP write tools, each opt-in and approval-gated.

## Phase 4: agents, assistant and release

- Agent activity and secrets (names and metadata only, never values).
- Findings and drift engine (time-to-threshold), assistant view.
- Docs, container images, release.
