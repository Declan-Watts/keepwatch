# Security

Keepwatch can see a lot of a home lab, and with actions on it can change things. Security reports matter. Thank you
for taking the time.

## Report a problem privately

Please do not open a public issue.

Report it through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. This creates
a private advisory that only you and the maintainers can see.

Include what you found, how to reproduce it, the version or commit, and what an attacker could do with it. Please use
invented host names and addresses in examples, not your own.

We aim to reply within a week. We will agree on a fix and a disclosure date with you, and credit you in the
release notes if you want.

## Supported versions

Fixes land on `main` and go out in the next release. Only the latest release is supported.

## Scope

In scope:

- The Keepwatch server (`apps/server`): login, sessions, tokens, the API, MCP, the action engine and approvals.
- The web UI (`apps/web`).
- `keepwatch-agent` (`apps/agent`).
- The outside probe Worker (`apps/probe-worker`).
- The container image and release binaries.

Out of scope:

- Problems in the systems Keepwatch reads (Proxmox, Synology, routers and so on). Report those to their vendors.
- Setups that ignore the docs, such as binding beyond loopback without an owner password (Keepwatch refuses to start
  that way) or giving a collector more access than it needs.
- Denial of service from a client that already has a valid owner session.

## Safety model

What Keepwatch promises, and what we treat as a vulnerability if it breaks:

- **Read-only by default.** Collectors only read. Actions are off unless `actions.enabled` is set.
- **Nothing changes without approval.** Every change is a plan with the exact steps. It runs once, only after the
  owner approves it. Plans from the assistant, MCP or a schedule wait under Needs you. MCP write tools are off by
  default and each one is switched on separately.
- **Owner login.** Keepwatch only binds beyond loopback with an owner password (Argon2id). MCP and agent tokens are
  stored as hashes.
- **Secrets are never stored.** The config holds file paths or `env:` names. Keepwatch shows secret names, never
  values, and masks anything that looks like a credential in history and logs.
- **The agent can only describe its own host.** Each `keepwatch-agent` token is tied to one host id. The agent runs
  fixed read-only commands with time and size limits.
- **The outside probe only probes its caller.** It never scans an address it was given.

More detail is in [docs/security.md](docs/security.md).
