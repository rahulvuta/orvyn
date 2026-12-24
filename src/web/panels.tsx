import { Fragment, memo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import { ArrowUp, FileCode2, Square, TriangleAlert, Unlink } from 'lucide-react';
import { parseDiff, type DiffFile } from './diff.ts';
import { Mark } from './ui.tsx';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { NAMES, type Agent, type Approval, type Change, type LogEvent, type Project, type Provider, type ProviderInfo, type Role, type State } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { ModelRules } from './auto.tsx';
import { ContextTab } from './context.tsx';
import { spent } from '../shared/budget.ts';
import { AgentBudgetReached, Budget, BudgetField, budgetOf, stopForGood } from './budget.tsx';
import { overlapNotes, type Note } from './notes.ts';

export { overlapNotes };

/** Runs an action once at a time and keeps its error next to the button that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    run,
    error: error && (
      <p className="error" role="alert">
        {error}
      </p>
    ),
  };
}

export function OpenProject({ project, onDone }: { project: Project | null; onDone(): void }) {
  const picker = (
    window as Window & {
      webkit?: { messageHandlers?: { chooseRepository?: { postMessage(value: null): Promise<string | null> } } };
    }
  ).webkit?.messageHandlers?.chooseRepository;
  const [path, setPath] = useState(project?.path ?? '');
  const [setupCommand, setSetup] = useState(project?.setupCommand ?? '');
  const [checkCommand, setCheck] = useState(project?.checkCommand ?? '');
  const { busy, run, error } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('project', { path, setupCommand, checkCommand });
      onDone();
    });
  };
  return (
    <form className="scroll" onSubmit={submit}>
      <h2>{project ? 'Repository' : 'Open a repository'}</h2>
      <div className="row">
        <label htmlFor="repo-folder" className="grow">
          Folder
        </label>
        {picker && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const folder = await picker.postMessage(null);
                if (folder) setPath(folder);
              })
            }
          >
            Browse…
          </button>
        )}
      </div>
      <input
        id="repo-folder"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/Users/you/projects/shop"
        autoFocus
        spellCheck={false}
        className="code"
      />
      <label>
        Setup command (optional)
        <input
          value={setupCommand}
          onChange={(e) => setSetup(e.target.value)}
          placeholder="npm ci"
          spellCheck={false}
          className="code"
        />
        <small>Runs on your Mac in each agent's new worktree before it starts.</small>
      </label>
      <label>
        Check command
        <input
          value={checkCommand}
          onChange={(e) => setCheck(e.target.value)}
          placeholder="npm test"
          spellCheck={false}
          className="code"
        />
        <small>Must pass before anything lands. It runs code your agents wrote, on your Mac.</small>
      </label>
      {error}
      <button className="primary" disabled={busy || !path.trim()}>
        {project ? 'Save' : 'Open'}
      </button>
    </form>
  );
}

export { NAMES };

export function NewAgent({ role: first = 'worker', onDone }: { role?: string; onDone(id: string): void }) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [provider, setProvider] = useState<Provider | 'auto'>('claude');
  const [model, setModel] = useState('');
  const [task, setTask] = useState('');
  const [budget, setBudget] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const [roleId, setRoleId] = useState(first);
  const { busy, run, error } = useAction();
  const checking = useAction();
  const check = () =>
    checking.run(async () => {
      const [found, now, r] = await Promise.all([
        get<ProviderInfo[]>('providers'),
        get<State>('state'),
        get<{ roles: Role[] }>('roles'),
      ]);
      setRoles(r.roles);
      const initial = r.roles.find((x) => x.id === first);
      if (initial?.provider) {
        setProvider(initial.provider);
        setModel(initial.model);
      } else if (initial?.model === 'auto') setProvider('auto');
      setProviders(found);
      setState(now);
      if (!initial?.provider && initial?.model !== 'auto' && found.find((p) => p.provider === provider)?.problem)
        setProvider(found.find((p) => !p.problem)?.provider ?? provider);
    });
  useEffect(() => {
    void check();
  }, []);
  const role = roles.find((r) => r.id === roleId);
  const plans = roleId === 'project-manager';
  const choose = (id: string) => {
    const next = roles.find((r) => r.id === id);
    setRoleId(id);
    if (next?.provider || next?.model === 'auto') setProvider(next.provider ?? 'auto');
    setModel(next?.model ?? '');
  };
  const info = providers?.find((p) => p.provider === provider);
  const auto = provider === 'auto' || model === 'auto';
  const chosen = auto ? 'auto' : (info?.models.find((m) => m.id === model)?.id ?? info?.models[0]?.id ?? '');
  const ready = provider === 'auto' ? providers?.some((p) => !p.problem) : info && !info.problem;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () =>
      onDone((await post<{ id: string }>('agents', { provider, model: chosen, task, role: roleId, budget: budgetOf(budget) })).id),
    );
  };
  return (
    <form className="scroll" onSubmit={submit}>
      <label>
        {plans ? 'Goal' : 'Task'}
        <textarea
          value={task}
          onChange={(e) => setTask(e.target.value)}
          rows={6}
          autoFocus
          placeholder={
            plans ? 'Say what you want to have, or ask a question about it.' : 'Say what should be different when it is done.'
          }
        />
        {plans && (
          <small>
            It reads the code, talks it through with you and proposes a plan. It changes no files, and nothing starts until you
            approve.
          </small>
        )}
      </label>
      <label>
        Role
        <select value={roleId} onChange={(e) => choose(e.target.value)}>
          {!roles.length && <option value={roleId}>Loading…</option>}
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        {role && (
          <small>
            {role.access === 'read'
              ? 'Read-only: its file edits are refused. A Codex command you allow can still change files.'
              : 'May edit files in its own worktree.'}
          </small>
        )}
      </label>
      <fieldset>
        <legend>Provider</legend>
        {(['auto', 'claude', 'codex'] as const).map((p) => (
          <label key={p} className="choice">
            <input
              type="radio"
              name="provider"
              checked={provider === p}
              onChange={() => {
                setProvider(p);
                if (provider === 'auto') setModel('');
              }}
            />
            {p === 'auto' ? 'Auto' : NAMES[p]}
          </label>
        ))}
      </fieldset>
      {!providers && !checking.error && <p className="muted">Checking Claude Code and Codex</p>}
      {checking.error}
      {(info?.problem || (provider === 'auto' && providers && !ready)) && (
        <p className="error">
          {info?.problem ?? providers?.map((p) => p.problem).join(' ')}{' '}
          <button type="button" className="quiet" disabled={checking.busy} onClick={check}>
            Check again
          </button>
        </p>
      )}
      {info && !info.problem && (
        <label>
          Model
          <select value={chosen} onChange={(e) => setModel(e.target.value)}>
            <option value="auto">Auto</option>
            {info.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {auto && <ModelRules providers={providers ?? []} only={provider === 'auto' ? undefined : provider} />}
      <BudgetField text={budget} onChange={setBudget} />
      <p className="muted">
        {state?.target?.landed
          ? 'It starts from the landed code, in its own worktree.'
          : 'It starts from your last commit, in its own worktree.'}
        {!!state?.target?.behind && (
          <strong>
            {' '}
            Your branch has {state.target.behind} {state.target.behind === 1 ? 'commit' : 'commits'} that the landed code does not.
          </strong>
        )}
        {state?.dirty && <strong> Your uncommitted edits are not included.</strong>}
      </p>
      {error}
      <div className="row actions">
        <button className="primary" disabled={busy || !task.trim() || !chosen || !ready || budgetOf(budget) === undefined}>
          Start agent
        </button>
      </div>
    </form>
  );
}

const KIND = { command: 'wants to run', files: 'wants to change', tool: 'wants to use', outside: 'wants to use an outside tool', network: 'wants to reach' };

/** What allowing it means, in words. */
export function Consequence({ approval: p, agent }: { approval: Approval; agent?: Agent }) {
  return (
    <>
        {p.kind === 'outside' ? (
          <>
            The tool runs outside Orvyn and can do whatever its server can.
            {agent?.access === 'read' && ' Its role is read-only, but that does not hold for an outside tool you allow.'}
          </>
        ) : p.kind === 'network' ? (
          <>Its commands can reach this host until its session ends, and can send it anything they can read.</>
        ) : p.kind === 'command' && agent?.provider === 'claude' ? (
          <>
            In <span className="code">{p.cwd}</span>, in a sandbox: it can write only {agent.access === 'read' ? 'in temporary folders, not here' : 'here and in temporary folders'}.
            It can still read most of your files and reach servers running on this Mac.
          </>
        ) : (
          <>
            In <span className="code">{p.cwd}</span>
            {p.kind === 'command' && (
              <>
                , but if you allow it, it can reach anything on your Mac that you can.
                {agent?.access === 'read' && ' Its role is read-only, but that does not hold for a command you allow.'}
              </>
            )}
          </>
        )}
    </>
  );
}

export function ApprovalCard({ approval: p, agent }: { approval: Approval; agent?: Agent }) {
  const { busy, run, error } = useAction();
  const decide = (allow: boolean) => run(() => post(`approvals/${p.id}`, { allow }));
  return (
    <article className="approval">
      <p>
        <strong>{agent?.name}</strong> {KIND[p.kind]}
      </p>
      <pre>{p.action}</pre>
      {p.reason && <p>Its reason: {p.reason}</p>}
      <p className="muted">
        <Consequence approval={p} agent={agent} />
      </p>
      {error}
      <div className="row">
        <button disabled={busy} onClick={() => decide(false)}>
          Decline
        </button>
        <button className="needs" disabled={busy} onClick={() => decide(true)}>
          Allow once
        </button>
      </div>
    </article>
  );
}

/** What a provider said, as formatted text. */
export function Reply({ provider, text, children }: { provider: Provider; text: string; children?: ReactNode }) {
  return (
    <div className="entry response">
      <Mark provider={provider} />
      <div>
        <Markdown
          remarkPlugins={[gfm]}
          skipHtml
          components={{
            img: ({ alt }) => <span>{alt}</span>,
            a: ({ href, children }) =>
              href && /^https?:/.test(href) ? (
                <a href={href} target="_blank" rel="noreferrer">
                  {children}
                </a>
              ) : (
                <span>{children}</span>
              ),
          }}
        >
          {text}
        </Markdown>
        {children}
      </div>
    </div>
  );
}

const drafts = new Map<string, string>();
/** Where you write to a session. Text you have not sent is kept under `draft` while Orvyn is open. */
export function Composer({
  draft,
  label,
  placeholder = label,
  rows = 1,
  hint,
  disabled = false,
  onSend,
  onFocus,
  children,
}: {
  draft: string;
  label: string;
  placeholder?: string;
  rows?: number;
  hint?: string;
  disabled?: boolean;
  onSend(text: string): Promise<unknown>;
  onFocus?(): void;
  children?: ReactNode;
}) {
  const [text, setText] = useState(drafts.get(draft) ?? '');
  const { busy, run, error } = useAction();
  const send = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await onSend(text);
      drafts.delete(draft);
      setText('');
    });
  };
  return (
    <>
      {error}
      <form className="foot" onSubmit={send}>
        <textarea
          aria-label={label}
          rows={rows}
          value={text}
          disabled={busy || disabled}
          onFocus={onFocus}
          onChange={(e) => {
            drafts.set(draft, e.target.value);
            setText(e.target.value);
          }}
          placeholder={placeholder}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="row">
          {children}
          <span className="grow" />
          {hint && <small>{hint}</small>}
          <button title="Send (⌘ Enter)" aria-label="Send" className="primary send" disabled={busy || disabled || !text.trim()}>
            <ArrowUp size={16} />
          </button>
        </div>
      </form>
    </>
  );
}

