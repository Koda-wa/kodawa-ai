import { describe, expect, it } from 'vitest';
import { compact, elapsed, nextProgress, rate } from '../src/renderer/src/LiveMeter';
import { scaleKey, stepScale } from '../src/renderer/src/ui-prefs';

describe('the live meter', () => {
  it('writes numbers and times short', () => {
    expect(compact(950)).toBe('950');
    expect(compact(1_234)).toBe('1.2k');
    expect(compact(56_700)).toBe('57k');
    expect(compact(2_954_500)).toBe('2.95M');
    expect(elapsed(8_400)).toBe('8s');
    expect(elapsed(65_000)).toBe('1m 05s');
    expect(elapsed(3_725_000)).toBe('1h 02m');
  });

  it('measures speed over the last seconds and drops to zero when writing stops', () => {
    const samples = [
      { t: 0, out: 0 },
      { t: 2_000, out: 80 },
      { t: 4_000, out: 200 },
    ];
    expect(rate(samples, 4_000)).toBe(50);
    expect(rate(samples, 20_000)).toBe(0);
  });

  it('keeps samples for one answer and starts over for the next', () => {
    const a = nextProgress(undefined, { startedAt: 1, input: 10, cached: 0, output: 5, usd: 0 }, 100);
    const b = nextProgress(a, { startedAt: 1, input: 10, cached: 0, output: 9, usd: 0 }, 200);
    expect(b.samples).toEqual([
      { t: 100, out: 5 },
      { t: 200, out: 9 },
    ]);
    // Same count again: no new sample.
    expect(nextProgress(b, { startedAt: 1, input: 10, cached: 0, output: 9, usd: 0 }, 300).samples).toHaveLength(2);
    expect(nextProgress(b, { startedAt: 2, input: 0, cached: 0, output: 0, usd: 0 }, 400).samples).toEqual([{ t: 400, out: 0 }]);
  });
});

describe('app size', () => {
  it('steps through the sizes and resets with Ctrl+0', () => {
    expect(stepScale(100, 1)).toBe(110);
    expect(stepScale(100, -1)).toBe(90);
    expect(stepScale(175, 1)).toBe(175);
    expect(stepScale(67, -1)).toBe(67);
    expect(stepScale(125, 0)).toBe(100);
    expect(stepScale(103, 1)).toBe(110);
  });

  it('reads Ctrl+Plus, Ctrl+Minus and Ctrl+0', () => {
    const k = (key: string, code = '', extra = {}) => scaleKey({ ctrlKey: true, metaKey: false, altKey: false, key, code, ...extra });
    expect(k('=')).toBe(1);
    expect(k('+')).toBe(1);
    expect(k('-')).toBe(-1);
    expect(k('0')).toBe(0);
    expect(k('', 'NumpadAdd')).toBe(1);
    expect(k('a')).toBeNull();
    expect(k('=', '', { ctrlKey: false })).toBeNull();
  });
});
