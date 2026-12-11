import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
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
  const server = createMcp(watch);
  const transport = new StdioServerTransport();
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= watch.close();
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
