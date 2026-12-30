import type { TaskInfo } from '@shared/ipc-types';
import type { HelperState } from '../agent/loop';
import { emitPane } from './events';

/** Helper agents of this app session, by id. Finished ones stay visible until there are too many. */
const entries = new Map<string, { info: TaskInfo; stop: () => void }>();
const KEEP_FINISHED = 30;

export function trackHelper(chatId: string, s: HelperState, stop: () => void): void {
  const info: TaskInfo = {
    id: s.id,
    chatId,
    title: s.title,
    status: s.status,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    steps: s.steps,
    tools: s.tools,
    lastTool: s.lastTool,
    inputTokens: s.usage.inputTokens + s.usage.cacheReadTokens + s.usage.cacheWriteTokens,
    outputTokens: s.usage.outputTokens,
    report: s.report,
  };
  entries.set(s.id, { info, stop });
  const finished = [...entries.values()].filter((e) => e.info.chatId === chatId && e.info.status !== 'running');
  for (const old of finished.sort((a, b) => b.info.startedAt - a.info.startedAt).slice(KEEP_FINISHED)) entries.delete(old.info.id);
  emitPane({ type: 'tasks', chatId, tasks: listTasks(chatId) });
}

/** Running tasks first, then the newest. */
export function listTasks(chatId: string): TaskInfo[] {
  return [...entries.values()]
    .map((e) => e.info)
    .filter((t) => t.chatId === chatId)
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt);
}

export function stopTask(id: string): void {
  entries.get(id)?.stop();
}

export function forgetTasks(chatId: string): void {
  for (const [id, e] of entries) if (e.info.chatId === chatId) entries.delete(id);
}
