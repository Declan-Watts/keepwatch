# Keepwatch outside probe

A Cloudflare Worker that checks, from outside your network, which forwarded ports answer on your
public IP. Keepwatch's `probe` collector calls it on a schedule (default hourly) and from
**Run probe** on the Network page.

The Worker only ever probes the address the request comes from (`CF-Connecting-IP`). The request
body chooses ports and hostnames, never a target, so the Worker cannot be pointed at someone
else's network. It logs nothing and returns no response bodies.

## API

`POST /probe` with `Authorization: Bearer <PROBE_SECRET>` and JSON:

```json
{ "ports": [{ "port": 443, "tls": true, "hosts": ["files.example.test"] }, { "port": 25565 }] }
```

- Up to 20 ports and 30 hostnames in total; body up to 16 KB.
- Each port gets a TCP connect with a 5 s timeout.
- For `tls` ports, each hostname gets one `GET /` over TLS to your IP with that hostname as SNI.
  The runtime verifies the certificate for that name. The Worker reads only the status line and
  headers and reports the status code and whether the site asks for a login (401/407,
  `WWW-Authenticate`, or a redirect to a login path). A `tls` port without hostnames is
  connect-only and says so in `note`.

Response:

```json
{
  "ip": "198.51.100.7",
  "at": "2026-10-15T11:00:01.000Z",
  "ports": [
    { "port": 443, "open": true, "tls": true, "hosts": [{ "host": "files.example.test", "status": 401, "login": true }] },
    { "port": 25565, "open": false }
  ]
}
```

`status` is 0 when the TLS handshake or HTTP exchange failed. Cloudflare Workers cannot open TCP
connections to Cloudflare's own IP ranges, so a lab behind a Cloudflare-proxied address cannot be
probed this way.

## Deploy

From this directory, signed in to Wrangler with your own Cloudflare account:

```sh
bunx wrangler deploy
openssl rand -hex 32            # make a secret
bunx wrangler secret put PROBE_SECRET
```

Save the same secret in a file readable by the Keepwatch server (mode 0600) and enable the
collector in `keepwatch.yaml`:

```yaml
collectors:
  probe:
    enabled: true
    url: https://keepwatch-probe.<your-subdomain>.workers.dev
    secret_file: ~/.config/keepwatch/probe-secret
    interval: 1h
```

`wrangler.toml` has no account id; Wrangler uses the account you are signed in to.

## Checks

```sh
bun test apps/probe-worker
bunx tsc -p apps/probe-worker/tsconfig.json
```
