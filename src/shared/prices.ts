import table from './bedrock-prices.json';
import { KODAVA_LOCAL_ID, prettyLabel } from './models';

/** Bedrock on-demand prices for the account's region, from the AWS Price List (see bedrock-prices.json). */
export const PRICE_SOURCE = `${table.source}, ${table.region}, ${table.fetched}`;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]/g, '');
const PRICES = new Map(Object.entries(table.prices).map(([k, v]) => [norm(k), v as { in: number; out: number }]));
/** Exact Bedrock IDs of models served from other regions (Mumbai, US East). */
const BY_ID = new Map(Object.entries(table.byId ?? {}).map(([k, v]) => [k, { in: v.in, out: v.out }]));

/** USD per 1M input/output tokens, 0 for local or imported chats, null when unknown. */
export function priceFor(modelId: string | null): { in: number; out: number } | null {
  if (!modelId) return null;
  // The local model, imported chats and agent apps on the user's own account cost no Bedrock credits.
  if (modelId === KODAVA_LOCAL_ID || modelId.startsWith('imported:') || modelId.startsWith('agent:')) return { in: 0, out: 0 };
  return BY_ID.get(modelId) ?? PRICES.get(norm(prettyLabel(modelId))) ?? null;
}

/** Estimated USD cost of one answer, or null when the model's price is unknown. */
/** Cache writes cost a bit more than plain input and reads far less (Bedrock list pricing for prompt caching). */
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;

export function costOf(
  modelId: string | null,
  inputTokens: number | null,
  outputTokens: number | null,
  cacheReadTokens: number | null = 0,
  cacheWriteTokens: number | null = 0,
): number | null {
  const p = priceFor(modelId);
  if (!p) return null;
  const input = (inputTokens ?? 0) + (cacheWriteTokens ?? 0) * CACHE_WRITE + (cacheReadTokens ?? 0) * CACHE_READ;
  return (input * p.in + (outputTokens ?? 0) * p.out) / 1_000_000;
}

export function formatUsd(v: number): string {
  if (v === 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}
