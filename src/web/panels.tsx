import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { Agent, Approval, LogEvent, Project, Provider, ProviderInfo, State } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';

/** Runs an action once at a time and keeps its error next to the button that caused it. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return { busy, run, error: error && <p className="error" role="alert">{error}</p> };
}

export function OpenProject({ project, onDone }: { project: Project | null; onDone(): void }) {
  const [path, setPath] = useState(project?.path ?? '');
  const [setupCommand, setSetup] = useState(project?.setupCommand ?? '');
  const { busy, run, error } = useAction();
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => { await post('project', { path, setupCommand }); onDone(); }); };
  return (
    <form className="scroll" onSubmit={submit}>
      <h2>{project ? 'Repository' : 'Open a repository'}</h2>
      <label>Folder<input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/projects/shop" autoFocus spellCheck={false} className="code" /></label>
      <label>Setup command (optional)<input value={setupCommand} onChange={(e) => setSetup(e.target.value)} placeholder="npm ci" spellCheck={false} className="code" />
        <small>Runs on your Mac in each agent's new worktree before it starts.</small></label>
      {error}
      <button className="primary" disabled={busy || !path.trim()}>{project ? 'Save' : 'Open'}</button>
    </form>
  );
}

const NAMES: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex' };

export function NewAgent({ onDone }: { onDone(id: string): void }) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [provider, setProvider] = useState<Provider>('claude');
  const [model, setModel] = useState('');
  const [task, setTask] = useState('');
  const { busy, run, error } = useAction();
  const checking = useAction();
  const check = () => checking.run(async () => {
    const [found, state] = await Promise.all([get<ProviderInfo[]>('providers'), get<State>('state')]);
    setProviders(found); setDirty(state.dirty);
    if (found.find((p) => p.provider === provider)?.problem) setProvider(found.find((p) => !p.problem)?.provider ?? provider);
  });
  useEffect(() => { void check(); }, []);
  const info = providers?.find((p) => p.provider === provider);
  const chosen = info?.models.find((m) => m.id === model)?.id ?? info?.models[0]?.id ?? '';
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => onDone((await post<{ id: string }>('agents', { provider, model: chosen, task })).id)); };
  return (
    <form className="scroll" onSubmit={submit}>
      <h2>Add agent</h2>
      <label>Task<textarea value={task} onChange={(e) => setTask(e.target.value)} rows={6} autoFocus placeholder="Say what should be different when it is done." /></label>
      <fieldset><legend>Provider</legend>
        {(['claude', 'codex'] as const).map((p) => <label key={p} className="choice"><input type="radio" name="provider" checked={provider === p} onChange={() => setProvider(p)} />{NAMES[p]}</label>)}
      </fieldset>
      {!providers && !checking.error && <p className="muted">Checking Claude Code and Codex</p>}
      {checking.error}
      {info?.problem && <p className="error">{info.problem} <button type="button" className="quiet" disabled={checking.busy} onClick={check}>Check again</button></p>}
      {info && !info.problem && <label>Model<select value={chosen} onChange={(e) => setModel(e.target.value)}>{info.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>}
      <p className="muted">It starts from your last commit in its own worktree.{dirty && <strong> Your uncommitted edits are not included.</strong>}</p>
      {error}
      <button className="primary" disabled={busy || !task.trim() || !chosen || !!info?.problem}>Start agent</button>
    </form>
  );
}

const KIND = { command: 'wants to run', files: 'wants to change', tool: 'wants to use' };

export function ApprovalCard({ approval: p, name }: { approval: Approval; name?: string }) {
  const { busy, run, error } = useAction();
  const decide = (allow: boolean) => run(() => post(`approvals/${p.id}`, { allow }));
  return (
    <article className="approval">
      <p><strong>{name}</strong> {KIND[p.kind]}</p>
      <pre>{p.action}</pre>
      {p.reason && <p>Its reason: {p.reason}</p>}
      <p className="muted">In <span className="code">{p.cwd}</span>{p.kind === 'command' && <>, but if you allow it, it can reach anything on your Mac that you can.</>}</p>
      {error}
      <div className="row"><button disabled={busy} onClick={() => decide(false)}>Decline</button><button className="needs" disabled={busy} onClick={() => decide(true)}>Allow once</button></div>
    </article>
  );
}

function Entry({ e }: { e: LogEvent }) {
  const d = e.data;
  switch (e.type) {
    case 'user': return <div className="entry you"><span className="muted">You</span><p>{d.text}</p></div>;
    case 'text': return <p className="entry said">{d.text}</p>;
    // Starting, continuing and asking are already visible as what happens next.
    case 'status': return d.detail && d.detail !== 'Needs your approval' && !(d.from && ['queued', 'running'].includes(d.to)) ? <p className="entry muted">{d.detail}</p> : null;
    case 'approval': return d.state === 'pending' ? null : <p className="entry muted">{{ allowed: 'You allowed', declined: 'You declined', expired: 'Expired without an answer' }[d.state as string]}: <span className="code">{d.action}</span></p>;
    case 'tool': return (
      <details className="entry tool" data-state={d.state}>
        <summary><span className="code">{d.summary}</span> <span className="muted">{{ started: 'running', ok: 'done', failed: 'failed', cut: 'did not finish' }[d.state as string]}</span></summary>
        <pre>{d.output || 'No output.'}</pre>
      </details>
    );
    default: return null;
  }
}

/** A tool is logged when it starts and when it ends; show it once, where it started. */
function collapse(events: LogEvent[]) {
  const ends = new Map(events.filter((e) => e.type === 'tool' && e.data.state !== 'started').map((e) => [e.data.id, e]));
  const starts = new Set(events.filter((e) => e.type === 'tool' && e.data.state === 'started').map((e) => e.data.id));
  const turnEnd = events.findLast((e) => e.type === 'status' && (!['queued', 'running', 'waiting'].includes(e.data.to) || e.data.detail?.startsWith('Interrupted')))?.id ?? 0;
  const open = (e: LogEvent): LogEvent => e.id < turnEnd ? { ...e, data: { ...e.data, state: 'cut' } } : e;
  return events.flatMap((e) => e.type !== 'tool' ? [e] : e.data.state === 'started' ? [ends.get(e.data.id) ?? open(e)] : starts.has(e.data.id) ? [] : [e]);
}

