import { createApi } from './api';
import { loadConfig } from './config';
import { Keepwatch } from './store/snapshot';

async function main() {
  const config = await loadConfig();
  const watch = new Keepwatch(config);
  const api = createApi(watch);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: config.server.port,
    idleTimeout: 0,
    fetch: api.fetch,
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
