import type { ChatPlan } from '@shared/ipc-types';
import { IconCheck } from './icons';

/** The chat's current plan under the latest answer, ticked off as the AI works: like a task list, not a tool card. */
export function PlanCard({ plan, working }: { plan: ChatPlan; working: boolean }) {
  const done = plan.steps.filter((s) => s.status === 'completed').length;
  return (
    <section className={`plan-card${working ? ' working' : ''}`} aria-label="Plan">
      <p className="plan-card-head">
        {done === plan.steps.length ? 'All steps done' : `${done} of ${plan.steps.length} steps done`}
      </p>
      <ol className="plan-card-steps">
        {plan.steps.map((s, i) => (
          <li key={i} className={`plan-card-step ${s.status}`}>
            <span className="plan-card-mark" aria-hidden="true">
              {s.status === 'completed' ? <IconCheck size={10} /> : null}
            </span>
            <span className="plan-card-text">{s.content}</span>
            <span className="sr-only">{s.status === 'completed' ? ' (done)' : s.status === 'in_progress' ? ' (in progress)' : ''}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
