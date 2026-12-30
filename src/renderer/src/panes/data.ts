import { useCallback, useEffect, useState } from 'react';
import type { ChangedFile, ChatPlan, TaskInfo } from '@shared/ipc-types';

interface PaneData {
  chatId: string | null;
  tasks: TaskInfo[];
  plan: ChatPlan | null;
  changes: ChangedFile[];
  /** Goes up whenever the chat's changes do, so an open diff reloads. */
  changesRev: number;
}

const empty = (chatId: string | null): PaneData => ({ chatId, tasks: [], plan: null, changes: [], changesRev: 0 });

/** Background tasks, plan and file changes of the open chat, kept current by pane events. */
export function usePaneData(chatId: string | null): PaneData & { reloadChanges: () => void } {
  const [data, setData] = useState<PaneData>(() => empty(chatId));

  const reloadChanges = useCallback(() => {
    if (!chatId) return;
    void window.kodawa
      .invoke('changes:list', chatId)
      .then((changes) => setData((d) => (d.chatId === chatId ? { ...d, changes, changesRev: d.changesRev + 1 } : d)));
  }, [chatId]);

  useEffect(() => {
    if (!chatId) return;
    let alive = true;
    void Promise.all([window.kodawa.invoke('tasks:list', chatId), window.kodawa.invoke('plan:get', chatId), window.kodawa.invoke('changes:list', chatId)]).then(
      ([tasks, plan, changes]) => {
        if (alive) setData({ chatId, tasks, plan, changes, changesRev: 0 });
      },
    );
    const off = window.kodawa.onPaneEvent((e) => {
      if (e.chatId !== chatId) return;
      if (e.type === 'tasks') setData((d) => (d.chatId === chatId ? { ...d, tasks: e.tasks } : d));
      else if (e.type === 'plan') setData((d) => (d.chatId === chatId ? { ...d, plan: e.plan } : d));
      else reloadChanges();
    });
    return () => {
      alive = false;
      off();
    };
  }, [chatId, reloadChanges]);

  return { ...(data.chatId === chatId ? data : empty(chatId)), reloadChanges };
}

export function changeTotals(changes: ChangedFile[]): { added: number; removed: number } {
  return changes.reduce((t, c) => ({ added: t.added + c.added, removed: t.removed + c.removed }), { added: 0, removed: 0 });
}

export const num = (n: number) => n.toLocaleString('en-US');
