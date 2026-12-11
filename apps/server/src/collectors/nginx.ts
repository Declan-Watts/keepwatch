import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { stableKey } from '../apps';
import type { Config } from '../config';
import { type NetworkFacts, type ProxyVhost, splitHostPort } from '../network';
import { type Collector, CollectorError, type Discovery } from './types';

type NginxConfig = Extract<Config['collectors']['nginx'], { enabled: true }>;

interface ServerBlock {
  names: string[];
  listeners: string[][];
  backends: string[];
  login: boolean;
}

/** A hostname the proxy serves, before the proxy itself is known. */
export type NginxVhost = Omit<ProxyVhost, 'proxy'>;

/** Directives that put a login in front of a server block: basic auth, auth_request or a known auth proxy. */
const AUTH_PROXY = /authelia|authentik|oauth2[-_]?proxy|vouch|pomerium|keycloak|tinyauth|zitadel/i;

function requiresLogin(name: string | undefined, args: string[]) {
  if (name === 'auth_basic') return args[0] !== 'off';
  if (name === 'auth_request' || name === 'auth_jwt') return args[0] !== 'off';
  return [name, ...args].some((token) => token && AUTH_PROXY.test(token));
}

function unquote(token: string) {
  return token.replace(/^(['"])(.*)\1$/s, '$2').replace(/\\(.)/g, '$1');
}

export function parseNginx(source: string): Discovery[] {
  return parseNginxConfig(source).suggestions;
}

/** App suggestions plus, per hostname, the proxied upstream and whether a login guards it. */
export function parseNginxConfig(source: string): { suggestions: Discovery[]; vhosts: NginxVhost[] } {
  // Quoted strings, comments and nginx variables can contain structural characters.
  const tokens =
    source.match(/#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[;{}]|(?:\$\{[^}]+\}|\\.|[^\s#{};'"])+/g) ?? [];
  const servers: ServerBlock[] = [];
  const upstreams = new Map<string, string[]>();
  let upstream: string[] | undefined;
  let upstreamDepth = 0;
  const stack: string[] = [];
  const locations: string[] = [];
  let block: ServerBlock | undefined;
  let serverDepth = 0;
  let directive: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('#')) continue;
    const [name, ...args] = directive;
    if (token === '{') {
      stack.push(name ?? '');
      if (name === 'location') locations.push(args.at(-1) ?? '');
      if (name === 'upstream' && args[0] && !block) {
        upstream = [];
        upstreams.set(args[0].toLowerCase(), upstream);
        upstreamDepth = stack.length;
      }
      if (name === 'server' && !block && !upstream) {
        block = { names: [], listeners: [], backends: [], login: false };
        serverDepth = stack.length;
      } else if (block && requiresLogin(name, args)) {
        // A `location /authelia { … }` inside the server block.
        block.login = true;
      }
    } else if (token === '}') {
      if (block && stack.length === serverDepth) {
        servers.push(block);
        block = undefined;
      }
      if (upstream && stack.length === upstreamDepth) upstream = undefined;
      if (stack.pop() === 'location') locations.pop();
    } else if (token === ';') {
      if (block && stack.length === serverDepth && name === 'server_name') block.names.push(...args);
      if (block && stack.length === serverDepth && name === 'listen') block.listeners.push(args);
      if (upstream && stack.length === upstreamDepth && name === 'server' && args[0] && !args.includes('backup')) {
        upstream.push(args[0]);
      }
      // The site's own upstream is the one serving `location /` (others may be an auth endpoint).
      if (block && name === 'proxy_pass' && args[0]) {
        if (locations.at(-1) === '/') block.backends.unshift(args[0]);
        else block.backends.push(args[0]);
      }
      // `include snippets/authentik.conf;` counts as well as auth_basic and auth_request.
      if (block && requiresLogin(name, args)) block.login = true;
    } else {
      directive.push(unquote(token));
      continue;
    }
    directive = [];
  }

  const discovered = new Map<string, Discovery>();
  const vhosts = new Map<string, NginxVhost>();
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
        if (backend) {
          const host = backend.host.includes(':') ? `[${backend.host}]` : backend.host;
          vhosts.set(name, { host: name, upstream: `${host}:${backend.port}`, login: server.login, port });
        } else vhosts.delete(name);
      }
    }
  }
  return { suggestions: [...discovered.values()], vhosts: [...vhosts.values()] };
}

const LOOPBACK = /^(?:localhost|127\.\d+\.\d+\.\d+|::1)$/i;

/** Network facts for the proxy at `proxy` (a host ref): its hostnames and an edge to each upstream host. */
export function nginxNetwork(vhosts: NginxVhost[], proxy: string): NetworkFacts {
  const upstreamHost = (upstream: string) => {
    const { host, port } = splitHostPort(upstream);
    return { host: LOOPBACK.test(host) ? proxy : host, port };
  };
  return {
    vhosts: vhosts.map((v) => ({ ...v, proxy })),
    edges: vhosts.flatMap((v) => {
      const { host, port } = upstreamHost(v.upstream);
      if (host === proxy) return [];
      return [{ id: `nginx:${v.host}`, from: proxy, to: host, ports: String(port ?? ''), allowed: true, via: 'LAN' }];
    }),
  };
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
      const { suggestions, vhosts } = parseNginxConfig(source);
      const proxy = config.host ?? config.ssh?.host;
      const network = proxy ? nginxNetwork(vhosts, proxy) : undefined;
      return { suggestions, network, items: `${suggestions.length} proxy hosts` };
    },
  };
}
