import fs from 'node:fs';
import path from 'node:path';
import { splitSpoken } from '@shared/speech';
import { listChats, listMessages, listProjects } from './db';
import { listMemories } from './memory';

/** A name Windows accepts for a file or folder. */
function safeName(s: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return (clean || fallback).slice(0, 80);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Writes every chat as a Markdown file, one folder per project. */
export function exportChats(root: string): { folder: string; count: number } {
  const folder = path.join(root, `Chats ${stamp()}`);
  const projects = new Map(listProjects().map((p) => [p.id, p.name]));
  const used = new Set<string>();
  let count = 0;
  for (const chat of listChats()) {
    const dir = path.join(folder, safeName(chat.projectId ? (projects.get(chat.projectId) ?? 'Project') : 'No project', 'Project'));
    fs.mkdirSync(dir, { recursive: true });
    let name = safeName(chat.title, 'Chat');
    for (let n = 2; used.has(path.join(dir, name).toLowerCase()); n++) name = `${safeName(chat.title, 'Chat')} (${n})`;
    used.add(path.join(dir, name).toLowerCase());
    const lines = [`# ${chat.title}`, '', `Last message: ${new Date(chat.updatedAt).toLocaleString()}`, ''];
    for (const m of listMessages(chat.id)) {
      const tools = (m.parts ?? []).flatMap((p) => (p.type === 'tool' ? [`- ${p.title}: ${p.summary}${p.status === 'error' ? ' (failed)' : ''}`] : []));
      const text = m.role === 'assistant' ? splitSpoken(m.content).shown : m.content;
      lines.push(`## ${m.role === 'user' ? 'You' : `Assistant${m.modelId ? ` (${m.modelId})` : ''}`}`, '');
      if (tools.length) lines.push(...tools, '');
      lines.push(text.trim() || '(no text)', '');
    }
    fs.writeFileSync(path.join(dir, `${name}.md`), lines.join('\n'), 'utf8');
    count++;
  }
  return { folder, count };
}

export function exportMemories(root: string): { file: string } {
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, `Memories ${stamp()}.md`);
  const body = listMemories().map((m) => `## ${m.key}\n\n${m.value}\n`);
  fs.writeFileSync(file, ['# What Kodawa AI remembers', '', ...body].join('\n'), 'utf8');
  return { file };
}
