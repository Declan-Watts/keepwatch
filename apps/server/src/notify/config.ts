import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';

// config.ts imports this file, so these mirror its helpers instead of importing them (no import cycle).
const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
});
/** Secrets come from files only (never inline, never env), so they stay out of the YAML and the process listing. */
const secretFile = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith('env:'), { message: 'Expected a file path' })
  .transform((value) => (value === '~' || value.startsWith('~/') ? resolve(homedir(), value.slice(2)) : value));
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;

const channel = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ntfy'),
    /** ntfy server, for example https://ntfy.example.test. */
    url: httpUrl,
    topic: z.string().regex(/^[\w-]{1,64}$/),
    token_file: secretFile.optional(),
  }),
  /** The Discord webhook URL holds its token, so the whole URL lives in the file. */
  z.object({ kind: z.literal('discord'), webhook_file: secretFile }),
  z.object({ kind: z.literal('webhook'), url: httpUrl, secret_file: secretFile.optional() }),
]);

/** `notify` in keepwatch.yaml. Lead wiring: `notify: notifySchema.prefault({})` in config.ts. */
export const notifySchema = z.object({
  enabled: z.boolean().default(false),
  min_severity: z.enum(['info', 'warn', 'crit']).default('warn'),
  /** Tell the owner when an approval waits (assistant or schedule request). */
  approvals: z.boolean().default(true),
  /** Also tell when a finding clears. */
  resolved: z.boolean().default(false),
  /** `HH:MM-HH:MM` in the lab timezone. Holds non-crit messages and sends one digest afterwards. */
  quiet_hours: z
    .string()
    .refine((value) => {
      const [from, to] = value.split('-');
      return value.split('-').length === 2 && clock.test(from ?? '') && clock.test(to ?? '') && from !== to;
    })
    .optional(),
  channels: z.array(channel).max(10).default([]),
});

export type NotifyConfig = z.infer<typeof notifySchema>;
export type NotifyChannel = NotifyConfig['channels'][number];