const Entry = memo(function Entry({ e, provider }: { e: LogEvent; provider: Provider }) {
  const time = <time>{new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>;
  const d = e.data;
  switch (e.type) {
    case 'user':
      return (
        <div className="entry you" data-line={d.fromId && 'message'}>
          <span className="muted">
            {d.from ?? 'You'}
            {d.fromId && `, ${d.kind} ${d.id}${d.replyTo ? `, answering ${d.replyTo}` : ''}`}
          </span>
          <p>{d.text}</p>
          {time}
        </div>
      );
    case 'message':
      return (
        <div className="entry you" data-line="message">
          <span className="muted">
            To {d.to}, {d.kind} {d.id}
            {d.replyTo && `, answering ${d.replyTo}`}
          </span>
          <p>{d.text}</p>
          {time}
        </div>
      );
    case 'review':
      return d.verdict ? (
        <div className="entry you" data-line="review">
          <span className="muted">
            {d.verdict === 'approved' ? 'Approved' : 'Asked for changes in'} #{d.change} by {d.to}
          </span>
          <p>{d.text}</p>
          {time}
        </div>
      ) : (
        <p className="entry muted">
          Reviewing #{d.change} by {d.to}
        </p>
      );
    case 'text':
      return (
        <Reply provider={provider} text={d.text}>
          {time}
        </Reply>
      );
    // Starting, continuing and asking are already visible as what happens next.
    case 'status':
      return d.detail && d.detail !== 'Needs your approval' && !(d.from && ['queued', 'running'].includes(d.to)) ? (
        <p className="entry muted">{d.detail}</p>
      ) : null;
    case 'approval':
      return d.state === 'pending' ? null : (
        <p className="entry muted">
          {{ allowed: 'You allowed', declined: 'You declined', expired: 'Expired without an answer' }[d.state as string]}:{' '}
          <span className="code">{d.action}</span>
        </p>
      );
    case 'tool':
      return (
        <details className="entry tool" data-state={d.state}>
          <summary>
            <span className="code">{d.summary}</span>{' '}
            <span className="muted">
              {{ started: 'running', ok: 'done', failed: 'failed', cut: 'did not finish' }[d.state as string]}
            </span>
          </summary>
          <pre>{d.output || 'No output.'}</pre>
        </details>
      );
    case 'change':
      return !d.state && d.review ? (
        <p className="entry muted">
          Change #{d.id}: {d.detail}
        </p>
      ) : d.state && d.state !== 'validating' ? (
        <p className="entry muted">
          Change #{d.id} {d.state}
          {d.detail && `: ${d.detail}`}
        </p>
      ) : null;
    default:
      return null;
  }
});

/** A tool is logged when it starts and when it ends; show it once, where it started. */
function collapse(events: LogEvent[]) {
  const ends = new Map(events.filter((e) => e.type === 'tool' && e.data.state !== 'started').map((e) => [e.data.id, e]));
  const starts = new Set(events.filter((e) => e.type === 'tool' && e.data.state === 'started').map((e) => e.data.id));
  const turnEnd =
    events.findLast(
      (e) =>
        e.type === 'status' && (!['queued', 'running', 'waiting'].includes(e.data.to) || /^(Interrupted|Reached)/.test(e.data.detail ?? '')),
    )?.id ?? 0;
  const open = (e: LogEvent): LogEvent => (e.id < turnEnd ? { ...e, data: { ...e.data, state: 'cut' } } : e);
  return events.flatMap((e) =>
    e.type !== 'tool' ? [e] : e.data.state === 'started' ? [ends.get(e.data.id) ?? open(e)] : starts.has(e.data.id) ? [] : [e],
  );
}

export const count = (n: number) => n.toLocaleString('en-US');

export function Inspector({
  embedded = false,
  agent,
  label,
  approvals,
  changes,
  live,
  typing,
  overlaps,
}: {
  embedded?: boolean;
  agent: Agent;
  changes: Change[];
  label: Label;
  approvals: Approval[];
  live: LogEvent[];
  typing: string;
  overlaps: Note[];
}) {
  const [past, setPast] = useState<LogEvent[] | null>(null);
  const [tab, setTab] = useState<'activity' | 'changes' | 'context'>('activity');
  const loading = useAction();
  const { busy, run, error } = useAction();
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    void loading.run(async () => setPast(await get(`agents/${agent.id}/history`)));
  }, []);

  const last = past?.at(-1)?.id ?? 0;
  const events = past ? [...past, ...live.filter((e) => e.agentId === agent.id && e.id > last)] : [];
  useLayoutEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  });

  const busyTurn = agent.status === 'running' || approvals.length > 0;
  return (
    <>
      {!embedded && (
        <section className="head">
          <h2>
            {agent.name}{' '}
            <span className="status" data-tone={label.tone}>
              {label.text}
            </span>
          </h2>
          <p className="muted">
            {agent.role} version {agent.roleVersion}
            {agent.access === 'read' && ', read-only'}. {agent.model} on <span className="code">{agent.branch}</span>
          </p>
          <p className="muted">
            {agent.usage
              ? `${count(agent.usage.input)} tokens in (${count(agent.usage.cached)} from cache), ${count(agent.usage.output)} out`
              : 'No token usage reported yet'}
          </p>
          {agent.status !== 'canceled' && <Budget path={`agents/${agent.id}`} budget={agent.budget} used={spent(agent.usage)} />}
          <div className="row">
            <button aria-pressed={tab === 'activity'} className="tab" onClick={() => setTab('activity')}>
              Activity
            </button>
            <button aria-pressed={tab === 'changes'} className="tab" onClick={() => setTab('changes')}>
              Changes
            </button>
            <button aria-pressed={tab === 'context'} className="tab" onClick={() => setTab('context')}>
              Context
            </button>
            <span className="grow" />
            {busyTurn && (
              <button disabled={busy} onClick={() => run(() => post(`agents/${agent.id}/interrupt`))}>
                Interrupt
              </button>
            )}
            {agent.status !== 'canceled' && (
              <button
                className="danger"
                disabled={busy}
                onClick={() => run(() => stopForGood(agent))}
              >
                Stop
              </button>
            )}
          </div>
        </section>
      )}
      {overlaps.length > 0 && (
        <details className="overlaps" data-tone={overlaps[0].tone} role="status">
          <summary>
            {overlaps[0].tone === 'bad' ? <Unlink /> : <TriangleAlert />}
            <span className="grow">{overlaps[0].text}</span>
            {overlaps.length > 1 && <small>+{overlaps.length - 1}</small>}
          </summary>
          {overlaps.map((n, i) => (
            <Fragment key={i}>
              {i > 0 && <p data-tone={n.tone}>{n.text}</p>}
              {/* The sentence holds up to three names itself. */}
              {n.names && n.names.length > 3 && (
                <ul>
                  {n.names.map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              )}
              {n.test && (
                <figure>
                  <figcaption className="code">{n.test.path}</figcaption>
                  <pre>{n.test.text}</pre>
                </figure>
              )}
            </Fragment>
          ))}
          <small>Nothing has landed yet. Both agents know. Whoever lands second is tested with the other's code.</small>
        </details>
      )}
      {tab === 'context' ? (
        <ContextTab agent={agent} />
      ) : tab === 'changes' ? (
        <Changes
          agent={agent}
          busy={busyTurn}
          submitted={changes.some((c) => ['submitted', 'validating', 'awaiting'].includes(c.state))}
        />
      ) : (
        <div
          className="scroll log"
          ref={list}
          tabIndex={0}
          aria-label="Activity"
          onScroll={(e) => {
            const t = e.currentTarget;
            follow.current = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
          }}
        >
          {loading.error}
          {!past && !loading.error && <small>Loading conversation…</small>}
          {past && !events.some((e) => e.type === 'user') && (
            <div className="entry you">
              <p>{agent.task}</p>
            </div>
          )}
          {collapse(events).map((e) => (
            <Entry provider={agent.provider} key={e.id} e={e} />
          ))}
          {typing && <p className="entry said typing">{typing}</p>}
          {agent.status === 'running' && !typing && <p className="entry thinking">{agent.activity}</p>}
          {approvals.map((p) => (
            <ApprovalCard key={p.id} approval={p} agent={agent} />
          ))}
          <AgentBudgetReached agent={agent} />
        </div>
      )}
      {error}
      {agent.status === 'canceled' ? (
        <p className="foot muted">
          {agent.worktree ? (
            <>
              Its changes are kept in <span className="code">{agent.worktree}</span>
            </>
          ) : (
            'It left no changes.'
          )}
        </p>
      ) : (
        <Composer
          draft={agent.id}
          label={`Message ${agent.name}`}
          placeholder={agent.status === 'disconnected' ? 'Send a message to continue. It remembers the conversation.' : undefined}
          rows={embedded ? 1 : 2}
          hint={embedded ? undefined : busyTurn ? 'Queued until this turn ends' : '⌘ Enter sends'}
          onSend={async (text) => {
            await post(`agents/${agent.id}/message`, { text });
            follow.current = true;
          }}
        >
          <small className="model" title={agent.chosen ? `${agent.model}. Auto: ${agent.chosen}` : agent.model}>
            {agent.model}
          </small>
          {embedded && busyTurn && (
            <button
              type="button"
              className="quiet"
              title="Interrupt"
              aria-label="Interrupt"
              disabled={busy}
              onClick={() => run(() => post('agents/' + agent.id + '/interrupt'))}
            >
              <Square size={13} />
            </button>
          )}
        </Composer>
      )}
    </>
  );
}

