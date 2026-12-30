import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { ChatPrefs, ChatSummary, MessagePart, Project, ProjectContext, Role, StoredMessage } from '@shared/ipc-types';
import { isEffort, isMode } from '@shared/modes';

let db: DatabaseSync | null = null;

export function openDb(file: string): DatabaseSync {
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, model_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT,
      input_tokens INTEGER, output_tokens INTEGER, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, created_at);
  `);
  const cols = (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes('parts')) db.exec('ALTER TABLE messages ADD COLUMN parts TEXT');
  if (!cols.includes('cache_read_tokens')) db.exec('ALTER TABLE messages ADD COLUMN cache_read_tokens INTEGER');
  if (!cols.includes('cache_write_tokens')) db.exec('ALTER TABLE messages ADD COLUMN cache_write_tokens INTEGER');
  db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT, created_at INTEGER NOT NULL)');
  const chatCols = (db.prepare('PRAGMA table_info(chats)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!chatCols.includes('project_id')) db.exec('ALTER TABLE chats ADD COLUMN project_id TEXT');
  // Side chats point at the chat they are about and stay out of the sidebar.
  if (!chatCols.includes('parent_id')) db.exec('ALTER TABLE chats ADD COLUMN parent_id TEXT');
  if (!chatCols.includes('plan')) db.exec('ALTER TABLE chats ADD COLUMN plan TEXT');
  if (!chatCols.includes('prefs')) db.exec('ALTER TABLE chats ADD COLUMN prefs TEXT');
  if (!cols.includes('pinned')) db.exec('ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  // One row per chat and file (lower-cased path): the original bytes once, the latest bytes, and whether the chain of writes broke.
  // The first shape of this table was never released, so an older one is dropped.
  const changeCols = (db.prepare('PRAGMA table_info(file_changes)').all() as Array<{ name: string }>).map((c) => c.name);
  if (changeCols.length && !changeCols.includes('file_key')) db.exec('DROP TABLE file_changes');
  if (changeCols.includes('file_key') && !changeCols.includes('unrestorable')) {
    db.exec('ALTER TABLE file_changes ADD COLUMN unrestorable INTEGER NOT NULL DEFAULT 0');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS file_changes (
    chat_id TEXT NOT NULL, file_key TEXT NOT NULL, path TEXT NOT NULL, before BLOB, after BLOB NOT NULL,
    added INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0, edits INTEGER NOT NULL DEFAULT 1,
    broken INTEGER NOT NULL DEFAULT 0, unrestorable INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, file_key)
  )`);
  db.exec('CREATE TABLE IF NOT EXISTS imports (source_key TEXT PRIMARY KEY, chat_id TEXT NOT NULL, imported_at INTEGER NOT NULL)');
  // How many source messages were brought in, so a session that went on can get its new turns appended.
  const importCols = (db.prepare('PRAGMA table_info(imports)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!importCols.includes('count')) db.exec('ALTER TABLE imports ADD COLUMN count INTEGER');
  const projCols = (db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!projCols.includes('notes')) db.exec("ALTER TABLE projects ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
  // Filled by importers, never by the user: Claude Code's folder memory and the folder's rule files.
  if (!projCols.includes('memory_notes')) db.exec("ALTER TABLE projects ADD COLUMN memory_notes TEXT NOT NULL DEFAULT ''");
  if (!projCols.includes('rules')) db.exec("ALTER TABLE projects ADD COLUMN rules TEXT NOT NULL DEFAULT ''");
  if (!projCols.includes('rule_files')) db.exec("ALTER TABLE projects ADD COLUMN rule_files TEXT NOT NULL DEFAULT ''");
  if (!projCols.includes('rules_stamp')) db.exec("ALTER TABLE projects ADD COLUMN rules_stamp TEXT NOT NULL DEFAULT ''");
  return db;
}

function conn(): DatabaseSync {
  if (!db) throw new Error('database not open');
  return db;
}

/** The open database, for store modules that keep their own tables. */
export function database(): DatabaseSync {
  return conn();
}

export function getSetting(key: string): string | null {
  const row = conn().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function deleteSetting(key: string): void {
  conn().prepare('DELETE FROM settings WHERE key = ?').run(key);
}

export function setSetting(key: string, value: string): void {
  conn().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function createChat(title: string, modelId: string, projectId: string | null = null, parentId: string | null = null): string {
  const id = randomUUID();
  const now = Date.now();
  const project = projectId && getProject(projectId) ? projectId : null;
  const parent = parentId && conn().prepare('SELECT 1 FROM chats WHERE id = ?').get(parentId) ? parentId : null;
  conn()
    .prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at, project_id, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, title, modelId, now, now, project, parent);
  return id;
}

/** The chat a side chat is about, if it is one. */
export function chatParent(chatId: string): string | null {
  const row = conn().prepare('SELECT parent_id FROM chats WHERE id = ?').get(chatId) as { parent_id: string | null } | undefined;
  return row?.parent_id ?? null;
}

export function chatTitle(chatId: string): string | null {
  const row = conn().prepare('SELECT title FROM chats WHERE id = ?').get(chatId) as { title: string } | undefined;
  return row?.title ?? null;
}

export function sideChatIds(parentId: string): string[] {
  return (conn().prepare('SELECT id FROM chats WHERE parent_id = ?').all(parentId) as Array<{ id: string }>).map((r) => r.id);
}

export function latestSideChat(parentId: string): string | null {
  const row = conn().prepare('SELECT id FROM chats WHERE parent_id = ? ORDER BY updated_at DESC LIMIT 1').get(parentId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** Copies a chat up to and including one message into a new chat next to it. */
export function forkChat(chatId: string, messageId: string): string {
  const src = conn().prepare('SELECT title, model_id, project_id, prefs FROM chats WHERE id = ? AND parent_id IS NULL').get(chatId) as
    | { title: string; model_id: string; project_id: string | null; prefs: string | null }
    | undefined;
  if (!src) throw new Error('Chat not found.');
  const all = listMessages(chatId);
  const cut = all.findIndex((m) => m.id === messageId);
  if (cut < 0) throw new Error('Message not found.');
  const title = src.title.endsWith(' (fork)') ? src.title : `${src.title.slice(0, 53)} (fork)`;
  const id = createChat(title, src.model_id, src.project_id);
  // A fork starts with the settings of the chat it came from.
  if (src.prefs) conn().prepare('UPDATE chats SET prefs = ? WHERE id = ?').run(src.prefs, id);
  for (const m of all.slice(0, cut + 1)) {
    addMessage({
      chatId: id, role: m.role, content: m.content, parts: m.parts, modelId: m.modelId,
      // Copies carry no token counts, so Usage does not count the same spend again.
      inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, createdAt: m.createdAt,
    });
  }
  return id;
}

export function setPinned(messageId: string, pinned: boolean): void {
  conn().prepare('UPDATE messages SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, messageId);
}

export function getPlanJson(chatId: string): string | null {
  const row = conn().prepare('SELECT plan FROM chats WHERE id = ?').get(chatId) as { plan: string | null } | undefined;
  return row?.plan ?? null;
}

export function setPlanJson(chatId: string, plan: string | null): void {
  conn().prepare('UPDATE chats SET plan = ? WHERE id = ?').run(plan, chatId);
}

export function chatProject(chatId: string): ProjectContext | null {
  const row = conn().prepare('SELECT project_id FROM chats WHERE id = ?').get(chatId) as { project_id: string | null } | undefined;
  return row?.project_id ? getProjectContext(row.project_id) : null;
}

export function moveChat(chatId: string, projectId: string | null): void {
  if (projectId && !getProject(projectId)) throw new Error('Project not found.');
  conn().prepare('UPDATE chats SET project_id = ? WHERE id = ?').run(projectId, chatId);
}

interface ProjectRow {
  id: string;
  name: string;
  folder: string | null;
  notes: string;
  memory_chars: number;
  rule_files: string;
  created_at: number;
}

const PROJECT_COLS = 'id, name, folder, notes, length(memory_notes) AS memory_chars, rule_files, created_at';

function toProject(r: ProjectRow): Project {
  return {
    id: r.id,
    name: r.name,
    folder: r.folder,
    notes: r.notes,
    memoryChars: r.memory_chars,
    ruleFiles: r.rule_files ? r.rule_files.split(',') : [],
    createdAt: r.created_at,
  };
}

export function listProjects(): Project[] {
  return (conn().prepare(`SELECT ${PROJECT_COLS} FROM projects ORDER BY name COLLATE NOCASE`).all() as unknown as ProjectRow[]).map(toProject);
}

export function getProject(id: string): Project | null {
  const r = conn().prepare(`SELECT ${PROJECT_COLS} FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined;
  return r ? toProject(r) : null;
}

/** The project plus the texts the importers keep for it, for the system prompt. */
export function getProjectContext(id: string): ProjectContext | null {
  const p = getProject(id);
  if (!p) return null;
  const r = conn().prepare('SELECT memory_notes, rules, rules_stamp FROM projects WHERE id = ?').get(id) as { memory_notes: string; rules: string; rules_stamp: string };
  return { ...p, memoryNotes: r.memory_notes, rules: r.rules, rulesStamp: r.rules_stamp };
}

export function setProjectMemoryNotes(id: string, text: string): void {
  conn().prepare('UPDATE projects SET memory_notes = ? WHERE id = ?').run(text.slice(0, 60_000), id);
}

export function setProjectRules(id: string, rules: { text: string; files: string[]; stamp: string }): void {
  conn().prepare('UPDATE projects SET rules = ?, rule_files = ?, rules_stamp = ? WHERE id = ?').run(rules.text.slice(0, 60_000), rules.files.join(','), rules.stamp, id);
}

export function createProject(name: string, folder: string | null): Project {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error('Project name is empty.');
  const p: Project = { id: randomUUID(), name: clean, folder, notes: '', memoryChars: 0, ruleFiles: [], createdAt: Date.now() };
  conn().prepare('INSERT INTO projects (id, name, folder, created_at) VALUES (?, ?, ?, ?)').run(p.id, p.name, p.folder, p.createdAt);
  return p;
}

export function renameProject(id: string, name: string): void {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error('Project name is empty.');
  conn().prepare('UPDATE projects SET name = ? WHERE id = ?').run(clean, id);
}

/** Deletes the project only; its chats move out to "No project". */
export function deleteProject(id: string): void {
  const p = getProject(id);
  conn().prepare('UPDATE chats SET project_id = NULL WHERE project_id = ?').run(id);
  conn().prepare('DELETE FROM projects WHERE id = ?').run(id);
  // Importers must not bring a deleted project back for the same folder.
  if (p?.folder) {
    const gone = deletedFolders();
    gone.add(p.folder.toLowerCase());
    setSetting('projects.deleted', JSON.stringify([...gone]));
  }
}

/** Folders whose project the user deleted (lower case). */
export function deletedFolders(): Set<string> {
  try {
    return new Set(JSON.parse(getSetting('projects.deleted') ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/** The project for a folder, created unless the user deleted that folder's project before. */
export function projectForFolder(folder: string, name: () => string): Project | null {
  const found = findProjectByFolder(folder);
  if (found) return found;
  if (deletedFolders().has(folder.toLowerCase())) return null;
  return createProject(name(), folder);
}

export function touchChat(id: string, modelId: string): void {
  conn().prepare('UPDATE chats SET updated_at = ?, model_id = ? WHERE id = ?').run(Date.now(), modelId, id);
}

export function listChats(): ChatSummary[] {
  return (conn().prepare('SELECT id, title, model_id, updated_at, project_id, prefs FROM chats WHERE parent_id IS NULL ORDER BY updated_at DESC').all() as Array<{
    id: string; title: string; model_id: string; updated_at: number; project_id: string | null; prefs: string | null;
  }>).map((r) => ({ id: r.id, title: r.title, modelId: r.model_id, updatedAt: r.updated_at, projectId: r.project_id, prefs: readPrefs(r.prefs) }));
}

/** A chat's saved settings, keeping only values the app still knows (a hand-edited or old row can hold anything). */
export function readPrefs(raw: string | null): ChatPrefs | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: ChatPrefs = {};
    if (isEffort(v.effort)) out.effort = v.effort;
    if (isMode(v.mode)) out.mode = v.mode;
    const t = v.toolsets as Record<string, unknown> | undefined;
    if (t && typeof t === 'object') out.toolsets = { desktop: t.desktop === true, zen: t.zen === true, ultracode: t.ultracode === true };
    return out;
  } catch {
    return null;
  }
}

/** Saves a chat's own model and settings; other chats keep theirs. */
export function setChatPrefs(id: string, modelId: string, prefs: ChatPrefs): void {
  const clean = readPrefs(JSON.stringify(prefs)) ?? {};
  conn().prepare('UPDATE chats SET model_id = ?, prefs = ? WHERE id = ?').run(modelId, JSON.stringify(clean), id);
}

/** Deletes a chat with its side chats and its record of file changes. */
export function deleteChat(id: string): void {
  const ids = [id, ...sideChatIds(id)];
  for (const c of ids) {
    conn().prepare('DELETE FROM file_changes WHERE chat_id = ?').run(c);
    conn().prepare('DELETE FROM chats WHERE id = ?').run(c);
  }
}

export function addMessage(m: {
  chatId: string; role: Role; content: string; modelId: string | null;
  inputTokens?: number | null; outputTokens?: number | null; cacheReadTokens?: number | null; cacheWriteTokens?: number | null;
  parts?: MessagePart[] | null; createdAt?: number;
}): StoredMessage {
  const msg: StoredMessage = {
    id: randomUUID(),
    chatId: m.chatId,
    role: m.role,
    content: m.content,
    parts: m.parts ?? null,
    modelId: m.modelId,
    inputTokens: m.inputTokens ?? null,
    outputTokens: m.outputTokens ?? null,
    cacheReadTokens: m.cacheReadTokens ?? null,
    cacheWriteTokens: m.cacheWriteTokens ?? null,
    createdAt: m.createdAt ?? Date.now(),
  };
  conn()
    .prepare(
      'INSERT INTO messages (id, chat_id, role, content, parts, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      msg.id, msg.chatId, msg.role, msg.content, msg.parts ? JSON.stringify(msg.parts) : null, msg.modelId,
      msg.inputTokens, msg.outputTokens, msg.cacheReadTokens ?? null, msg.cacheWriteTokens ?? null, msg.createdAt,
    );
  return msg;
}

export function listMessages(chatId: string): StoredMessage[] {
  return (conn().prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC').all(chatId) as Array<{
    id: string; chat_id: string; role: Role; content: string; parts: string | null; model_id: string | null;
    input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null; created_at: number;
    pinned: number | null;
  }>).map((r) => ({
    id: r.id, chatId: r.chat_id, role: r.role, content: r.content, modelId: r.model_id,
    parts: r.parts ? (JSON.parse(r.parts) as MessagePart[]) : null,
    inputTokens: r.input_tokens, outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens, cacheWriteTokens: r.cache_write_tokens, createdAt: r.created_at,
    ...(r.pinned ? { pinned: true } : {}),
  }));
}

export function isImported(sourceKey: string): boolean {
  return !!conn().prepare('SELECT 1 FROM imports WHERE source_key = ?').get(sourceKey);
}

/** The chat a source was imported into and how many of its messages it has (null for imports from older versions). */
export function importedInfo(sourceKey: string): { chatId: string; count: number | null } | null {
  const r = conn().prepare('SELECT chat_id, count FROM imports WHERE source_key = ?').get(sourceKey) as { chat_id: string; count: number | null } | undefined;
  if (!r) return null;
  // The chat may have been deleted since.
  if (!conn().prepare('SELECT 1 FROM chats WHERE id = ?').get(r.chat_id)) return null;
  return { chatId: r.chat_id, count: r.count };
}

export function setImportedCount(sourceKey: string, count: number): void {
  conn().prepare('UPDATE imports SET count = ? WHERE source_key = ?').run(count, sourceKey);
}

/** Inserts a chat brought in from another tool, keeping its original dates, and records its source key. */
export function insertImportedChat(c: { sourceKey: string; title: string; modelId: string; projectId: string | null; createdAt: number; updatedAt: number }): string {
  const id = randomUUID();
  conn().prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at, project_id) VALUES (?, ?, ?, ?, ?, ?)').run(id, c.title.slice(0, 120), c.modelId, c.createdAt, c.updatedAt, c.projectId);
  conn().prepare('INSERT INTO imports (source_key, chat_id, imported_at) VALUES (?, ?, ?)').run(c.sourceKey, id, Date.now());
  return id;
}

export function findProjectByFolder(folder: string): Project | null {
  return listProjects().find((p) => p.folder && p.folder.toLowerCase() === folder.toLowerCase()) ?? null;
}

/** Runs several writes as one transaction. */
export function transaction<T>(fn: () => T): T {
  conn().exec('BEGIN');
  try {
    const r = fn();
    conn().exec('COMMIT');
    return r;
  } catch (e) {
    conn().exec('ROLLBACK');
    throw e;
  }
}

/** Deletes chats imported from sources the app no longer reads (their messages go with them). */
export function deleteImportedFrom(sources: string[]): number {
  let n = 0;
  for (const src of sources) {
    const ids = (conn().prepare('SELECT id FROM chats WHERE model_id = ?').all(`imported:${src}`) as Array<{ id: string }>).map((r) => r.id);
    for (const id of ids) {
      conn().prepare('DELETE FROM chats WHERE id = ?').run(id);
      conn().prepare('DELETE FROM imports WHERE chat_id = ?').run(id);
    }
    n += ids.length;
  }
  return n;
}

/** Background notes for a project, added to the system prompt of its chats. */
export function setProjectNotes(id: string, notes: string): void {
  conn().prepare('UPDATE projects SET notes = ? WHERE id = ?').run(notes.slice(0, 40_000), id);
}
