# Keepwatch server

From the repository root, run `bun install` and `bun run dev:server`. The API listens on
`http://127.0.0.1:8762` by default. Start without a config file for the offline demo.
To configure live collectors, copy `keepwatch.example.yaml` to `keepwatch.yaml` or point
`KEEPWATCH_CONFIG` to another YAML file. Relative paths are resolved from the process
working directory. If `apps/web/dist/index.html` exists, Keepwatch serves the web build.

Demo mode uses the fixture lab exclusively and stores launcher edits in a separate demo
database. Switch to the incident fixture with `POST /api/demo` and JSON `{"set":"incident"}`.
The `/api/events` stream carries JSON `KeepwatchEvent` payloads in standard SSE messages.

The Proxmox token needs read access to nodes, guests, backup schedules, tasks, and storage.
Current copies come from storage inventory. Recent job outcomes and the 14-night history
come from visible backup tasks and archives. Off-site copies and storage redundancy
require evidence beyond the Proxmox storage names, so live coverage does not infer them.
nginx discovery reads the configured files and resolves literal and single-target upstreams.
Uptime checks send HTTP GET requests or open TCP connections to configured targets. Checks
probe each app URL and use the least healthy result for the app's status.

The read-only MCP tools are available via streamable HTTP at `/mcp` or the configured
`mcp.http_path`. For stdio, use `bun apps/server/src/stdio.ts` from the repository root,
or `bun run mcp` from `apps/server` with an absolute `KEEPWATCH_CONFIG`. The HTTP API and
HTTP MCP endpoint share one snapshot. A standalone stdio process collects its own snapshot.

## Owner login

Set `auth.password_hash_file` in the YAML config to enable owner login. From the repository
root, run `bun apps/server/src/cli.ts set-password` and enter the password at the hidden
prompt or supply it on stdin. The CLI writes an Argon2id hash to a mode-0600 file.
Restart the server after setting the password. Sign in at `/login` or open any dashboard
page. Use **Sign out** in Settings to end the current session.

Set `server.host` to a tailnet address or hostname for direct binding. The server requires
a valid password hash for any non-loopback bind. To use HTTPS with a reverse proxy on
the same machine, forward the original `Host`, set `X-Forwarded-Proto: https`, and set or
append the client address in `X-Forwarded-For`. Keepwatch honors the forwarding headers
from a loopback peer and sends a Secure session cookie.

With owner login enabled, set `mcp.tokens_file` to allow HTTP MCP clients. Run
`bun apps/server/src/cli.ts mcp-token add <name>` and save the token it prints once.
Send it as `Authorization: Bearer <token>`. Use `mcp-token list` to see names or
`mcp-token revoke <name>` to revoke a token immediately. The file contains only names
and token hashes. Stdio MCP still runs with the local user's permissions.

```sh
bun run typecheck
bun test apps/server
bunx biome check .
```

## Phase 2 collectors

- **Synology DSM** (`collectors.synology`): logs in, reads storage, shares, Hyper Backup tasks and the system log, and
  always logs out. Use an account without 2FA (DSM's API can't answer an OTP prompt).
- **ASUS router** (`collectors.asus`): one admin session per run (log in, read, log out), never more often than the
  interval; backs off while someone else is logged in. UPnP mappings are also read over the LAN (`upnp: true`).
- **Proxmox logs** (on by default with Proxmox): node syslog + finished tasks. The token needs `Sys.Syslog` and
  `Sys.Audit` on `/nodes`.
- **Outside probe** (`collectors.probe`): see `apps/probe-worker/README.md`. It only ever probes the caller's own IP.

## Time-limited sessions (test browsers)

```sh
bun apps/server/src/cli.ts session issue --ttl 8h --label terra   # prints the kw_session cookie value once
bun apps/server/src/cli.ts session list
bun apps/server/src/cli.ts session revoke terra
```

CLI sessions keep a fixed expiry; browser sessions slide for 30 days.
