import { useCallback, useEffect, useRef, useState } from 'react';
import type { DirEntry, FilePreview } from '@shared/ipc-types';
import { loadFilesState, saveFilesState, type TreeNode as Node } from './files-state';
import { IconChevron, IconExternal, IconFile, IconFolder, IconRefresh, IconUp } from '../icons';

const parentOf = (p: string) => {
  const trimmed = p.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (i <= 0) return null;
  const up = trimmed.slice(0, i);
  // "C:" alone is the current folder on that drive; the drive root is "C:\".
  return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up;
};

function size(n: number | null): string {
  if (n === null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 102.4) / 10} KB`;
  return `${Math.round(n / 104857.6) / 10} MB`;
}

function Tree({
  dir,
  depth,
  nodes,
  open,
  selected,
  onToggle,
  onSelect,
}: {
  dir: string;
  depth: number;
  nodes: Map<string, Node>;
  open: Set<string>;
  selected: string | null;
  onToggle: (path: string) => void;
  onSelect: (e: DirEntry) => void;
}) {
  const node = nodes.get(dir);
  if (node?.error)
    return (
      <p className="tree-note error" style={{ paddingLeft: 12 + depth * 14 }}>
        {node.error}
      </p>
    );
  if (!node || node.entries === null)
    return (
      <p className="tree-note" style={{ paddingLeft: 12 + depth * 14 }}>
        Loading…
      </p>
    );
  if (!node.entries.length)
    return (
      <p className="tree-note" style={{ paddingLeft: 12 + depth * 14 }}>
        Empty folder
      </p>
    );
  return (
    <ul className="tree" role={depth ? 'group' : 'tree'}>
      {node.entries.map((e) => (
        <li key={e.path} role="treeitem" aria-expanded={e.dir ? open.has(e.path) : undefined} aria-selected={selected === e.path}>
          <button
            type="button"
            className={`tree-row${selected === e.path ? ' selected' : ''}${e.name.startsWith('.') ? ' hidden-file' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (e.dir ? onToggle(e.path) : onSelect(e))}
            onDoubleClick={() => !e.dir && void window.kodawa.invoke('files:open', e.path)}
            title={e.path}
          >
            {e.dir ? <IconChevron open={open.has(e.path)} size={12} /> : <span className="tree-gap" />}
            {e.dir ? <IconFolder size={14} /> : <IconFile size={14} />}
            <span className="tree-name">{e.name}</span>
            {!e.dir && <span className="tree-size">{size(e.size)}</span>}
          </button>
          {e.dir && open.has(e.path) && (
            <Tree dir={e.path} depth={depth + 1} nodes={nodes} open={open} selected={selected} onToggle={onToggle} onSelect={onSelect} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** The tree starts at the effective project folder (or the home folder) and keeps its state across tab switches. */
export function FilesPane({ folder, onMention }: { folder: string | null; onMention: (path: string) => void }) {
  return <FilesTree key={folder ?? ''} folder={folder} onMention={onMention} />;
}

function FilesTree({ folder, onMention }: { folder: string | null; onMention: (path: string) => void }) {
  const [initial] = useState(() => loadFilesState(folder));
  const [root, setRoot] = useState<string | null>(initial.root);
  const [nodes, setNodes] = useState<Map<string, Node>>(() => new Map());
  const [open, setOpen] = useState(initial.open);
  const [selected, setSelected] = useState<string | null>(initial.selected);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeq = useRef(0);

  const load = useCallback((dir: string) => {
    void window.kodawa
      .invoke('files:list', dir)
      .then((entries) => setNodes((m) => new Map(m).set(dir, { entries })))
      .catch((e: Error) => setNodes((m) => new Map(m).set(dir, { entries: [], error: e.message })));
  }, []);

  const showPreview = useCallback((path: string) => {
    const seq = ++previewSeq.current;
    void window.kodawa
      .invoke('files:preview', path)
      .then((p) => {
        if (seq !== previewSeq.current) return;
        setPreviewError(null);
        setPreview(p);
      })
      .catch((err: Error) => {
        if (seq !== previewSeq.current) return;
        setPreview(null);
        setPreviewError(`Cannot preview ${path.split(/[\\/]/).pop()}: ${err.message}`);
      });
  }, []);

  useEffect(() => {
    saveFilesState(folder, { root, open, selected });
  }, [folder, root, open, selected]);

  // Mounting reloads what the user had open, because files may have changed while another tab was in front.
  useEffect(() => {
    if (initial.root) {
      load(initial.root);
      for (const d of initial.open) load(d);
      if (initial.selected) showPreview(initial.selected);
      return;
    }
    let alive = true;
    void (folder ? Promise.resolve(folder) : window.kodawa.invoke('files:root', null)).then((r) => {
      if (!alive) return;
      setRoot(r);
      load(r);
    });
    return () => {
      alive = false;
    };
    // Runs once per mounted folder; later changes of root come from goTo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle(path: string) {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else {
      next.add(path);
      if (!nodes.get(path)?.entries) load(path);
    }
    setOpen(next);
  }

  function select(e: DirEntry) {
    setSelected(e.path);
    setPreviewError(null);
    showPreview(e.path);
  }

  function goTo(dir: string) {
    setRoot(dir);
    setOpen(new Set());
    load(dir);
  }

  function refresh() {
    if (!root) return;
    setNodes(new Map());
    load(root);
    for (const d of open) load(d);
  }

  const up = root ? parentOf(root) : null;
  return (
    <div className="files-pane">
      <div className="files-bar">
        <button type="button" className="icon-btn" title="Up one folder" aria-label="Up one folder" disabled={!up} onClick={() => up && goTo(up)}>
          <IconUp size={14} />
        </button>
        <span className="files-root" title={root ?? ''}>
          {root ? `\u200e${root}\u200e` : '…'}
        </span>
        <button type="button" className="icon-btn" title="Refresh" aria-label="Refresh" onClick={refresh}>
          <IconRefresh size={14} />
        </button>
      </div>
      <div className="files-tree">
        {root && <Tree dir={root} depth={0} nodes={nodes} open={open} selected={selected} onToggle={toggle} onSelect={select} />}
      </div>
      {previewError && <p className="muted small files-note error">{previewError}</p>}
      {preview && (
        <div className="files-preview">
          <div className="files-preview-bar">
            <span className="files-preview-name" title={preview.path}>
              {preview.path.split(/[\\/]/).pop()}
            </span>
            <span className="muted small">{size(preview.size)}</span>
            <button type="button" className="ghost small" title="Put this path in the message box" onClick={() => onMention(preview.path)}>
              Mention
            </button>
            <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('files:reveal', preview.path)}>
              Show in folder
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Open with its app"
              aria-label="Open with its app"
              onClick={() => void window.kodawa.invoke('files:open', preview.path)}
            >
              <IconExternal size={14} />
            </button>
          </div>
          {preview.kind === 'text' && (
            <pre className="files-text">
              {preview.text}
              {preview.truncated ? '\n…' : ''}
            </pre>
          )}
          {preview.kind === 'image' && preview.dataUrl && <img className="files-image" src={preview.dataUrl} alt={preview.path} />}
          {preview.kind === 'binary' && <p className="muted small files-note">No preview for this kind of file. Open it with its app.</p>}
          {preview.kind === 'missing' && <p className="muted small files-note">This file is gone.</p>}
        </div>
      )}
    </div>
  );
}
