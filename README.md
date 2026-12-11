<p align="center"><img src="brand/mark.svg" width="96" alt="Keepwatch's companion, Hoot"></p>

# Keepwatch

An open-source control room for a home lab: hosts, VMs, containers, apps and their URLs, backups, network
exposure, logs and agents in one place, with Hoot (the companion) and an MCP server so an AI assistant can watch it
too.

Status: phase 1 in progress (foundation, read-only). See [docs/ROADMAP.md](docs/ROADMAP.md).

## Try it

```bash
bun install
cp keepwatch.example.yaml keepwatch.yaml   # mode: demo runs on a synthetic lab
bun run dev:server                          # API on :8762
bun run dev:web                             # UI on :8763
```

## Layout

| Path | What |
| --- | --- |
| `apps/server` | Bun + Hono API, collectors, SQLite history, MCP server |
| `apps/web` | React + Vite + Tailwind UI |
| `packages/shared` | API types shared by server and web |
| `packages/fixtures` | Synthetic demo lab (invented names, fictional subnet) |
| `brand` | Hoot, the logo |

## Principles

- Config-driven: nothing about your lab lives in the code.
- Read-only by default. Anything that changes your lab needs your approval, every time.
- Secrets are referenced, never stored, and never shown (names and metadata only).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
