import { createApi } from './api';
import { loadConfig } from './config';
import { Keepwatch } from './store/snapshot';

async function main() {
  const config = await loadConfig();
  const watch = new Keepwatch(config);
  const api = createApi(watch);
  const server = Bun.serve({
    hostname: config.server.host,
    port: config.server.port,
    // Closes connections that stall: above the 15 s SSE heartbeat on /api/events, so live streams stay open.
    idleTimeout: 60,
    fetch: (request, server) => api.fetch(request, { clientIp: server.requestIP(request)?.address }),
  });
  watch.start();
  console.log(`Keepwatch (${config.mode}) listening at ${server.url.origin}`);

  const stop = async () => {
    await server.stop(true);
    await watch.close();
  };
  process.once('SIGINT', () => {
    void stop();
  });
  process.once('SIGTERM', () => {
    void stop();
  });
}

await main().catch((error: unknown) => {
  const message =
    error instanceof Error && /^(?:Invalid Keepwatch|Cannot read Keepwatch)/.test(error.message)
      ? error.message
      : 'Could not start Keepwatch';
  console.error(message);
  process.exitCode = 1;
});
