import type { ChatPlan } from '@shared/ipc-types';
import { IconCheck } from '../icons';
import { timeAgo, useNow } from '../time';
import { Empty } from './Empty';

export function PlanPane({ chatId, plan }: { chatId: string | null; plan: ChatPlan | null }) {
  const now = useNow();
  if (!chatId) return <Empty title="No chat open">Open a chat to see its plan.</Empty>;
  if (!plan?.steps.length) {
    return <Empty title="No plan yet">For work with several steps, the AI keeps a checklist here and ticks it off as it goes.</Empty>;
  }
  const done = plan.steps.filter((s) => s.status === 'completed').length;
  return (
    <div className="pane-scroll">
      <div className="plan-head">
        <p className="pane-summary">
          {done} of {plan.steps.length} done
        </p>
        <span className="muted small">Updated {timeAgo(plan.updatedAt, now).toLowerCase()}</span>
      </div>
      <div className="plan-bar" role="progressbar" aria-valuemin={0} aria-valuemax={plan.steps.length} aria-valuenow={done}>
        <span style={{ width: `${(done / plan.steps.length) * 100}%` }} />
      </div>
      <ol className="plan-steps">
        {plan.steps.map((s, i) => (
          <li key={i} className={`plan-step ${s.status}`}>
            <span className="plan-mark" aria-hidden="true">
              {s.status === 'completed' ? <IconCheck size={12} /> : null}
            </span>
            <span className="plan-text">{s.content}</span>
            {s.status === 'in_progress' && <span className="plan-now">Now</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}
