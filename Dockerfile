# Keepwatch: the server (Bun) serving the built web UI. Build: docker build -t keepwatch .
ARG BUN_IMAGE=oven/bun:1.3.14-slim

# Only the package manifests, so dependency layers stay cached until a manifest or the lockfile changes.
FROM ${BUN_IMAGE} AS manifests
WORKDIR /src
COPY . .
RUN find . -name node_modules -prune -o -type f ! -name package.json ! -name bun.lock -print0 | xargs -0 rm -f

FROM ${BUN_IMAGE} AS web
WORKDIR /app
COPY --from=manifests /src ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run --cwd apps/web build

FROM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY --from=manifests /src ./
RUN bun install --frozen-lockfile --production

FROM ${BUN_IMAGE}
# ping for uptime checks, ssh for reading nginx config on another host.
RUN apt-get update \
  && apt-get install -y --no-install-recommends iputils-ping openssh-client \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data /config /app/data \
  && chown bun:bun /data /app/data
WORKDIR /app
COPY --from=deps /app ./
COPY packages ./packages
COPY apps/server ./apps/server
COPY --from=web /app/apps/web/dist ./apps/web/dist
ENV NODE_ENV=production \
  KEEPWATCH_CONFIG=/config/keepwatch.yaml
USER bun
VOLUME ["/data"]
EXPOSE 8762
# /api/health needs a session once owner login is on, so the health check only opens a TCP connection.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "const s = await Bun.connect({ hostname: '127.0.0.1', port: 8762, socket: { data() {} } }); s.end();"]
CMD ["bun", "apps/server/src/index.ts"]