function Changes({ agent, busy, submitted }: { agent: Agent; busy: boolean; submitted: boolean }) {
  const [diff, setDiff] = useState<string | null>(null);
  const [summary, setSummary] = useState(agent.task.split('\n')[0].slice(0, 100));
  const loading = useAction();
  const submitting = useAction();
  useEffect(() => {
    void loading.run(async () => setDiff((await get<{ diff: string }>(`agents/${agent.id}/diff`)).diff));
  }, [agent.status, agent.activity, agent.base]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void submitting.run(() => post(`agents/${agent.id}/submit`, { summary }));
  };
  return (
    <div className="scroll">
      {loading.error}
      {diff === '' && <p className="muted">No changes yet.</p>}
      {diff && agent.access === 'read' && (
        <p className="muted">A read-only role cannot submit changes. A command you allowed must have written these.</p>
      )}
      {diff && agent.access === 'write' && (
        <form className="submit" onSubmit={submit}>
          <label>
            What this change does
            <input value={summary} onChange={(e) => setSummary(e.target.value)} />
          </label>
          {submitting.error}
          <div className="row">
            <button className="primary" disabled={busy || submitting.busy || !summary.trim()}>
              {submitted ? 'Submit again' : 'Submit to merge line'}
            </button>
            {busy && <small>Wait until {agent.name} finishes its turn.</small>}
          </div>
        </form>
      )}
      {diff && <Diff diff={diff} />}
    </div>
  );
}

