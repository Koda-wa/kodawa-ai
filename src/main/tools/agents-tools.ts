import { maskSecrets } from '@shared/mask';
import type { HelperTask, Tool } from './types';

export const MAX_HELPERS = 6;

function tasksOf(input: Record<string, unknown>): HelperTask[] | string {
  if (!Array.isArray(input.tasks) || input.tasks.length === 0) return 'tasks must be a non-empty list.';
  if (input.tasks.length > MAX_HELPERS) return `At most ${MAX_HELPERS} tasks per call.`;
  const tasks: HelperTask[] = [];
  for (const t of input.tasks as unknown[]) {
    const o = (t ?? {}) as Record<string, unknown>;
    if (typeof o.title !== 'string' || typeof o.prompt !== 'string' || !o.prompt.trim()) return 'Every task needs a title and a prompt.';
    tasks.push({ title: o.title.trim().slice(0, 60) || 'Helper', prompt: o.prompt });
  }
  return tasks;
}

/** Ultracode: the model splits a big job into parts and runs a helper agent on each, all at once. */
export function agentTools(): Tool[] {
  return [
    {
      name: 'agents_run',
      title: 'Run helper agents',
      description:
        'Split a big job into independent parts and run a helper agent on each part at the same time. Every helper has your tools ' +
        'and permissions but none of this chat, and returns a short report. Write each prompt as a complete brief: the goal, the ' +
        'files, folders or URLs involved, and what done looks like. Good for research across several sources, changes to separate ' +
        `files, or an independent review of finished work. Not for small jobs. Up to ${MAX_HELPERS} tasks per call; parts that ` +
        'depend on each other go in separate calls, one after the other.',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_HELPERS,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Two to five words, shown to the user.' },
                prompt: { type: 'string', description: 'The full, self-contained brief for this helper.' },
              },
              required: ['title', 'prompt'],
              additionalProperties: false,
            },
          },
        },
        required: ['tasks'],
        additionalProperties: false,
      },
      summarize: (i) => {
        const tasks = tasksOf(i);
        return typeof tasks === 'string' ? 'Helper agents' : `${tasks.length} helper${tasks.length === 1 ? '' : 's'}: ${tasks.map((t) => t.title).join(', ')}`;
      },
      run: async (i, ctx) => {
        const tasks = tasksOf(i);
        if (typeof tasks === 'string') return { text: tasks, isError: true };
        if (!ctx.spawn) return { text: 'Helper agents are not available in this chat.', isError: true };
        const spawn = ctx.spawn;
        const settled = await Promise.allSettled(tasks.map((t) => spawn(t)));
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let cacheWriteTokens = 0;
        const reports = settled.map((s, n) => {
          const title = tasks[n]?.title ?? 'Helper';
          if (s.status === 'rejected') return `## ${title}\nFailed: ${maskSecrets(String((s.reason as Error)?.message ?? s.reason))}`;
          inputTokens += s.value.inputTokens;
          outputTokens += s.value.outputTokens;
          cacheReadTokens += s.value.cacheReadTokens ?? 0;
          cacheWriteTokens += s.value.cacheWriteTokens ?? 0;
          return `## ${title}\n${s.value.text || '(no report)'}`;
        });
        if (ctx.signal.aborted) throw new Error('aborted');
        const text = reports.join('\n\n');
        return { text, detail: text.slice(0, 8000), usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } };
      },
    },
  ];
}
