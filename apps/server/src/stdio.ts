import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Assistant } from './assistant';
import { loadConfig } from './config';
import { createMcp } from './mcp';
import { Keepwatch } from './store/snapshot';

async function main() {
  const config = await loadConfig();
  if (!config.mcp.enabled) {
    console.error('Keepwatch MCP is disabled');
    process.exitCode = 1;
    return;
  }
  const watch = new Keepwatch(config);
  // Same assistant.db as the web server (WAL), so the owner's switches and the call log are shared.
  const dataDir = config.mode === 'demo' ? join(config.server.data_dir, 'demo') : config.server.data_dir;
  const assistant = new Assistant(config, { dataDir });
  const server = createMcp(watch, { assistant, client: 'stdio' });
  const transport = new StdioServerTransport();
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= watch.close().finally(() => assistant.close());
    return closing;
  };
  // Stdio uses stdout for MCP messages. Diagnostics always go to stderr.
  const stop = async () => {
    await server.close();
    await close();
  };
  process.stdin.once('end', () => {
    void stop();
  });
  process.once('SIGINT', () => {
    void stop();
  });
  process.once('SIGTERM', () => {
    void stop();
  });
  try {
    await server.connect(transport);
    watch.start();
  } catch (error) {
    await close();
    throw error;
  }
}

await main().catch(() => {
  console.error('Could not start Keepwatch MCP');
  process.exitCode = 1;
});
