<p align="center">
  <a href="https://declan-watts.github.io/keepwatch/">
    <img src="docs/images/hero.png" alt="Keepwatch on desktop and phone. Open the interactive demo.">
  </a>
</p>

<p align="center">
  <a href="https://github.com/Declan-Watts/keepwatch/actions/workflows/ci.yml"><img src="https://github.com/Declan-Watts/keepwatch/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Declan-Watts/keepwatch/releases"><img src="https://img.shields.io/github/v/release/Declan-Watts/keepwatch" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Declan-Watts/keepwatch" alt="Licence: Apache-2.0"></a>
  <a href="https://github.com/Declan-Watts/keepwatch/pkgs/container/keepwatch"><img src="https://img.shields.io/badge/image-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Container image"></a>
</p>

<p align="center">
  <b><a href="https://declan-watts.github.io/keepwatch/">Try the interactive demo</a></b>
  · <a href="docs/install.md#your-own-lab-in-docker">Connect your lab</a>
  · <a href="docs/collectors.md">Supported sources</a>
</p>

# Keepwatch

Keepwatch is an open-source dashboard for your home lab. Spot a failing NAS disk, find a VM with no backup
or trace an open port back to a service. It brings together Proxmox, Synology, Beszel and other tools you
already run. Collectors are read-only. Optional actions show you a plan before you approve it.

## Try it in a minute

Open the [browser demo](https://declan-watts.github.io/keepwatch/). Everything runs on sample data in your
browser. You don't need an account or access to a lab.

1. Open **Review finding** in the briefing to see why Hoot flagged disk 2.
2. Choose **Simulate incident**, or **More → Simulate incident** on a phone. The media VM goes offline and the NAS drive starts failing.
3. Open **Backups** to see which shares and VMs have a second copy. Look for the game server with no backup.

<p align="center">
  <a href="https://declan-watts.github.io/keepwatch/">
    <img src="docs/images/tour.gif" alt="The Keepwatch briefing, an incident in the sample lab and backup coverage" width="960">
  </a>
</p>

To run it locally, follow the [Docker instructions](#docker) or [install with Bun](#bare-metal-with-bun).
The [browser demo](https://declan-watts.github.io/keepwatch/) tracks the main branch and may include changes
that haven't reached the latest release image yet.

## Tour

### Overview

The briefing highlights one finding and the evidence behind it. **Needs you** gathers the remaining findings
and approvals. Switch to **Timeline** for recent events, or follow a trend under **Slow drift**.

![The briefing highlights a deteriorating NAS drive and shows machines, backup coverage and trends](docs/screenshots/overview.png)

| Simulated incident | Dark mode |
| --- | --- |
| ![The media VM is offline and a NAS drive is failing](docs/screenshots/incident-overview.png) | ![Overview with Hoot under the moon](docs/screenshots/overview-dark.png) |

### Apps launcher

Find an app by name or port, open its shortcut, or inspect its host, container and addresses.
Keepwatch can suggest new shortcuts from your nginx configuration.

![The app shelf groups shortcuts by purpose](docs/screenshots/apps.png)

### Hosts

Compare machines by usage, then select one to inspect its history, containers, storage and backups.
On a NAS, select a bay to see what the disk has reported.

| Compare hosts | Inspect a drive |
| --- | --- |
| ![Sortable host comparison](docs/screenshots/hosts.png) | ![NAS drive bays with disk 2 selected](docs/screenshots/host-detail.png) |

### Network and the outside probe

Select a host or port on the [network map](https://declan-watts.github.io/keepwatch/network/) to highlight
its connections. **Exposure** shows the forwarded services and their login requirements. The optional
outside probe checks which ports answer from the internet.

| Map | Exposure |
| --- | --- |
| ![Network map from the internet to each host](docs/screenshots/network-map.png) | ![Exposure: forwarded ports, what answers outside and what is guarded](docs/screenshots/exposure.png) |

### Backups and cloud backup

Compare backup history across shares and VMs, night by night. Filter for gaps or open an item to check
where its copies live. Optional cloud backups use rclone and show a dry run before you approve a transfer.

![Backup coverage with nightly history and local and off-site copies](docs/screenshots/backups.png)

### Actions and schedules

Review pending requests and inspect the commands in a plan before approving a run. The weekly view
shows guest power schedules in the lab's time zone.

| Actions | Schedules |
| --- | --- |
| ![Actions and pending approvals](docs/screenshots/actions.png) | ![Weekly guest power schedules](docs/screenshots/schedules.png) |

### Logs

Warnings and errors from every source in one timeline.

![Logs from all hosts with a 24 hour histogram](docs/screenshots/logs.png)

### Assistant and MCP

Hoot, the companion, keeps notes on what it saw. An AI assistant connected over MCP can read the lab and ask for
changes. Those requests wait for you under Needs you.

![Assistant: Hoot, a pending approval and notes](docs/screenshots/assistant.png)

### Agents

See when coding sessions overlap and inspect scheduled jobs on the Keepwatch host. The access matrix
shows secret names and ages without revealing their values.

![Concurrent agent runs and recent sessions](docs/screenshots/agents.png)

### Settings

Every collector with its status and last run.

![Settings: collectors and their status](docs/screenshots/settings.png)

### On your phone

The whole app works on a phone, including the network map.

![Phone views of Overview, Network, Backups and Assistant](docs/screenshots/phone-set.png)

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

For a temporary demo on Linux with host networking, open <http://127.0.0.1:8762> after starting the
container. The published 0.1.0 server image targets x86-64.

```sh
docker run --rm --network host --tmpfs /app/data:uid=1000,gid=1000 ghcr.io/declan-watts/keepwatch:latest
```

The demo data disappears when the container stops. See [Docker Compose](docs/install.md#docker) for a
local checkout and [your own lab in Docker](docs/install.md#your-own-lab-in-docker) for persistent storage
and a live configuration.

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
