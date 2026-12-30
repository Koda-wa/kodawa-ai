import { useState, type DragEvent } from 'react';
import type { ChatActivity, ChatSummary, Project } from '@shared/ipc-types';
import { UpdateNote } from './UpdateNote';

interface Props {
  chats: ChatSummary[];
  projects: Project[];
  chatId: string | null;
  draftProjectId: string | null;
  /** Chats that are answering, waiting for Allow, or have a reply not seen yet. */
  activity: Record<string, ChatActivity>;
  onOpenChat: (id: string) => void;
  onNewChat: (projectId: string | null) => void;
  onChanged: () => void;
  onSettings: () => void;
}

const COLLAPSED_KEY = 'kodawa.collapsed';
const ACTIVITY_LABEL: Record<ChatActivity, string> = { working: 'Working', waiting: 'Waiting for your OK', done: 'New reply' };
/** What a group shows when its chats are hidden: the state that most needs the user. */
const ACTIVITY_ORDER: ChatActivity[] = ['waiting', 'working', 'done'];

function Status({ state }: { state: ChatActivity }) {
  return <span className={`chat-status ${state}`} role="img" aria-label={ACTIVITY_LABEL[state]} title={ACTIVITY_LABEL[state]} />;
}
const DRAG_TYPE = 'application/x-kodawa-chat';

function loadCollapsed(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}') as unknown;
    // "null" or a list would throw later while rendering.
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Chats grouped by project, like folders: collapsible groups, drag a chat onto a group to move it. */
export function Sidebar({ chats, projects, chatId, draftProjectId, activity, onOpenChat, onNewChat, onChanged, onSettings }: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const toggle = (id: string, open: boolean) => {
    const next = { ...collapsed, [id]: open };
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  };

  async function create(pickFolder: boolean) {
    const p = await window.kodawa.invoke('projects:create', { name: newName, pickFolder });
    if (!p) return;
    setCreating(false);
    setNewName('');
    onChanged();
    onNewChat(p.id);
  }

  const dropProps = (key: string, projectId: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      setDropTarget(key);
    },
    onDragLeave: () => setDropTarget((t) => (t === key ? null : t)),
    onDrop: async (e: DragEvent) => {
      e.preventDefault();
      setDropTarget(null);
      const id = e.dataTransfer.getData(DRAG_TYPE);
      if (id) {
        await window.kodawa.invoke('chats:move', { chatId: id, projectId });
        onChanged();
      }
    },
  });

  const chatRow = (c: ChatSummary) => (
    <div
      key={c.id}
      className={`chat-item${c.id === chatId ? ' active' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, c.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <button type="button" className="chat-open" onClick={() => onOpenChat(c.id)} title={c.title}>
        {c.title}
      </button>
      {activity[c.id] && <Status state={activity[c.id]!} />}
      <button
        type="button"
        className="chat-delete"
        aria-label={`Delete ${c.title}`}
        onClick={async () => {
          await window.kodawa.invoke('chats:delete', c.id);
          if (c.id === chatId) onNewChat(null);
          onChanged();
        }}
      >
        ×
      </button>
    </div>
  );

  const loose = chats.filter((c) => !c.projectId || !projects.some((p) => p.id === c.projectId));
  // Like Claude: the project with the most recent chat first; empty projects after, by name.
  const lastActive = new Map<string, number>();
  for (const c of chats) if (c.projectId) lastActive.set(c.projectId, Math.max(lastActive.get(c.projectId) ?? 0, c.updatedAt));
  const ordered = [...projects].sort((a, b) => (lastActive.get(b.id) ?? 0) - (lastActive.get(a.id) ?? 0) || a.name.localeCompare(b.name));

  return (
    <aside className="sidebar">
      <div className="brand" aria-label="kodawa">
        kodawa<span className="dot" />
      </div>
      <button type="button" className="new-chat" onClick={() => onNewChat(null)}>
        New chat
      </button>

      <nav className="chat-list" aria-label="Chats">
        <div className="section-head">
          <span>Projects</span>
          <button type="button" className="icon-sm" aria-label="New project" title="New project" onClick={() => setCreating((v) => !v)}>
            +
          </button>
        </div>
        {creating && (
          <form
            className="new-project"
            onSubmit={(e) => {
              e.preventDefault();
              void create(false);
            }}
          >
            <input autoFocus value={newName} placeholder="Project name" onChange={(e) => setNewName(e.target.value)} aria-label="Project name" />
            <div className="row">
              <button type="submit" className="small" disabled={!newName.trim()}>
                Create
              </button>
              <button type="button" className="ghost small" onClick={() => void create(true)}>
                Link a folder…
              </button>
            </div>
          </form>
        )}

        {ordered.map((p) => {
          const list = chats.filter((c) => c.projectId === p.id);
          // Closed by default (there can be many); the project of the open chat starts expanded.
          const open = collapsed[p.id] === undefined ? list.some((c) => c.id === chatId) || draftProjectId === p.id : !collapsed[p.id];
          return (
            <div key={p.id} className={`group${dropTarget === p.id ? ' drop' : ''}`} {...dropProps(p.id, p.id)}>
              <div className="group-head">
                {renaming === p.id ? (
                  <form
                    className="rename"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await window.kodawa.invoke('projects:rename', { id: p.id, name: renameText });
                      setRenaming(null);
                      onChanged();
                    }}
                  >
                    <input autoFocus value={renameText} onChange={(e) => setRenameText(e.target.value)} onBlur={() => setRenaming(null)} aria-label="Rename project" />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="group-toggle"
                    aria-expanded={open}
                    title={p.folder ?? p.name}
                    onClick={() => toggle(p.id, open)}
                    onDoubleClick={() => {
                      setRenaming(p.id);
                      setRenameText(p.name);
                    }}
                  >
                    <span className={`chev${open ? ' open' : ''}`} aria-hidden="true">
                      ›
                    </span>
                    <span className="group-name">{p.name}</span>
                    {!open && list.length > 0 && <span className="count">{list.length}</span>}
                    {!open && (() => {
                      const state = ACTIVITY_ORDER.find((a) => list.some((c) => activity[c.id] === a));
                      return state ? <Status state={state} /> : null;
                    })()}
                  </button>
                )}
                <button type="button" className="icon-sm" aria-label={`New chat in ${p.name}`} title="New chat here" onClick={() => onNewChat(p.id)}>
                  +
                </button>
                <button
                  type="button"
                  className="icon-sm danger"
                  aria-label={`Delete project ${p.name}`}
                  title="Delete project (chats are kept)"
                  onClick={async () => {
                    await window.kodawa.invoke('projects:delete', p.id);
                    onChanged();
                  }}
                >
                  ×
                </button>
              </div>
              {open && (
                <div className="group-body">
                  {draftProjectId === p.id && !chatId && <div className="chat-item active draft">New chat</div>}
                  {list.map(chatRow)}
                  {list.length === 0 && draftProjectId !== p.id && <p className="empty-group">Drag chats here</p>}
                </div>
              )}
            </div>
          );
        })}

        <div className={`group${dropTarget === 'loose' ? ' drop' : ''}`} {...dropProps('loose', null)}>
          <div className="section-head">
            <span>No folder</span>
          </div>
          {loose.map(chatRow)}
        </div>
      </nav>

      <UpdateNote />
      <button type="button" className="ghost settings-btn" onClick={onSettings}>
        Settings
      </button>
    </aside>
  );
}
