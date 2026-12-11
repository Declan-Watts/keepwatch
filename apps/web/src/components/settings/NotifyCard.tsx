import type { Severity } from '@keepwatch/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchJson, isBrowserDemo, withFallback } from '../../api/client';
import { formatTimeAgo } from '../../lib/format';
import { Icon } from '../Icon';
import { StatusIcon } from '../Ring';

// Mirrors NotifyView / NotifyResult in apps/server/src/notify; the lead moves them to @keepwatch/shared.
type ChannelKind = 'ntfy' | 'discord' | 'webhook';
interface ChannelResult {
  kind: ChannelKind;
  host?: string;
  ok: boolean;
  error?: string;
}
interface NotifyResult {
  at: string;
  test: boolean;
  ok: boolean;
  channels: ChannelResult[];
}
interface NotifyView {
  enabled: boolean;
  minSeverity: Severity;
  approvals: boolean;
  resolved: boolean;
  quietHours?: string;
  channels: { kind: ChannelKind; host?: string }[];
  last?: NotifyResult;
}

const KEY = ['notify'] as const;
const LABEL: Record<ChannelKind, string> = { ntfy: 'ntfy', discord: 'Discord', webhook: 'Webhook' };
const demoView: NotifyView = {
  enabled: true,
  minSeverity: 'warn',
  approvals: true,
  resolved: false,
  quietHours: '22:00-07:00',
  channels: [{ kind: 'ntfy', host: 'ntfy.example.test' }, { kind: 'discord' }],
};

const notifyApi = {
  view: () =>
    withFallback(
      () => fetchJson<NotifyView>('/api/notify'),
      () => demoView,
    ),
  test: (): Promise<NotifyResult> =>
    isBrowserDemo()
      ? Promise.resolve({
          at: new Date().toISOString(),
          test: true,
          ok: true,
          channels: demoView.channels.map((channel) => ({ ...channel, ok: true })),
        })
      : fetchJson<NotifyResult>('/api/notify/test', { method: 'POST' }),
};

function lastLine(last: NotifyResult) {
  if (last.ok) return `${last.test ? 'Test sent' : 'Sent'} ${formatTimeAgo(last.at)}`;
  if (!last.channels.length) return 'No channels';
  const failed = last.channels.find(({ ok }) => !ok);
  return failed ? `${LABEL[failed.kind]}: ${failed.error ?? 'failed'}` : 'Failed';
}

/** Settings card: where notifications go (kind + host only) and a "Send test" button. */
export function NotifyCard() {
  const client = useQueryClient();
  const { data: view, isError } = useQuery({ queryKey: KEY, queryFn: notifyApi.view, staleTime: 30_000 });
  const test = useMutation({
    mutationFn: notifyApi.test,
    onSuccess: (last) => client.setQueryData<NotifyView>(KEY, (old) => (old ? { ...old, last } : old)),
  });
  if (isError || !view) return null;
  const last = test.data ?? view.last;
  const rules = [`${view.minSeverity}+`, view.approvals && 'approvals', view.quietHours && `quiet ${view.quietHours}`];

  return (
    <div className="tile yaml notify-card">
      <span className="sl" style={{ justifyContent: 'space-between' }}>
        <span className="sl">
          <Icon name="bell" size={14} />
          Notifications
        </span>
        <span className={`chip ${view.enabled ? 't-ok' : ''}`}>{view.enabled ? 'On' : 'Off'}</span>
      </span>
      {view.channels.length ? (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
          {view.channels.map((channel, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two channels may share kind and host
            <li key={index} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
              <b>{LABEL[channel.kind]}</b>
              {channel.host && <small className="coll-sub">{channel.host}</small>}
            </li>
          ))}
        </ul>
      ) : (
        <small className="coll-sub">No channels in keepwatch.yaml</small>
      )}
      <small className="coll-sub">{rules.filter(Boolean).join(' · ')}</small>
      <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          className="btn soft"
          type="button"
          disabled={test.isPending || !view.channels.length}
          onClick={() => test.mutate()}
        >
          {test.isPending ? 'Sending…' : 'Send test'}
        </button>
        {test.isError ? (
          <small className="coll-sub">Could not send</small>
        ) : (
          last && (
            <small className="coll-sub" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <StatusIcon tone={last.ok ? 'ok' : 'crit'} size={11} />
              {lastLine(last)}
            </small>
          )
        )}
      </span>
    </div>
  );
}
