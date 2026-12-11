import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { stableKey } from '../apps';
import type { Config } from '../config';
import { type Collector, CollectorError, type Discovery } from './types';

type NginxConfig = Extract<Config['collectors']['nginx'], { enabled: true }>;

interface ServerBlock {
  names: string[];
  listeners: string[][];
  backends: string[];
}

function unquote(token: string) {
  return token.replace(/^(['"])(.*)\1$/s, '$2').replace(/\\(.)/g, '$1');
}

export function parseNginx(source: string): Discovery[] {
  // Quoted strings, comments and nginx variables can contain structural characters.
  const tokens =
    source.match(/#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[;{}]|(?:\$\{[^}]+\}|\\.|[^\s#{};'"])+/g) ?? [];
  const servers: ServerBlock[] = [];
  const upstreams = new Map<string, string[]>();
  let upstream: string[] | undefined;
  let upstreamDepth = 0;
  const stack: string[] = [];
  let block: ServerBlock | undefined;
  let serverDepth = 0;
  let directive: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('#')) continue;
    const [name, ...args] = directive;
    if (token === '{') {
      stack.push(name ?? '');
      if (name === 'upstream' && args[0] && !block) {
        upstream = [];
        upstreams.set(args[0].toLowerCase(), upstream);
        upstreamDepth = stack.length;
      }
      if (name === 'server' && !block && !upstream) {
        block = { names: [], listeners: [], backends: [] };
        serverDepth = stack.length;
      }
    } else if (token === '}') {
      if (block && stack.length === serverDepth) {
        servers.push(block);
        block = undefined;
      }
      if (upstream && stack.length === upstreamDepth) upstream = undefined;
      stack.pop();
    } else if (token === ';') {
      if (block && stack.length === serverDepth && name === 'server_name') block.names.push(...args);
      if (block && stack.length === serverDepth && name === 'listen') block.listeners.push(args);
      if (upstream && stack.length === upstreamDepth && name === 'server' && args[0] && !args.includes('backup')) {
        upstream.push(args[0]);
      }
      if (block && name === 'proxy_pass' && args[0]) block.backends.push(args[0]);
    } else {
      directive.push(unquote(token));
      continue;
    }
    directive = [];
  }

  const discovered = new Map<string, Discovery>();
  for (const server of servers) {
    const route = parseBackend(server.backends[0]);
    const upstream = route && upstreams.get(route.host);
    const upstreamAddress = upstream?.length === 1 ? upstream[0] : undefined;
    const backend = upstreamAddress ? parseBackend(`http://${upstreamAddress}`) : upstream ? undefined : route;
    const listener =
      server.listeners.find(([address, ...options]) => options.includes('ssl') || /(^|:)443$/.test(address ?? '')) ??
      server.listeners[0];
    const port = Number(/(?:^|:)(\d+)$/.exec(listener?.[0] ?? '')?.[1] ?? 80);
    if (port <= 0 || port > 65535) continue;
    const secure = listener?.includes('ssl') || port === 443;
    for (const raw of server.names) {
      if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(raw))
        continue;
      const name = raw.toLowerCase();
      const url = `${secure ? 'https' : 'http'}://${name}${port === (secure ? 443 : 80) ? '' : `:${port}`}`;
      const suggestion: Discovery = {
        id: `nginx-${stableKey(name)}`,
        name,
        url,
        port: backend?.port ?? port,
        upstream: backend?.host,
        source: 'nginx',
        why: server.backends.length ? 'Reverse proxy host' : 'nginx server name',
      };
      const previous = discovered.get(name);
      if (
        !previous ||
        (secure && previous.url?.startsWith('http:')) ||
        (suggestion.upstream && !previous.upstream && secure === previous.url?.startsWith('https:'))
      ) {
        discovered.set(name, suggestion);
      }
    }
  }
  return [...discovered.values()];
}

function parseBackend(value: string | undefined) {
  if (!value || value.includes('$') || /^https?:\/\/unix:/.test(value)) return;
  const parsed = URL.parse(value);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return;
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
  };
}

async function localConfigs(directory: string) {
  const files = (await readdir(directory)).filter((name) => !name.startsWith('.')).sort();
  const sources: string[] = [];
  for (const file of files) {
    const path = join(directory, file);
    if ((await stat(path)).isFile()) sources.push(await readFile(path, 'utf8'));
  }
  return sources.join('\n');
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function sshConfigs(config: NonNullable<NginxConfig['ssh']>, signal: AbortSignal) {
  if (!Bun.which('ssh')) throw new CollectorError('SSH is unavailable');
  const command = config.paths
    .map((value) => {
      const path = quote(value);
      return `if [ -d ${path} ]; then
      for f in ${path}/*; do
        if [ -f "$f" ]; then cat -- "$f" || exit 1; printf '\\n'; fi
      done
    else
      cat -- ${path} || exit 1; printf '\\n'
    fi`;
    })
    .join('\n');
  const proc = Bun.spawn(
    [
      'ssh',
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=5',
      '-o',
      'StrictHostKeyChecking=yes',
      '--',
      config.user ? `${config.user}@${config.host}` : config.host,
      command,
    ],
    { stdout: 'pipe', stderr: 'ignore', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
  );
  const output = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new CollectorError('Could not read nginx configuration over SSH');
  return output;
}

export function nginxCollector(config: NginxConfig): Collector {
  return {
    id: 'nginx',
    name: 'nginx',
    kind: 'nginx',
    intervalSeconds: config.interval,
    async run({ signal }) {
      const source = config.ssh ? await sshConfigs(config.ssh, signal) : await localConfigs(config.conf_dir ?? '');
      const suggestions = parseNginx(source);
      return { suggestions, items: `${suggestions.length} proxy hosts` };
    },
  };
}
