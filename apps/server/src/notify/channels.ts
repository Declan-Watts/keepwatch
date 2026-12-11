/**
 * One message, three channel formats. Every send has a 10 s timeout, and errors are reduced to a short code
 * ("HTTP 403", "Timed out") so no URL, topic, token or webhook ever reaches a log or the API.
 */
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Severity } from '@keepwatch/shared';
import type { NotifyChannel } from './config';

export type MessageType = 'finding' | 'resolved' | 'approval' | 'digest' | 'summary' | 'test';

export interface Message {
  type: MessageType;
  severity: Severity;
  /** ≤ 8 words. */
  title: string;
  /** 1–3 evidence lines. */
  basedOn: string[];
  link?: string;
  at: string;
}

export interface ChannelResult {
  kind: NotifyChannel['kind'];
  host?: string;
  ok: boolean;
  error?: string;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const SIGNATURE_HEADER = 'X-Keepwatch-Signature';
const TIMEOUT_MS = 10_000;
const PRIORITY: Record<Severity, number> = { crit: 5, warn: 4, info: 3 };
const COLOR: Record<Severity, number> = { crit: 0xd64545, warn: 0xe0a030, info: 0x4a90d9 };
const TAG: Record<Severity, string> = { crit: 'rotating_light', warn: 'warning', info: 'information_source' };

class ChannelError extends Error {}

/** What the UI may show about a channel: kind and host, never a path, topic or secret. */
export function channelHost(channel: NotifyChannel): string | undefined {
  return channel.kind === 'discord' ? undefined : new URL(channel.url).host;
}

async function secret(file: string) {
  try {
    const value = (await readFile(file, 'utf8')).trim();
    if (value) return value;
  } catch {}
  throw new ChannelError('Secret file unreadable');
}

function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

/** The request for one channel. Exported for tests. */
export async function request(channel: NotifyChannel, message: Message): Promise<[string, RequestInit]> {
  const text = message.basedOn.join('\n') || message.title;
  if (channel.kind === 'ntfy') {
    const token = channel.token_file ? await secret(channel.token_file) : undefined;
    const tags = [message.type === 'resolved' ? 'white_check_mark' : TAG[message.severity], 'keepwatch'];
    return [
      `${channel.url.replace(/\/+$/, '')}/`,
      json(
        {
          topic: channel.topic,
          title: message.title,
          message: text,
          priority: message.type === 'resolved' ? 3 : PRIORITY[message.severity],
          tags,
          ...(message.link ? { click: message.link } : {}),
        },
        token ? { Authorization: `Bearer ${token}` } : {},
      ),
    ];
  }
  if (channel.kind === 'discord') {
    const url = URL.parse(await secret(channel.webhook_file));
    if (url?.protocol !== 'https:') throw new ChannelError('Webhook file is not an https URL');
    const embed = {
      title: message.title,
      description: text,
      color: message.type === 'resolved' ? 0x3fa45b : COLOR[message.severity],
      timestamp: message.at,
      ...(message.link ? { url: message.link } : {}),
    };
    return [url.href, json({ embeds: [embed], allowed_mentions: { parse: [] } })];
  }
  const body = JSON.stringify({
    type: message.type,
    severity: message.severity,
    title: message.title,
    basedOn: message.basedOn,
    link: message.link ?? null,
    at: message.at,
  });
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (channel.secret_file) {
    const key = await secret(channel.secret_file);
    headers[SIGNATURE_HEADER] = `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
  }
  return [channel.url, { method: 'POST', headers, body }];
}

export async function send(channel: NotifyChannel, message: Message, fetch: Fetch): Promise<ChannelResult> {
  const result = { kind: channel.kind, host: channelHost(channel) };
  try {
    const [url, init] = await request(channel, message);
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await response.body?.cancel();
    return response.ok ? { ...result, ok: true } : { ...result, ok: false, error: `HTTP ${response.status}` };
  } catch (error) {
    if (error instanceof ChannelError) return { ...result, ok: false, error: error.message };
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    return { ...result, ok: false, error: timedOut ? 'Timed out' : 'Network error' };
  }
}