const count = (n: number) => n.toLocaleString('en-US');

export function Inspector({ agent, label, approvals, live, typing }: { agent: Agent; label: Label; approvals: Approval[]; live: LogEvent[]; typing: string }) {
  const [past, setPast] = useState<LogEvent[] | null>(null);
  const [tab, setTab] = useState<'activity' | 'changes'>('activity');
  const [text, setText] = useState('');
  const loading = useAction();
  const { busy, run, error } = useAction();
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => { void loading.run(async () => setPast(await get(`agents/${agent.id}/history`))); }, []);

  const last = past?.at(-1)?.id ?? 0;
  const events = past ? [...past, ...live.filter((e) => e.agentId === agent.id && e.id > last)] : [];
  useLayoutEffect(() => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; });

  const busyTurn = agent.status === 'running' || approvals.length > 0;
  const send = (e: FormEvent) => { e.preventDefault(); void run(async () => { await post(`agents/${agent.id}/message`, { text }); setText(''); follow.current = true; }); };
  return (
    <>
      <section className="head">
        <h2>{agent.name} <span className="status" data-tone={label.tone}>{label.text}</span></h2>
        <p className="muted">{agent.model} on <span className="code">{agent.branch}</span></p>
        <p className="muted">{agent.usage ? `${count(agent.usage.input)} tokens in (${count(agent.usage.cached)} from cache), ${count(agent.usage.output)} out` : 'No token usage reported yet'}</p>
        <div className="row">
          <button aria-pressed={tab === 'activity'} className="tab" onClick={() => setTab('activity')}>Activity</button>
          <button aria-pressed={tab === 'changes'} className="tab" onClick={() => setTab('changes')}>Changes</button>
          <span className="grow" />
          {busyTurn && <button disabled={busy} onClick={() => run(() => post(`agents/${agent.id}/interrupt`))}>Interrupt</button>}
          {agent.status !== 'canceled' && <button className="danger" disabled={busy} onClick={() => { if (confirm(`Stop ${agent.name} for good? Its changes are kept, but it can't be continued.`)) void run(() => post(`agents/${agent.id}/stop`)); }}>Stop</button>}
        </div>
      </section>
      {tab === 'changes' ? <Changes agent={agent} /> : (
        <div className="scroll log" ref={list} tabIndex={0} aria-label="Activity" onScroll={(e) => { const t = e.currentTarget; follow.current = t.scrollHeight - t.scrollTop - t.clientHeight < 40; }}>
          {loading.error}
          {collapse(events).map((e) => <Entry key={e.id} e={e} />)}
          {typing && <p className="entry said">{typing}</p>}
          {approvals.map((p) => <ApprovalCard key={p.id} approval={p} name={agent.name} />)}
        </div>
      )}
      {error}
      {agent.status === 'canceled' ? <p className="foot muted">{agent.worktree ? <>Its changes are kept in <span className="code">{agent.worktree}</span></> : 'It left no changes.'}</p> : (
        <form className="foot" onSubmit={send}>
          <textarea aria-label={`Message ${agent.name}`} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={agent.status === 'disconnected' ? 'Send a message to continue. It remembers the conversation.' : `Message ${agent.name}`}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          <div className="row"><small className="muted grow">{busyTurn ? 'It will read this when the current turn ends.' : '⌘ Enter sends'}</small><button className="primary" disabled={busy || !text.trim()}>Send</button></div>
        </form>
      )}
    </>
  );
}

function Changes({ agent }: { agent: Agent }) {
  const [diff, setDiff] = useState<string | null>(null);
  const { run, error } = useAction();
  useEffect(() => { void run(async () => setDiff((await get<{ diff: string }>(`agents/${agent.id}/diff`)).diff)); }, [agent.status, agent.activity]);
  const lines = (diff ?? '').split('\n');
  const LIMIT = 3000;
  return (
    <div className="scroll">
      {error}
      {diff === '' && <p className="muted">No changes yet.</p>}
      {diff && <pre className="diff">{lines.slice(0, LIMIT).map((l, i) => <span key={i} data-line={l.startsWith('diff ') ? 'file' : /^(\+\+\+|---|index |new file|deleted file)/.test(l) ? 'meta' : l[0]}>{l + '\n'}</span>)}</pre>}
      {lines.length > LIMIT && <p className="muted">Showing the first {count(LIMIT)} of {count(lines.length)} lines. The rest is in <span className="code">{agent.worktree}</span></p>}
    </div>
  );
}
