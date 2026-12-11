# keepwatch-agent

A small read-only agent for Linux hosts. It shows Keepwatch what Proxmox and Beszel can't see. Every interval
(60 s by default) it reads the host and pushes one report to `POST /api/agent/report` on the Keepwatch server.

## What it reads

| Source | Command | What is sent |
| --- | --- | --- |
| Containers | `docker ps --all --format <fixed template>` | id, name, image, state, published ports |
| Listening sockets | `ss -Htulnp`, `ss -Htn state established` | protocol, port, process name, loopback only, peer addresses |
| Host firewall | `nft -j list ruleset`, else `iptables-save -t filter` | rule summaries for input, forward and output |
| Journal | `journalctl --priority=warning --since … --output-fields=…` | the last 200 warnings and errors, 500 characters each |
| Disks | `smartctl --scan --json`, `smartctl --json --all -n standby` | model, size, health, reallocated and pending sectors, temperature, hours |

It never sends environment variables, command lines, container labels or mounts, disk serial numbers, or secret
values. The docker template only asks for the listed fields. journald only returns the message, priority and unit.
Journal messages have values after words like `password=` or `token:` replaced with `[redacted]`. Each command runs
with a 10 s timeout, a 4 MB output cap and an environment of only `PATH`, `LANG` and `LC_ALL`. A report stays under the
server's 256 KB cap; the oldest journal lines are dropped first. A missing tool or a failed command is listed under
`skipped` with a short reason. The other sources are still sent.

Run `keepwatch-agent --print` to see exactly what it would send. It prints one report and sends nothing.

## Set up

1. On the Keepwatch server, set `collectors.keepwatch_agent.tokens_file` in `keepwatch.yaml`. Then make a token for the host.
   Use the host id Keepwatch already shows for it (such as the Proxmox guest id), so the reports attach to that host:

   ```sh
   bun apps/server/src/cli.ts agent-token add web-01   # prints the token once
   bun apps/server/src/cli.ts agent-token list
   bun apps/server/src/cli.ts agent-token revoke web-01
   ```

2. On the host, build the single-file binary and install it (or run `bun apps/agent/src/index.ts` with Bun):

   ```sh
   bun build apps/agent/src/index.ts --compile --minify --outfile dist/keepwatch-agent
   sudo install -m 0755 dist/keepwatch-agent /usr/local/bin/keepwatch-agent
   ```

3. Configure it in `/etc/keepwatch/agent.yaml` (mode 0644) and the token in its own mode-0600 file:

   ```yaml
   url: https://keepwatch.example.test   # the Keepwatch server
   host_id: web-01                       # the name the token was made for
   token_file: /etc/keepwatch/agent.token
   interval: 60s                         # 10s to 24h
   ```

   Env works too and wins over the file: `KEEPWATCH_URL`, `KEEPWATCH_HOST_ID`, `KEEPWATCH_AGENT_TOKEN`, and
   `KEEPWATCH_AGENT_CONFIG` for the file path (default `./keepwatch-agent.yaml`). Use HTTPS or a private network
   such as a tailnet: the token travels in the `Authorization` header.

## systemd unit

`nft`, `iptables-save`, `smartctl` and other users' process names need root. Docker access is root-equivalent too.
The unit runs as root but read-only: it can't write to the file system, gain privileges or load kernel modules.
Drop sources you don't want by leaving their tool off the host. Each one is skipped on its own.

```ini
# /etc/systemd/system/keepwatch-agent.service
[Unit]
Description=Keepwatch agent (read-only host report)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Environment=KEEPWATCH_AGENT_CONFIG=/etc/keepwatch/agent.yaml
ExecStart=/usr/local/bin/keepwatch-agent
Restart=on-failure
RestartSec=30
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryMax=128M

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now keepwatch-agent
journalctl -u keepwatch-agent -f
```

## On the server

The server checks the bearer token against `collectors.keepwatch_agent.tokens_file` (names and SHA-256 hashes only). A report
must be for the token's own host. It must be JSON, at most 256 KB, and at most one every 10 s per host. Keepwatch
keeps the latest report per host in memory and maps it to services (containers and listening daemons), host
firewall rules, logs, SMART disks, and map edges from peers it already knows. A host goes `unknown` after three
missed intervals.

## Develop

```sh
bun test apps/agent
bunx tsc -p apps/agent/tsconfig.json
```

Tests use invented command output and a fake runner. They never read the real host's firewall, journal or disks.