/** One file's part of a diff, with the line numbers of both sides. */
export function FileDiff({ file }: { file: DiffFile }) {
  const LIMIT = 3000;
  return (
    <>
      <pre className="diff">
        {file.lines.slice(0, LIMIT).map((l, i) => (
          <span key={i} data-line={l.kind}>
            <i>{l.old}</i>
            <i>{l.new}</i>
            <b>{l.kind === '+' || l.kind === '-' ? l.kind : ''}</b>
            {(l.kind === '@' ? l.text || '⋯' : l.text) + '\n'}
          </span>
        ))}
      </pre>
      {file.lines.length > LIMIT && (
        <p className="muted">
          Showing the first {count(LIMIT)} of {count(file.lines.length)} lines.
        </p>
      )}
    </>
  );
}

export const Stat = ({ added, removed }: { added: number; removed: number }) => (
  <span className="stat">
    <span>+{added}</span> <span>−{removed}</span>
  </span>
);

export function Diff({ diff }: { diff: string }) {
  return (
    <>
      {parseDiff(diff).map((file) => (
        <section className="file-diff" key={file.path}>
          <h4>
            <FileCode2 />
            <span className="grow">{file.path}</span>
            <Stat added={file.added} removed={file.removed} />
          </h4>
          <FileDiff file={file} />
        </section>
      ))}
    </>
  );
}
