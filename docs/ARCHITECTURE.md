# Architecture

```
 collectors (pull / push)                 keepwatch server (one process)                     clients
 ─────────────────────────                ────────────────────────────────                   ───────
 Proxmox API (token)      ──┐             config (keepwatch.yaml, zod-validated)
 Beszel hub (metrics)     ──┤  scheduler  snapshot store (latest state, in memory + SQLite)  ── web UI (/)
 nginx confs (apps)       ──┼───────────▶ history (SQLite, 1 min → 1 h → 1 day rollups)      ── REST /api/*  + SSE /api/events
 uptime checks (built-in) ──┤             rules → findings ("needs you")                     ── MCP /mcp (+ stdio)
 phase 2: agent, NAS,     ──┘             demo mode: synthetic lab from packages/fixtures
 router, outside probe
```

## Principles

- **Config-driven.** `keepwatch.yaml` names every source; secrets are file or env references. The repo holds no lab
  details. `mode: demo` runs on the synthetic lab.
- **One snapshot, many views.** Collectors write partial snapshots; the server merges them into the latest state,
  records metrics into history, and runs rules into findings. REST, SSE and MCP all read the same state.
- **Read-only first.** Phase 1 never changes anything in the lab. Phase 3 adds actions behind an approval flow
  (preview → approve → run → result), with snapshots and rollback where possible; MCP write tools are opt-in per tool
  and always need approval in the UI.
- **Small dependencies.** Bun runtime, Hono for HTTP, `bun:sqlite`, zod, the MCP SDK; React, Vite, Tailwind and
  TanStack Query in the UI.

## Collectors

A collector is `{ id, kind, interval, run(ctx) }`. `run` returns a partial snapshot (hosts, services, apps, backups,
monitors, metrics) and never throws past the scheduler: failures are recorded in its status (Settings page) and the
last good data stays visible, marked stale.

## Storage

SQLite in `data_dir`: `metrics(host, metric, ts, value)` raw for 48 h, hourly for 90 days, daily for 2 years;
`apps` (manual entries and accepted discoveries); `collector_runs`; `findings`. Schema migrations run at start.

## MCP

Read tools (hosts, metrics, apps, monitors, backups, findings, collectors, action plans) and approval-gated write
tools. Every finding records what it is based on. The full tool list and client setup are in [mcp.md](mcp.md).
