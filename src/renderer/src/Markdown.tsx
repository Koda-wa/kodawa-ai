import { memo } from 'react';
import { Fragment, useState, type ReactNode } from 'react';

/**
 * Safe markdown for answers: fenced code, headings, lists, quotes, tables, rules and paragraphs, with inline code,
 * bold, italic and links. Everything becomes React elements; no HTML from the text is ever injected.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g);
  return (
    <>
      {parts.map((part, i) => {
        const fence = part.match(/^```([^\n]*)\n([\s\S]*?)(?:```)?$/);
        if (fence) return <CodeBlock key={i} lang={fence[1]!.trim()} code={fence[2]!.replace(/\n$/, '')} />;
        return <Fragment key={i}>{blocks(part, `${i}`)}</Fragment>;
      })}
    </>
  );
});

const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const NUMBER = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

interface Item {
  depth: number;
  text: string;
}

/** Nested items of one list as React elements; deeper indents become sub-lists. */
function renderList(items: Item[], ordered: boolean, start: number, key: string): ReactNode {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < items.length) {
    const it = items[i]!;
    const kids: Item[] = [];
    let j = i + 1;
    while (j < items.length && items[j]!.depth > it.depth) kids.push(items[j++]!);
    out.push(
      <li key={i}>
        {inline(it.text)}
        {kids.length > 0 && renderList(kids, false, 1, `${key}-${i}`)}
      </li>,
    );
    i = j;
  }
  return ordered ? (
    <ol key={key} start={start === 1 ? undefined : start}>
      {out}
    </ol>
  ) : (
    <ul key={key}>{out}</ul>
  );
}

/** Block-level markdown of a text without code fences. */
function blocks(src: string, key: string): ReactNode[] {
  const lines = src.split('\n');
  const out: ReactNode[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.some((l) => l.trim())) out.push(<p key={`${key}-p${out.length}`}>{inline(para.join('\n').trim())}</p>);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      flush();
      const level = Math.min(h[1]!.length + 1, 4);
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4';
      out.push(<Tag key={`${key}-h${out.length}`}>{inline(h[2]!)}</Tag>);
      i++;
      continue;
    }
    // Before lists, so "* * *" is a rule and not an item.
    if (RULE.test(line)) {
      flush();
      out.push(<hr key={`${key}-r${out.length}`} />);
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) inner.push(lines[i++]!.match(QUOTE)![1]!);
      out.push(<blockquote key={`${key}-q${out.length}`}>{blocks(inner.join('\n'), `${key}-q${out.length}`)}</blockquote>);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      out.push(
        <div className="md-table" key={`${key}-t${out.length}`}>
          <table>
            <thead>
              <tr>
                {head.map((c, k) => (
                  <th key={k}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k}>
                  {head.map((_, n) => (
                    <td key={n}>{inline(r[n] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const b = line.match(BULLET);
    const n = line.match(NUMBER);
    if (b || n) {
      flush();
      const ordered = !b;
      const start = n ? Number(n[2]) : 1;
      const items: Item[] = [];
      const base = (b ?? n)![1]!.length;
      while (i < lines.length) {
        const l = lines[i]!;
        const m = l.match(BULLET) ?? l.match(NUMBER);
        if (m) {
          items.push({ depth: Math.max(0, Math.floor((m[1]!.length - base) / 2)), text: m[3]! });
          i++;
        } else if (l.trim() && /^\s{2,}/.test(l) && items.length) {
          // An indented line goes on with the item above it.
          items[items.length - 1]!.text += `\n${l.trim()}`;
          i++;
        } else break;
      }
      out.push(renderList(items, ordered, start, `${key}-l${out.length}`));
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return out;
}

const INLINE =
  /(`[^`\n]+`)|(\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*)|(\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\))|((?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*]))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"`])/g;

/** Inline markdown: code, bold (which may hold links and code), italic, links and bare web addresses. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  const plain = (s: string) => {
    s.split('\n').forEach((line, n, arr) => {
      out.push(<Fragment key={k++}>{line}</Fragment>);
      if (n < arr.length - 1) out.push(<br key={k++} />);
    });
  };
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) plain(text.slice(last, at));
    if (m[1]) out.push(<code key={k++}>{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k++}>{inline(m[3]!)}</strong>);
    else if (m[4])
      out.push(
        <a key={k++} href={m[6]} target="_blank" rel="noreferrer noopener">
          {inline(m[5]!)}
        </a>,
      );
    else if (m[7]) out.push(<em key={k++}>{inline(m[8]!)}</em>);
    else if (m[9])
      out.push(
        <a key={k++} href={m[9]} target="_blank" rel="noreferrer noopener">
          {m[9]}
        </a>,
      );
    last = at + m[0].length;
  }
  if (last < text.length) plain(text.slice(last));
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <div className="code-bar">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
