import { costOf } from '@shared/prices';
import type { Usage } from './loop';

/** Default spending limit for one answer, helpers included, in US dollars. */
export const DEFAULT_SPEND_LIMIT_USD = 1000;
/** Used when a model's price is unknown, so the limit still holds (Opus-class list prices per 1M tokens). */
const FALLBACK_PRICE = { in: 15, out: 75 };

/** The limit from the `spendLimitUsd` setting when it is a positive number, else the default. */
export function spendLimitFrom(setting: string | null): number {
  const v = Number(setting ?? '');
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_SPEND_LIMIT_USD;
}

/** Estimated cost of one model call. An unknown price counts at the fallback rate instead of zero. */
export function callCost(modelId: string, d: Usage): number {
  const known = costOf(modelId, d.inputTokens, d.outputTokens, d.cacheReadTokens, d.cacheWriteTokens);
  if (known !== null) return known;
  const input = d.inputTokens + d.cacheWriteTokens * 1.25 + d.cacheReadTokens * 0.1;
  return (input * FALLBACK_PRICE.in + d.outputTokens * FALLBACK_PRICE.out) / 1_000_000;
}
