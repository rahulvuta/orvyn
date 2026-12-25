import { Circle, CircleCheck, CircleSlash, Loader } from 'lucide-react';
import type { SessionTask } from '../shared/sessions.ts';

const STATES = {
  working: [Loader, 'Working'],
  waiting: [Circle, 'Waiting'],
  stopped: [CircleSlash, 'Not finished'],
  done: [CircleCheck, 'Done'],
} as const;
/** What a provider calls a subagent when nothing better is known. */
const PLAIN = ['Subagent', 'general-purpose'];
const ORDER = Object.keys(STATES);

export const doneOf = (tasks: SessionTask[]) => `${tasks.filter((t) => t.state === 'done').length} of ${tasks.length} done`;

/** The tasks of one session: what each is, who has it and how far it is. What goes on now comes first, then what is left, then the latest that is done. */
export function TaskRows({ tasks, max = Infinity, brief, shown, open }: { tasks: SessionTask[]; max?: number; /** For a small card. */ brief?: boolean; /** The subagent whose conversation is open. */ shown?: string; open?(id: string): void }) {
  const rows = [...tasks.filter((t) => t.state !== 'done'), ...tasks.filter((t) => t.state === 'done').toReversed()].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <ul className="session-tasks" data-brief={brief}>
      {rows.slice(0, max).map((t, i) => {
        const [Icon, state] = STATES[t.state], id = t.by?.id;
        const row = (
          <>
            <Icon aria-label={state} role="img" />
            <span className="grow">{t.title}</span>
            <small data-sub={!!t.by}>{!t.by ? (brief ? 'Main' : 'Main agent') : brief || PLAIN.includes(t.by.name) ? 'Subagent' : `Subagent, ${t.by.name}`}</small>
          </>
        );
        return (
          <li key={i} data-state={t.state} title={brief ? t.title : undefined}>
            {id && open ? <button className="quiet" aria-pressed={shown === id} title="Read its conversation" onClick={() => open(shown === id ? '' : id)}>{row}</button> : row}
          </li>
        );
      })}
    </ul>
  );
}
