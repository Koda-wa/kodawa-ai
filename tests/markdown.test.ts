import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/renderer/src/Markdown';

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe('answers in markdown', () => {
  it('renders a bold line with a link, then a list right under it', () => {
    const out = html('**[PR 15](https://github.com/osdc/type/pull/15) (test vectors)**\n- **Ho gaya:** tests pass\n- **Baaki:** `vitest` is 5');
    expect(out).toContain('<strong><a href="https://github.com/osdc/type/pull/15" target="_blank" rel="noreferrer noopener">PR 15</a> (test vectors)</strong>');
    expect(out).toContain('<ul><li><strong>Ho gaya:</strong> tests pass</li><li><strong>Baaki:</strong> <code>vitest</code> is 5</li></ul>');
  });

  it('renders quotes, numbered and nested lists, headings and rules', () => {
    const out = html('## Plan\n1. First\n2. Second\n   - inner\n\n> **PR 15:** still on vitest 5\n> second line\n\n---\nDone');
    expect(out).toContain('<h3>Plan</h3>');
    expect(out).toContain('<ol><li>First</li><li>Second<ul><li>inner</li></ul></li></ol>');
    expect(out).toContain('<blockquote><p><strong>PR 15:</strong> still on vitest 5<br/>second line</p></blockquote>');
    expect(out).toContain('<hr/>');
    expect(out).toContain('<p>Done</p>');
  });

  it('renders tables and bare links, and keeps code fences as they are', () => {
    const out = html('| Page | Score |\n| --- | ---: |\n| Home | 98 |\n\nSee https://kodawa.dev.\n\n```js\nconst a = 1; // **not bold**\n```');
    expect(out).toContain('<th>Page</th><th>Score</th>');
    expect(out).toContain('<td>Home</td><td>98</td>');
    expect(out).toContain('<a href="https://kodawa.dev" target="_blank" rel="noreferrer noopener">https://kodawa.dev</a>.');
    expect(out).toContain('const a = 1; // **not bold**');
  });

  it('never turns text into HTML or unsafe links', () => {
    const out = html('<img src=x onerror=alert(1)> [click](javascript:alert(1)) *snake_case_name* 2 * 3 * 4');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('href="javascript');
    expect(out).toContain('&lt;img');
    expect(out).toContain('<em>snake_case_name</em>');
    expect(out).toContain('2 * 3 * 4');
  });
});
