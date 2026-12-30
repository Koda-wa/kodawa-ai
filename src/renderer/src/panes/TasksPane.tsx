import { useEffect, useReducer, useState } from 'react';
import type { TaskInfo } from '@shared/ipc-types';
import { IconCheck, IconClose, IconStop } from '../icons';
import { elapsed } from '../time';
import { Empty } from './Empty';
import { num } from './data';

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 100) / 10}k` : num(n));

function Status({ status }: { status: TaskInfo['status'] }) {
  if (status === 'running') return <span className="task-dot running" aria-label="Running" />;
  if (status === 'done')
    return (
      <span className="task-dot done" aria-label="Done">
        <IconCheck size={12} />
      </span>
    );
  if (status === 'stopped')
    return (
      <span className="task-dot stopped" aria-label="Stopped">
        <IconStop size={12} />
      </span>
    );
  return (
    <span className="task-dot failed" aria-label="Failed">
      <IconClose size={12} />
    </span>
  );
}

function TaskRow({ t, now }: { t: TaskInfo; now: number }) {
  const [open, setOpen] = useState(false);
  const time = elapsed((t.endedAt ?? now) - t.startedAt);
  return (
    <li className={`task is-${t.status}`}>
      <div className="task-head">
        <Status status={t.status} />
        <button type="button" className="task-title" aria-expanded={open} onClick={() => setOpen(!open)} disabled={!t.report && t.status === 'running'}>
          {t.title}
        </button>
        <span className="task-time">{time}</span>
        {t.status === 'running' && (
          <button
            type="button"
            className="icon-btn"
            title="Stop this helper"
            aria-label={`Stop ${t.title}`}
            onClick={() => void window.kodawa.invoke('tasks:stop', t.id)}
          >
            <IconStop />
          </button>
        )}
      </div>
      <p className="task-meta">
        {t.tools} tool{t.tools === 1 ? '' : 's'} · {t.steps} step{t.steps === 1 ? '' : 's'} · {k(t.inputTokens)} in / {k(t.outputTokens)} out
      </p>
      {t.status === 'running' && t.lastTool && <p className="task-now">{t.lastTool}</p>}
      {open && t.report && <pre className="task-report">{t.report}</pre>}
    </li>
  );
}

export function TasksPane({ chatId, tasks }: { chatId: string | null; tasks: TaskInfo[] }) {
  const running = tasks.some((t) => t.status === 'running');
  const [now, tick] = useReducer(
    () => Date.now(),
    0,
    () => Date.now(),
  );
  // Timers move every second while a helper runs.
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [running]);

  if (!chatId) return <Empty title="No chat open">Background tasks belong to a chat. Open one to see its helpers.</Empty>;
  if (!tasks.length) {
    return (
      <Empty title="No background tasks">
        With Ultracode on (in the + menu of the message box) the AI can hand parts of a big job to helper agents that work at the same time. They show up here
        while they run.
      </Empty>
    );
  }
  const active = tasks.filter((t) => t.status === 'running').length;
  return (
    <div className="pane-scroll">
      <p className="pane-summary">
        {active ? `${active} running` : 'All finished'} · {tasks.length} helper{tasks.length === 1 ? '' : 's'} in this chat
      </p>
      <ul className="task-list">
        {tasks.map((t) => (
          <TaskRow key={t.id} t={t} now={now} />
        ))}
      </ul>
    </div>
  );
}
