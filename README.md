<p align="center"><img src="brand/mark.svg" width="96" alt="Keepwatch's companion, Hoot"></p>

# Keepwatch

An open-source control room for a home lab. Hosts, VMs, containers, apps and their URLs, backups, network exposure,
logs and AI agents in one place. Hoot, the companion, points out what needs you. An MCP server lets an AI assistant
watch the lab too.

Keepwatch is read-only by default. Anything that changes your lab is a plan you approve, every time.

Status: pre-release (0.1.0, unreleased). See [CHANGELOG.md](CHANGELOG.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

![Overview: hosts, off-site coverage, open ports and what needs you](docs/screenshots/overview.png)

| Network map | Actions |
| --- | --- |
| ![Network map: the internet, the router's open ports and every host](docs/screenshots/network.png) | ![Actions: approvals, pending changes and runbooks](docs/screenshots/actions.png) |

![Backups: coverage per item and off-site copies](docs/screenshots/backups.png)

Screenshots use demo mode: a synthetic lab with invented names.

## Quick start

Demo mode runs on a synthetic lab and touches nothing real.

```bash
bun install
bun run --cwd apps/web build
bun apps/server/src/index.ts      # http://127.0.0.1:8762
```

Or with Docker:

```bash
docker compose build
docker compose run --rm keepwatch bun apps/server/src/cli.ts set-password
docker compose up -d              # http://localhost:8762
```

For development, run `bun run dev:server` (API on :8762) and `bun run dev:web` (UI with hot reload on :8763).

## Docs

- [Install](docs/install.md): bare metal with Bun and systemd, or Docker.
- [Configuration](docs/configuration.md): every key in `keepwatch.yaml`.
- [Collectors](docs/collectors.md): Proxmox, Beszel, nginx, Synology, ASUS, outside probe, agents.
- [Security](docs/security.md): login, sessions, tokens, approvals, what is never stored.
- [MCP](docs/mcp.md): connect Claude or Codex.
- [Architecture](docs/ARCHITECTURE.md)

## Layout

| Path | What |
| --- | --- |
| `apps/server` | Bun + Hono API, collectors, SQLite history, action engine, MCP server |
| `apps/web` | React + Vite + Tailwind UI |
| `apps/probe-worker` | Outside probe (Cloudflare Worker you deploy yourself) |
| `packages/shared` | API types shared by server and web |
| `packages/fixtures` | Synthetic demo lab (invented names, fictional subnet) |
| `brand` | Hoot, the logo |

## Checks

```bash
bunx tsc -p apps/server/tsconfig.json
bunx tsc -p apps/web/tsconfig.json
bun test apps
bunx biome check .
```

## Principles

- Config-driven: nothing about your lab lives in the code.
- Read-only by default. Anything that changes your lab needs your approval, every time.
- Secrets are referenced, never stored, and never shown (names and metadata only).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
