import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import metadata from '../package.json';
import type { Keepwatch } from './store/snapshot';

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const id = z.string().min(1).max(200);
const none = z.object({}).strict();
const result = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

export function createMcp(watch: Keepwatch) {
  const server = new McpServer({ name: 'keepwatch', version: metadata.version });

  server.registerTool(
    'hosts.list',
    {
      description: 'List hosts and virtual guests with their current status.',
      inputSchema: none,
      annotations: readOnly,
    },
    () => result(watch.read().hosts),
  );

  server.registerTool(
    'hosts.get',
    {
      description: 'Get one host, including storage, pending changes and history.',
      inputSchema: z.object({ id }),
      annotations: readOnly,
    },
    ({ id }) => {
      const host = watch.host(id);
      return host ? result(host) : { content: [{ type: 'text', text: 'Host not found' }], isError: true };
    },
  );

  server.registerTool(
    'metrics.query',
    {
      description: 'Read recent samples for a host (cpu, memoryPct, diskPct), a monitor (latencyMs), or lab (hostsUp).',
      inputSchema: z
        .object({
          hostId: id,
          metric: z.enum(['cpu', 'memoryPct', 'diskPct', 'latencyMs', 'hostsUp']),
          resolution: z.enum(['minute', 'hour', 'day']).default('hour'),
          samples: z.number().int().min(1).max(2880).default(24),
        })
        .refine(
          ({ resolution, samples }) => samples <= (resolution === 'day' ? 730 : resolution === 'hour' ? 2160 : 2880),
        ),
      annotations: readOnly,
    },
    ({ hostId, metric, resolution, samples }) => {
      const steps = { minute: 60, hour: 3600, day: 86400 } as const;
      return result(watch.metrics(hostId, metric, steps[resolution], samples));
    },
  );

  server.registerTool(
    'apps.search',
    {
      description: 'Search launcher apps by name, group, host, port or URL.',
      inputSchema: z.object({ query: z.string().trim().max(200).default('') }),
      annotations: readOnly,
    },
    ({ query }) => {
      const term = query.toLowerCase();
      const snapshot = watch.read();
      return result(
        snapshot.apps.apps.filter((app) =>
          [
            app.name,
            app.group,
            app.hostId,
            snapshot.hosts.find(({ id }) => id === app.hostId)?.name,
            app.port?.toString(),
            ...app.urls.map(({ url }) => url),
          ].some((value) => value?.toLowerCase().includes(term)),
        ),
      );
    },
  );

  server.registerTool(
    'monitors.list',
    {
      description: 'List uptime monitors and recent drifts.',
      inputSchema: none,
      annotations: readOnly,
    },
    () => result(watch.read().monitors),
  );

  server.registerTool(
    'backups.list',
    {
      description: 'List backup coverage, recent job runs and destinations.',
      inputSchema: none,
      annotations: readOnly,
    },
    () => result(watch.read().backups),
  );

  server.registerTool(
    'findings.list',
    {
      description: 'List current findings and their evidence.',
      inputSchema: z.object({ severity: z.enum(['info', 'warn', 'crit']).optional() }),
      annotations: readOnly,
    },
    ({ severity }) => result(watch.read().findings.filter((finding) => !severity || finding.severity === severity)),
  );

  server.registerTool(
    'collectors.status',
    {
      description: 'Report collector health and the last collection result.',
      inputSchema: none,
      annotations: readOnly,
    },
    () => result(watch.read().collectors),
  );

  return server;
}

export async function handleMcpHttp(watch: Keepwatch, request: Request) {
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  const server = createMcp(watch);
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
