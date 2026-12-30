import type { ChatPlan, PlanStatus, PlanStep } from '@shared/ipc-types';
import { getPlanJson, setPlanJson } from '../store/db';
import type { Tool } from '../tools/types';
import { emitPane } from './events';

const STATUSES: PlanStatus[] = ['pending', 'in_progress', 'completed'];
const MAX_STEPS = 20;

export function getPlan(chatId: string): ChatPlan | null {
  const raw = getPlanJson(chatId);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as ChatPlan;
    return Array.isArray(p.steps) ? p : null;
  } catch {
    return null;
  }
}

function stepsOf(input: Record<string, unknown>): PlanStep[] | string {
  if (!Array.isArray(input.steps) || !input.steps.length) return 'steps must be a non-empty list.';
  if (input.steps.length > MAX_STEPS) return `At most ${MAX_STEPS} steps.`;
  const steps: PlanStep[] = [];
  for (const raw of input.steps as unknown[]) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const content = typeof o.content === 'string' ? o.content.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    if (!content) return 'Every step needs content.';
    if (!STATUSES.includes(o.status as PlanStatus)) return `Every step needs a status: ${STATUSES.join(', ')}.`;
    steps.push({ content, status: o.status as PlanStatus });
  }
  return steps;
}

function progress(steps: PlanStep[]): string {
  const done = steps.filter((s) => s.status === 'completed').length;
  const now = steps.find((s) => s.status === 'in_progress');
  return `${done}/${steps.length} done${now ? ` · ${now.content}` : ''}`;
}

/** plan_update: a visible checklist for multi-step work, shown in the Plan pane. */
export function planTools(): Tool[] {
  return [
    {
      name: 'plan_update',
      title: 'Update plan',
      description:
        'Show the user a short plan for work with several steps; it appears in their Plan pane. Send the whole list every time, ' +
        'in order: short imperative steps, each pending, in_progress or completed, with exactly one in_progress while you work. ' +
        'Update it as steps finish. Skip it for quick answers and one-step jobs.',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_STEPS,
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'The step, at most about eight words.' },
                status: { type: 'string', enum: STATUSES },
              },
              required: ['content', 'status'],
              additionalProperties: false,
            },
          },
        },
        required: ['steps'],
        additionalProperties: false,
      },
      summarize: (i) => {
        const steps = stepsOf(i);
        return typeof steps === 'string' ? 'Plan' : `Plan: ${progress(steps)}`;
      },
      run: async (i, ctx) => {
        const steps = stepsOf(i);
        if (typeof steps === 'string') return { text: steps, isError: true };
        if (!ctx.chatId) return { text: 'There is no chat to keep a plan for.', isError: true };
        const plan: ChatPlan = { steps, updatedAt: Date.now() };
        setPlanJson(ctx.chatId, JSON.stringify(plan));
        emitPane({ type: 'plan', chatId: ctx.chatId, plan });
        return { text: `Plan saved (${progress(steps)}).` };
      },
    },
  ];
}
