import { describe, expect, it } from 'vitest';
import { chatProject, createChat, createProject, deleteImportedFrom, deleteProject, insertImportedChat, isImported, listChats, moveChat, openDb, renameProject } from '../src/main/store/db';

describe('projects', () => {
  openDb(':memory:');

  it('creates chats inside a project, moves them, and keeps them when the project is deleted', () => {
    const p = createProject('  Kodawa  ', 'C:/Users/alex/Desktop/Kodawa');
    expect(p.name).toBe('Kodawa');
    const a = createChat('site seo', 'm', p.id);
    const b = createChat('loose chat', 'm');
    expect(chatProject(a)?.folder).toBe('C:/Users/alex/Desktop/Kodawa');
    expect(chatProject(b)).toBeNull();

    moveChat(b, p.id);
    expect(listChats().filter((c) => c.projectId === p.id)).toHaveLength(2);

    renameProject(p.id, 'Kodawa Studio');
    expect(chatProject(a)?.name).toBe('Kodawa Studio');

    deleteProject(p.id);
    const chats = listChats();
    expect(chats).toHaveLength(2);
    expect(chats.every((c) => c.projectId === null)).toBe(true);
  });

  it('ignores an unknown project for a new chat and refuses moving into one', () => {
    const c = createChat('x', 'm', 'missing');
    expect(chatProject(c)).toBeNull();
    expect(() => moveChat(c, 'missing')).toThrow(/not found/);
    expect(() => createProject('   ', null)).toThrow(/empty/);
  });
});

describe('removed import sources', () => {
  it('deletes chats imported from Aider and opencode and their import records', () => {
    const now = Date.now();
    insertImportedChat({ sourceKey: 'aider:1', title: 'a', modelId: 'imported:aider', projectId: null, createdAt: now, updatedAt: now });
    insertImportedChat({ sourceKey: 'codex:1', title: 'c', modelId: 'imported:codex', projectId: null, createdAt: now, updatedAt: now });
    expect(deleteImportedFrom(['aider', 'opencode'])).toBe(1);
    expect(isImported('aider:1')).toBe(false);
    expect(isImported('codex:1')).toBe(true);
  });
});
