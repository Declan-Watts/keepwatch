import { z } from 'zod';

const host = z
  .object({
    host_id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
    /** Only a configured SSH destination can ever become a command target. */
    ssh: z
      .string()
      .regex(/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.:-]*$/)
      .max(255)
      .optional(),
    docker: z.union([z.boolean(), z.literal('socket')]).default(true),
    app_roots: z
      .array(
        z
          .string()
          .regex(/^\/[^\0\r\n]+$/)
          .max(1024),
      )
      .max(16)
      .optional(),
    apps: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(80),
            path: z
              .string()
              .regex(/^\/[^\0\r\n]+$/)
              .max(1024),
          })
          .strict(),
      )
      .max(32)
      .default([])
      .refine((apps) => new Set(apps.map((a) => a.name)).size === apps.length),
  })
  .strict()
  .refine((h) => !h.ssh || !h.app_roots?.length, { path: ['app_roots'] });

export const securitySchema = z
  .object({
    enabled: z.boolean().default(false),
    hosts: z.array(host).max(32).default([]),
  })
  .strict()
  .refine(({ enabled, hosts }) => !enabled || hosts.length > 0, { path: ['hosts'] })
  .refine(
    ({ hosts }) =>
      new Set(hosts.map((h) => h.host_id)).size === hosts.length &&
      new Set(hosts.map((h) => h.ssh)).size === hosts.length,
    { path: ['hosts'] },
  );

export type ScanHost = z.infer<typeof host>;
