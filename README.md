<p align="center">
  <img src="docs/images/hero.png" alt="Keepwatch: a control room for your home lab, on desktop and phone">
</p>

<p align="center">
  <a href="https://github.com/Declan-Watts/keepwatch/actions/workflows/ci.yml"><img src="https://github.com/Declan-Watts/keepwatch/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Declan-Watts/keepwatch/releases"><img src="https://img.shields.io/github/v/release/Declan-Watts/keepwatch" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Declan-Watts/keepwatch" alt="Licence: Apache-2.0"></a>
  <a href="https://github.com/Declan-Watts/keepwatch/pkgs/container/keepwatch"><img src="https://img.shields.io/badge/image-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Container image"></a>
</p>

<p align="center"><b><a href="https://declan-watts.github.io/keepwatch/">Try the live demo</a></b> · runs in your browser on a made-up lab, nothing to install</p>

# Keepwatch

Keepwatch is an open-source control room for a home lab. It puts your hosts, VMs, containers, apps, backups, network
exposure, logs and AI agents on one screen, and tells you what needs you. It reads your lab and never changes it on
its own: any change is a plan you approve. An MCP server lets an AI assistant watch the lab with you.

Most home labs grow one tool at a time. You end up with a hypervisor UI, a metrics dashboard, a NAS page, a router
page and a list of bookmarks, and nothing that says "this disk is full in nine days". Keepwatch reads all of them and
gives you one answer.

<p align="center"><img src="docs/images/tour.gif" alt="Tour: a disk is filling up, open the host, plan a disk grow, approve it and watch it run" width="860"></p>

## Try it in 1 minute

Demo mode runs on a made-up lab and touches nothing real.

```sh
docker run --rm --network host --tmpfs /app/data:uid=1000,gid=1000 ghcr.io/declan-watts/keepwatch:latest
```

