import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MessagePart, ToolPart } from '@shared/ipc-types';
import { FOLD_FROM, kindSummary, Parts, runsOf } from '../src/renderer/src/Parts';

const tool = (n: number, name: string, status: ToolPart['status'] = 'done'): ToolPart => ({
  type: 'tool',
  toolUseId: `t${n}`,
  name,
  title: name,
  summary: `${name} step ${n}`,
  status,
});
const text = (t: string): MessagePart => ({ type: 'text', text: t });
const html = (parts: MessagePart[], live = false) => renderToStaticMarkup(createElement(Parts, { parts, live }));

describe('folded tool steps', () => {
  it('groups steps in a row, keeps text between runs, and ignores blank text', () => {
    const runs = runsOf([text('Checking.'), tool(1, 'shell_run'), text('  '), tool(2, 'files_read'), text('Found it.'), tool(3, 'shell_run')], false);
    expect(runs.map((r) => (r.kind === 'tools' ? r.parts.length : r.kind))).toEqual(['text', 2, 'text', 1]);
  });

  it('leaves one or two steps as plain cards', () => {
    const out = html([tool(1, 'shell_run'), tool(2, 'files_read')]);
    expect(FOLD_FROM).toBe(3);
    expect(out).not.toContain('tool-group');
    expect(out.match(/class="tool done"/g)).toHaveLength(2);
  });

  it('folds three or more steps into one line that names what they did', () => {
    const out = html([tool(1, 'shell_run'), tool(2, 'shell_run'), tool(3, 'files_read'), tool(4, 'shell_run'), text('All four checks passed.')]);
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('4 steps');
    expect(out).toContain('3 commands, 1 file read');
    // Folded: no step card is in view, the answer text is.
    expect(out).toMatch(/class="tool-group-body"[^>]*hidden=""/);
    expect(out).not.toContain('class="tool done"');
    expect(out).toContain('All four checks passed.');
  });

  it('keeps a running step and an approval in view while the rest is folded', () => {
    const out = html([tool(1, 'shell_run'), tool(2, 'shell_run'), tool(3, 'desktop_Click', 'waiting'), tool(4, 'zen_list_pages', 'running')], true);
    expect(out).toContain('4 steps');
    expect(out).toContain('Allow this action on your PC?');
    expect(out).toContain('working…');
    expect(out).not.toContain('shell_run step 1');
  });

  it('shows saved steps that never finished as stopped and counts the failures', () => {
    const out = html([tool(1, 'shell_run', 'error'), tool(2, 'shell_run'), tool(3, 'files_read', 'running')]);
    expect(out).toContain('2 failed');
    expect(out).not.toContain('working…');
  });

  it('summarizes kinds with the most frequent first', () => {
    expect(kindSummary([tool(1, 'files_read'), tool(2, 'shell_run'), tool(3, 'shell_run'), tool(4, 'memory_save'), tool(5, 'browser_open')])).toBe(
      '2 commands, 1 file read, 1 other step, 1 browser step',
    );
  });
});
