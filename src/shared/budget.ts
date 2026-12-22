import type { Usage } from './types.ts';

/** What a token budget counts: input that was not read from the provider's cache, and output. Cached input is most of the total and costs a fraction. */
export const spent = (u: Usage | null | undefined) => (u ? u.input - u.cached + u.output : 0);
export const COUNTS = 'Counts new input and output, not input read from cache.';

/** Reads "200000", "200,000", "200k" or "1.5m". Undefined when it is not an amount. */
export function amount(text: string): number | undefined {
  const [, n, unit] = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim().replaceAll(',', '')) ?? [];
  const value = Math.round(Number(n) * { '': 1, k: 1e3, m: 1e6 }[unit?.toLowerCase() as '' | 'k' | 'm']);
  return value > 0 && Number.isSafeInteger(value) ? value : undefined;
}