Open <http://127.0.0.1:8762>. The demo keeps its data in memory and is gone when you stop it. This needs Linux
(host networking). On macOS or Windows, use
[Docker Compose](docs/install.md#docker) or [Bun](#bare-metal-with-bun).

Or try it in your browser, no install: [live demo](https://declan-watts.github.io/keepwatch/).

## Tour

### Overview: what needs you

Hosts, off-site coverage and open ports at a glance. Findings come with the evidence they are based on. Drift spots
slow trouble early: a disk that is full in nine days, memory that keeps creeping, a certificate about to expire.

![Overview: hosts up, off-site coverage, open ports, findings and drift](docs/screenshots/overview.png)

When things go wrong, the same page shows it. This is the demo's incident set:

![Overview during an incident: a VM is down and a NAS disk is failing](docs/screenshots/incident-overview.png)

### Apps launcher

Every app in the lab with its URL and how it is reached (LAN, Tailnet, public). Keepwatch finds new apps in your
nginx configs and asks before adding them.

![Apps launcher grouped by area, with new apps found in nginx](docs/screenshots/apps.png)

### Hosts

Every host and guest, with CPU, memory, disk, containers, logs, backups and connections on one page.

| Hosts | Host detail |
| --- | --- |
| ![Hosts list with usage rings](docs/screenshots/hosts.png) | ![Host detail: CPU, RAM, disk and disk trend](docs/screenshots/host-detail.png) |

### Network and the outside probe

A map from the internet through your router to every host and port. Exposure shows each open door and whether it
needs a login. The outside probe checks which ports really answer from the internet.

| Map | Exposure |
| --- | --- |
| ![Network map from the internet to each host](docs/screenshots/network-map.png) | ![Exposure: forwarded ports, what answers outside and what is guarded](docs/screenshots/exposure.png) |

### Backups and cloud backup

Coverage per share and VM, local and off-site. Flip a switch to copy an item to the cloud with rclone. Keepwatch
shows a dry run first and only writes inside its own remote folder.

![Cloud backup switch: dry run preview before anything is copied](docs/screenshots/backups-cloud.png)

### Actions with approval

Runbooks for common chores: apply pending changes, grow a disk end to end, free up space, update or restart
containers, run a command on many hosts. Each one shows a plan with the exact commands. You approve it, then watch it
run. A failed step rolls back.

| Plan | Run |
| --- | --- |
| ![Grow a disk: plan with each step and command](docs/screenshots/actions-plan.png) | ![Grow a disk: run in progress](docs/screenshots/actions-run.png) |

### Logs

Warnings and errors from every source in one timeline.

![Logs from all hosts with a 24 hour histogram](docs/screenshots/logs.png)

### Assistant and MCP

Hoot, the companion, keeps notes on what it saw. An AI assistant connected over MCP can read the lab and ask for
changes. Those requests wait for you under Needs you.

![Assistant: Hoot, a pending approval and notes](docs/screenshots/assistant.png)

### Agents

Activity from AI coding agents and scheduled jobs on the Keepwatch host. For secret files it lists variable names and
ages, never values.

![Agents: runs per day, bots and recent sessions](docs/screenshots/agents.png)

### Settings

Every collector with its status and last run.

![Settings: collectors and their status](docs/screenshots/settings.png)

### On your phone

The whole app works on a phone, including the network map.

![Phone: overview, network map, actions and assistant](docs/screenshots/phone-set.png)

## Safe by design

- **Read-only by default.** Collectors only read. Actions are off until you set `actions.enabled`.
- **Plans and approval.** Every change is a plan with the exact commands. It runs once, after you approve it. Plans
  from the assistant or a schedule wait for you.
- **Secrets are never stored.** The config holds file paths or `env:` names. Keepwatch keeps hashes of your password
  and tokens, and shows secret names, never values.
- **Hardened agent.** `keepwatch-agent` is read-only, runs fixed commands with time and size limits, and can only
  describe its own host.

More in [docs/security.md](docs/security.md).

## Supported sources

| Source | What Keepwatch reads |
| --- | --- |
| Proxmox VE | hosts, guests, storage, pending changes, backups, snapshots, firewall, logs |
| Beszel | host metrics and containers |
| nginx | apps and their URLs (local or over SSH) |
| Synology DSM | disks, volumes, shares, Hyper Backup tasks, logs |
| ASUS router + UPnP | port forwards and UPnP mappings |
| Outside probe | which ports answer from the internet (a Cloudflare Worker you deploy) |
| keepwatch-agent | containers and ports, listening sockets, host firewall, logs, SMART |
| Uptime checks | HTTP, TCP and ping |
| rclone | cloud backup copies, with progress and history |
| AI agents | Claude Code and Codex sessions, systemd timers (metadata only) |

Setup for each one is in [docs/collectors.md](docs/collectors.md).

## Quick start

### Docker

```sh
docker run --rm --network host --tmpfs /app/data:uid=1000,gid=1000 ghcr.io/declan-watts/keepwatch:latest
```

For your own lab, mount a config at `/config/keepwatch.yaml` and a volume at `/data`. See
[docs/install.md](docs/install.md#docker).

### Bare metal with Bun

You need [Bun](https://bun.sh) 1.3 or later.

```sh
git clone https://github.com/Declan-Watts/keepwatch.git && cd keepwatch
bun install --frozen-lockfile
bun run --cwd apps/web build
bun apps/server/src/index.ts      # demo mode on http://127.0.0.1:8762
```

Then copy `keepwatch.example.yaml` to `keepwatch.yaml`, set `mode: live` and turn on your collectors. Every key is in
[docs/configuration.md](docs/configuration.md). Running it as a systemd service is in [docs/install.md](docs/install.md).

## MCP in 3 lines

Keepwatch on the same machine, no login:

```sh
claude mcp add --transport http keepwatch http://127.0.0.1:8762/mcp
```

With owner login on, make a token with `bun apps/server/src/cli.ts mcp-token add claude` and send it as a bearer
header. Codex, stdio, tokens and the full tool list are in [docs/mcp.md](docs/mcp.md).

## Docs

- [Install](docs/install.md): Docker, or Bun and systemd.
- [Configuration](docs/configuration.md): every key in `keepwatch.yaml`.
- [Collectors](docs/collectors.md): what each source needs.
- [Security](docs/security.md): login, sessions, tokens, approvals, what is never stored.
- [MCP](docs/mcp.md): connect Claude or Codex.
- [keepwatch-agent](apps/agent/README.md): the optional agent for Linux hosts.
- [Architecture](docs/ARCHITECTURE.md) and [Roadmap](docs/ROADMAP.md).

## Roadmap

0.1.0 is out. Next, for 0.2.0:

- Notifications: ntfy, Discord and webhooks.
- Power schedules: turn guests off at night and on in the morning.
- Firewall planner.
- More collectors.

See [docs/ROADMAP.md](docs/ROADMAP.md).

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues
privately, as described in [SECURITY.md](SECURITY.md).

Screenshots and the demo use a synthetic lab with invented names.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
