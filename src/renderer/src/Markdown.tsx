import { memo } from 'react';
import { Fragment, useState, type ReactNode } from 'react';

/** Small, safe markdown subset: fenced code blocks, inline code, bold, paragraphs. No HTML is injected. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g);
  return (
    <>
      {parts.map((part, i) => {
        const fence = part.match(/^```([^\n]*)\n([\s\S]*?)(?:```)?$/);
        if (fence) return <CodeBlock key={i} lang={fence[1]!.trim()} code={fence[2]!.replace(/\n$/, '')} />;
        return part
          .split(/\n{2,}/)
          .filter((p) => p.trim())
          .map((p, j) => <p key={`${i}-${j}`}>{inline(p)}</p>);
      })}
    </>
  );
});

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((seg, i) => {
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) return <code key={i}>{seg.slice(1, -1)}</code>;
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) return <strong key={i}>{seg.slice(2, -2)}</strong>;
    return (
      <Fragment key={i}>
        {seg.split('\n').map((line, k, arr) => (
          <Fragment key={k}>
            {line}
            {k < arr.length - 1 && <br />}
          </Fragment>
        ))}
      </Fragment>
    );
  });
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
