import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApi } from '../src/api';
import { parseConfig } from '../src/config';
import { createMcp } from '../src/mcp';
import { Keepwatch } from '../src/store/snapshot';

test('exposes the MCP tools with honest annotations and calls hosts.get', async () => {
  const watch = new Keepwatch(parseConfig(''), { memory: true });
  const server = createMcp(watch);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);
    await client.connect(ct);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual([
      'actions.list',
      'actions.plan',
      'actions.request',
      'apps.search',
      'backups.list',
      'collectors.status',
      'findings.drifts',
      'findings.list',
      'hosts.get',
      'hosts.list',
      'metrics.query',
      'monitors.list',
      'notes.add',
      'vm.snapshot',
      'vm.start',
      'vm.stop',
    ]);
    const hints = Object.fromEntries(
      tools.map(({ name, annotations }) => [name, [annotations?.readOnlyHint, annotations?.destructiveHint]]),
    );
    for (const name of ['hosts.list', 'hosts.get', 'metrics.query', 'actions.list', 'actions.plan']) {
      expect(hints[name]).toEqual([true, false]);
    }
    expect(hints['notes.add']).toEqual([false, false]);
    expect(hints['vm.start']).toEqual([false, false]);
    expect(hints['vm.snapshot']).toEqual([false, false]);
    expect(hints['vm.stop']).toEqual([false, true]);
    expect(hints['actions.request']).toEqual([false, true]);
    const host = watch.read().hosts.find(({ kind }) => kind === 'hypervisor');
    if (!host) throw new Error('Missing synthetic hypervisor');
    const result = await client.callTool({ name: 'hosts.get', arguments: { id: host.id } });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(watch.host(host.id)) }]);
    const metric = await client.callTool({
      name: 'metrics.query',
      arguments: {
        hostId: host.id,
        metric: 'cpu',
        resolution: 'hour',
        samples: 2,
      },
    });
    expect(metric.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          stepSeconds: 3600,
          values: host.cpu24h?.values.slice(-2),
        }),
      },
    ]);
  } finally {
    await client.close();
    await server.close();
    await watch.close();
  }
});

test('serves MCP via streamable HTTP at the configured path', async () => {
  const watch = new Keepwatch(parseConfig('mcp: {http_path: /tools}'), { memory: true });
  const api = createApi(watch);
  try {
    const request = () => ({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'hosts.list', arguments: {} },
      }),
    });
    expect((await api.request('/mcp', request())).status).toBe(404);
    const response = await api.request('/tools', request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: JSON.stringify(watch.read().hosts) }] },
    });
  } finally {
    await watch.close();
  }
});
