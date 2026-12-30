import type { PaneId } from '@shared/ipc-types';
import { IconChanges, IconFolder, IconGlobe, IconPlan, IconSideChat, IconTasks, IconTerminal } from '../icons';

export interface PaneMeta {
  label: string;
  /** Shorter name for the tab. */
  tab: string;
  icon: (p: { size?: number }) => React.JSX.Element;
  shortcut?: string;
}

export const PANES: Record<PaneId, PaneMeta> = {
  changes: { label: 'Changes', tab: 'Changes', icon: IconChanges, shortcut: 'Ctrl+Shift+D' },
  browser: { label: 'Browser', tab: 'Browser', icon: IconGlobe, shortcut: 'Ctrl+Shift+P' },
  files: { label: 'Files', tab: 'Files', icon: IconFolder, shortcut: 'Ctrl+Shift+F' },
  terminal: { label: 'Terminal', tab: 'Terminal', icon: IconTerminal, shortcut: 'Ctrl+`' },
  side: { label: 'Side chat', tab: 'Side chat', icon: IconSideChat, shortcut: 'Ctrl+;' },
  tasks: { label: 'Background tasks', tab: 'Tasks', icon: IconTasks },
  plan: { label: 'Plan', tab: 'Plan', icon: IconPlan },
};

export const PANE_ORDER: PaneId[] = ['changes', 'browser', 'files', 'terminal', 'side', 'tasks', 'plan'];

export function isPaneId(v: unknown): v is PaneId {
  return typeof v === 'string' && v in PANES;
}

/** The pane a keyboard shortcut opens, if any. */
export function paneForKey(e: KeyboardEvent): PaneId | null {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.shiftKey) {
    if (e.code === 'KeyD') return 'changes';
    if (e.code === 'KeyP') return 'browser';
    if (e.code === 'KeyF') return 'files';
    return null;
  }
  if (e.code === 'Backquote') return 'terminal';
  if (e.code === 'Semicolon') return 'side';
  return null;
}
