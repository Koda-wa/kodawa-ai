import type { UsageSummary } from '@shared/ipc-types';
import { costOf } from '@shared/prices';
import { database } from './db';

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Tokens and estimated spend of the last `days` days, by model and by day (local dates). */
export function usageSummary(days: number): UsageSummary {
  const span = Math.min(365, Math.max(1, Math.round(days) || 30));
  const now = new Date();
  // Build each day from its parts: a day with a clock change is not 24 hours long, and midnight may not exist.
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (span - 1));
  const since = first.getTime();
  const rows = database()
    .prepare(
      `SELECT model_id, created_at, COALESCE(input_tokens, 0) AS i, COALESCE(output_tokens, 0) AS o,
              COALESCE(cache_read_tokens, 0) AS cr, COALESCE(cache_write_tokens, 0) AS cw
       FROM messages WHERE role = 'assistant' AND created_at >= ? AND COALESCE(output_tokens, 0) > 0`,
    )
    .all(since) as Array<{ model_id: string | null; created_at: number; i: number; o: number; cr: number; cw: number }>;
  const byModel = new Map<string, UsageSummary['byModel'][number]>();
  const byDay = new Map<string, { cost: number; messages: number }>();
  for (let i = 0; i < span; i++) {
    byDay.set(dayKey(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i).getTime()), { cost: 0, messages: 0 });
  }
  let total = 0;
  let unpriced = 0;
  for (const r of rows) {
    const id = r.model_id ?? 'unknown';
    const cost = costOf(id, r.i, r.o, r.cr, r.cw);
    // A model without a price keeps cost null; it is counted apart from the total.
    const m = byModel.get(id) ?? { modelId: id, messages: 0, inputTokens: 0, outputTokens: 0, cost: null };
    m.messages++;
    m.inputTokens += r.i + r.cr + r.cw;
    m.outputTokens += r.o;
    if (cost === null) unpriced++;
    else m.cost = (m.cost ?? 0) + cost;
    byModel.set(id, m);
    const d = byDay.get(dayKey(r.created_at));
    if (d) {
      d.messages++;
      d.cost += cost ?? 0;
    }
    total += cost ?? 0;
  }
  return {
    days: span,
    total,
    unpriced,
    byModel: [...byModel.values()].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.messages - a.messages),
    byDay: [...byDay.entries()].map(([day, v]) => ({ day, ...v })),
  };
}
