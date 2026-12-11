import type { App, AppSuggestion, BackupsView, HostDetail, Monitor, ServiceSummary } from '@keepwatch/shared';
import type { CheckSample, MetricSample } from '../store/db';

export interface Discovery extends AppSuggestion {
  upstream?: string;
}

export interface CheckResult extends Monitor {
  appId?: string;
  certDays?: number;
}

export interface Collection {
  hosts?: HostDetail[];
  services?: ServiceSummary[];
  suggestions?: Discovery[];
  checks?: CheckResult[];
  backups?: BackupsView;
  metrics?: MetricSample[];
  hourly?: MetricSample[];
  checkSamples?: CheckSample[];
  warning?: string;
  items?: string;
}

export interface CollectorContext {
  now: Date;
  signal: AbortSignal;
  hosts(): HostDetail[];
  apps(): App[];
}

export interface Collector {
  id: string;
  name: string;
  kind: string;
  intervalSeconds: number;
  run(ctx: CollectorContext): Promise<Collection>;
}

/** Safe status text that deliberately does not include response bodies, paths or credentials. */
export class CollectorError extends Error {}
