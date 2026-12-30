import { useEffect, useState } from 'react';
import type { UsageSummary } from '@shared/ipc-types';
import type { ModelInfo } from '@shared/models';
import { formatUsd } from '@shared/prices';
import { Group, Segmented } from './ui';

const k = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));

export function UsageSection({ models }: { models: ModelInfo[] }) {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [u, setU] = useState<UsageSummary | null>(null);
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('usage:summary', Number(days)).then((r) => alive && setU(r));
    return () => {
      alive = false;
    };
  }, [days]);
  const label = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  const peak = Math.max(0.0001, ...(u?.byDay.map((d) => d.cost) ?? [0]));
  return (
    <>
      <Group
        title="Spend"
        desc="An estimate from token counts and Bedrock list prices. Your AWS bill is the final word."
        actions={
          <Segmented
            label="Period"
            value={days}
            options={[
              { value: '7', label: '7 days' },
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
            ]}
            onChange={setDays}
          />
        }
      >
        <div className="usage-total">
          <span className="usage-big">{u ? formatUsd(u.total) : '…'}</span>
          <span className="set-desc">
            in the last {days} days{u?.unpriced ? ` · ${u.unpriced} answers from models without a price are not counted` : ''}
          </span>
        </div>
        <div className="usage-bars" role="img" aria-label="Spend per day">
          {u?.byDay.map((d) => (
            <span key={d.day} className="usage-bar" title={`${d.day}: ${formatUsd(d.cost)} · ${d.messages} answers`}>
              <span style={{ height: `${Math.max(d.cost > 0 ? 4 : 0, (d.cost / peak) * 100)}%` }} />
            </span>
          ))}
        </div>
      </Group>
      <Group title="By model">
        {u && !u.byModel.length && <p className="set-empty">No answers in this period.</p>}
        {u && u.byModel.length > 0 && (
          <table className="usage-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Answers</th>
                <th>Tokens in</th>
                <th>Tokens out</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {u.byModel.map((m) => (
                <tr key={m.modelId}>
                  <td>{label(m.modelId)}</td>
                  <td>{m.messages}</td>
                  <td>{k(m.inputTokens)}</td>
                  <td>{k(m.outputTokens)}</td>
                  <td>{m.cost === null ? '—' : formatUsd(m.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Group>
    </>
  );
}
