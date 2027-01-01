import { useEffect, useState } from 'react';
import { formatUsd } from '@shared/prices';

export interface Progress {
  startedAt: number;
  input: number;
  cached: number;
  output: number;
  usd: number;
  /** The run lost its internet connection and waits for it to come back. */
  offline?: boolean;
  /** When each output count arrived, for the speed. */
  samples: Array<{ t: number; out: number }>;
}

/** The meter state after one progress event; a new answer starts its samples over. */
export function nextProgress(prev: Progress | undefined, e: Omit<Progress, 'samples'>, t = Date.now()): Progress {
  const kept = prev && prev.startedAt === e.startedAt ? prev.samples : [];
  const last = kept[kept.length - 1];
  const samples = last && last.out === e.output ? kept : [...kept, { t, out: e.output }].slice(-120);
  return { ...e, samples };
}

/** 950, 12.4k, 1.2M */
export function compact(n: number): string {
  if (n < 1_000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}

/** 8s, 1m 05s, 1h 02m */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Tokens written per second over the last few seconds of samples. */
export function rate(samples: Array<{ t: number; out: number }>, now: number, windowMs = 6_000): number {
  const recent = samples.filter((s) => now - s.t <= windowMs);
  if (recent.length < 2) return 0;
  const first = recent[0]!;
  const last = recent[recent.length - 1]!;
  const dt = (last.t - first.t) / 1000;
  return dt > 0.5 ? Math.max(0, (last.out - first.out) / dt) : 0;
}

/** The running answer's meter, like a terminal agent's: time, tokens written and their speed, tokens read, cost. */
export function LiveMeter({ p }: { p: Progress }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const speed = rate(p.samples, now);
  return (
    <div className="live-meter" role="status" aria-live="off" aria-label="Answer progress">
      <span className={p.offline ? 'live-dot offline' : 'live-dot'} aria-hidden="true" />
      <span>{elapsed(now - p.startedAt)}</span>
      {p.offline && <span className="live-offline">No internet · waiting to continue</span>}
      <span title="Tokens written so far">↓ {compact(p.output)} tokens</span>
      {speed >= 1 && !p.offline && <span title="Tokens written per second">{Math.round(speed)}/s</span>}
      {p.input > 0 && (
        <span title="Tokens read so far">
          ↑ {compact(p.input)} in{p.cached > 0 ? ` (${compact(p.cached)} cached)` : ''}
        </span>
      )}
      {p.usd > 0 && <span title="Estimated cost so far">{formatUsd(p.usd)}</span>}
    </div>
  );
}
