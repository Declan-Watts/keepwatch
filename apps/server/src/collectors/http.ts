import { z } from 'zod';
import { CollectorError } from './types';

export const record = z.record(z.string(), z.unknown());
export const records = z.array(record);
export type RecordData = z.infer<typeof record>;
type FetchOptions = RequestInit & { tls?: { rejectUnauthorized: boolean } };
export type Fetch = (url: string, init?: FetchOptions) => Promise<Response>;
export const num = (value: unknown) => {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim() !== '')) return;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};
export const str = (value: unknown) => (typeof value === 'string' && value.length ? value : undefined);
export const obj = (value: unknown) => record.safeParse(value).data ?? {};
export const flag = (value: unknown) => value === true || value === 1 || value === '1';

export class SourceHttpError extends CollectorError {
  constructor(
    source: string,
    readonly code: number,
  ) {
    super(`${source} returned HTTP ${code}`);
  }
}

export async function sourceJson<T>(
  source: string,
  fetcher: Fetch,
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  init: FetchOptions = {},
): Promise<T> {
  try {
    const response = await fetcher(url, {
      ...init,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceHttpError(source, response.status);
    }
    const result = schema.safeParse(await response.json());
    if (result.success) return result.data;
  } catch (error) {
    if (error instanceof CollectorError) throw error;
    throw new CollectorError(`${source} request failed`);
  }
  throw new CollectorError(`${source} returned unexpected data`);
}

export async function batch<T, U>(rows: T[], limit: number, fn: (row: T) => Promise<U>): Promise<U[]> {
  const results: U[] = [];
  for (let i = 0; i < rows.length; i += limit) {
    const settled = await Promise.allSettled(rows.slice(i, i + limit).map(fn));
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
      results.push(result.value);
    }
  }
  return results;
}
