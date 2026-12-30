/** Line diffs for the Changes pane (Myers' algorithm), with unified-style hunks. */

export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
  /** Line number in the old text (same and del lines). */
  a?: number;
  /** Line number in the new text (same and add lines). */
  b?: number;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

/** Past this many edits the middle of the file is shown as replaced instead of diffed line by line. */
const MAX_EDITS = 2000;

export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ type: 'same', text: a[i] ?? '', a: i + 1, b: i + 1 });
  out.push(...middle(a.slice(start, endA), b.slice(start, endB), start));
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push({ type: 'same', text: a[i] ?? '', a: i + 1, b: j + 1 });
  return out;
}

function middle(a: string[], b: string[], offset: number): DiffLine[] {
  const del = (i: number): DiffLine => ({ type: 'del', text: a[i] ?? '', a: offset + i + 1 });
  const add = (j: number): DiffLine => ({ type: 'add', text: b[j] ?? '', b: offset + j + 1 });
  const replaced = () => [...a.map((_, i) => del(i)), ...b.map((_, j) => add(j))];
  const n = a.length;
  const m = b.length;
  if (!n || !m) return replaced();
  const max = n + m;
  const limit = Math.min(max, MAX_EDITS);
  const v = new Int32Array(2 * max + 3);
  const at = (k: number) => k + max + 1;
  // trace[d] keeps the furthest x on every diagonal k in [-d, d] after d edits (index k + d).
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v[at(k - 1)] ?? 0) < (v[at(k + 1)] ?? 0)) ? (v[at(k + 1)] ?? 0) : (v[at(k - 1)] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[at(k)] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice(at(-d), at(d) + 1));
        return walkBack(trace, n, m, del, add, a, offset);
      }
    }
    trace.push(v.slice(at(-d), at(d) + 1));
  }
  return replaced();
}

function walkBack(
  trace: Int32Array[],
  n: number,
  m: number,
  del: (i: number) => DiffLine,
  add: (j: number) => DiffLine,
  a: string[],
  offset: number,
): DiffLine[] {
  const out: DiffLine[] = [];
  const same = (i: number, j: number): DiffLine => ({ type: 'same', text: a[i] ?? '', a: offset + i + 1, b: offset + j + 1 });
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1]!;
    const get = (k: number) => prev[k + d - 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && get(k - 1) < get(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      out.push(same(x, y));
    }
    if (down) {
      y--;
      out.push(add(y));
    } else {
      x--;
      out.push(del(x));
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    out.push(same(x, y));
  }
  return out.reverse();
}

export function countChanges(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.type === 'add') added++;
    else if (l.type === 'del') removed++;
  }
  return { added, removed };
}

/** Groups changed lines with `context` unchanged lines around them; groups closer than that merge. */
export function toHunks(lines: DiffLine[], context = 3): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.type === 'same') {
      i++;
      continue;
    }
    const from = Math.max(0, i - context);
    let last = i;
    for (let j = i + 1; j < lines.length && j - last <= context * 2 + 1; j++) if (lines[j]?.type !== 'same') last = j;
    const end = Math.min(lines.length, last + context + 1);
    const slice = lines.slice(from, end);
    hunks.push({ oldStart: slice.find((l) => l.a !== undefined)?.a ?? 0, newStart: slice.find((l) => l.b !== undefined)?.b ?? 0, lines: slice });
    i = end;
  }
  return hunks;
}
