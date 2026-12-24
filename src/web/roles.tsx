import { useEffect, useState, type FormEvent } from 'react';
import type { ListedServer } from '../shared/outside.ts';
import type { Provider, ProviderInfo, Role } from '../shared/types.ts';
import { get, post } from './api.ts';
import { Reach } from './outside.tsx';
import { NAMES, useAction } from './panels.tsx';
import { Mark } from './ui.tsx';
import { Eye, PencilLine, Plus, Wrench } from 'lucide-react';

type ToolInfo = { name: string; description: string; writes: boolean };
type Draft = Omit<Role, 'id' | 'version'> & { id?: string };

const BLANK: Draft = {
  name: '',
  instructions: '',
  provider: null,
  model: '',
  access: 'read',
  tools: ['send_message', 'report_blocker'],
  servers: [],
};

export function RolesPanel({ start }: { start(id: string): void }) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [reviewer, setReviewer] = useState<string | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [servers, setServers] = useState<ListedServer[]>([]);

  const [draft, setDraft] = useState<Draft | null>(null);
  const { busy, run, error } = useAction();
  const load = async () => {
    const [r, t, s] = await Promise.all([
      get<{ roles: Role[]; reviewer: string | null }>('roles'),
      get<ToolInfo[]>('tools'),
      get<ListedServer[]>('servers'),
    ]);
    setRoles(r.roles);
    setReviewer(r.reviewer);
    setTools(t);
    setServers(s);
  };
  useEffect(() => {
    void run(load);
  }, []);
  if (draft)
    return (
      <Editor
        draft={draft}
        tools={tools}
        servers={servers}
        onClose={() => {
          setDraft(null);
          void run(load);
        }}
      />
    );
  const canReview = roles.filter((r) => r.tools.includes('submit_review'));
  const copy = (r: Role) => {
    let name = `${r.name} copy`;
    for (let n = 2; roles.some((x) => x.name === name); n++) name = `${r.name} copy ${n}`;
    setDraft({ ...r, id: undefined, name });
  };
  return (
    <section className="scroll grow library">
      <label className="policy">
        <span>When an agent hands in a change</span>
        <select
          value={reviewer ?? ''}
          disabled={busy}
          onChange={(e) => {
            const role = e.target.value || null;
            void run(async () => {
              await post('reviewer', { role });
              await load();
            });
          }}
        >
          <option value="">no review</option>
          {canReview.map((r) => (
            <option key={r.id} value={r.id}>
              it is reviewed by {r.name}
            </option>
          ))}
        </select>
        <small>The reviewer comes from the other provider and can only read.</small>
      </label>
      {error}
      <ul className="role-grid">
        {roles.map((r) => (
          <li key={r.id} className="role">
            <h2>{r.name}</h2>
            <p className="role-text">{r.instructions}</p>
            <p className="role-facts">
              <span>{r.access === 'read' ? <Eye /> : <PencilLine />}</span>
              {r.access === 'read' ? 'Reads only' : 'Edits files'}
              <span>
                <Wrench />
              </span>
              {r.tools.length + r.servers.length} {r.tools.length + r.servers.length === 1 ? 'tool' : 'tools'}
              <span className="grow" />
              {(r.provider ? [r.provider] : (['claude', 'codex'] as const)).map((p) => (
                <Mark key={p} provider={p} />
              ))}
            </p>
            <div className="row">
              <button className="primary" onClick={() => start(r.id)}>
                Start
              </button>
              <button aria-label={`Edit ${r.name}`} onClick={() => setDraft(r)}>
                Edit
              </button>
              <button aria-label={`Duplicate ${r.name}`} onClick={() => copy(r)}>
                Duplicate
              </button>
            </div>
          </li>
        ))}
        <li>
          <button className="role new" onClick={() => setDraft(BLANK)}>
            <Plus />
            <strong>Make your own</strong>
            <small>Give it instructions, tools and limits, then start it as often as you like.</small>
          </button>
        </li>
      </ul>
    </section>
  );
}

function Editor({ draft, tools, servers, onClose }: { draft: Draft; tools: ToolInfo[]; servers: ListedServer[]; onClose(): void }) {
  const [d, setD] = useState(draft);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const { busy, run, error } = useAction();
  useEffect(() => {
    void run(async () => setProviders(await get('providers')));
  }, []);
  const set = (change: Partial<Draft>) => setD((old) => ({ ...old, ...change }));
  const models = providers.find((p) => p.provider === d.provider)?.models ?? [];
  const allowed = (t: ToolInfo) => !(t.writes && d.access === 'read');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { id, ...role } = d;
    const kept = role.tools.filter((name) => tools.some((t) => t.name === name && allowed(t)));
    void run(async () => {
      await post(id ? `roles/${id}` : 'roles', {
        ...role,
        tools: kept,
        servers: role.servers.filter((s) => servers.some((x) => x.id === s)),
      });
      onClose();
    });
  };
  return (
    <>
      <form className="scroll surface grow" onSubmit={submit}>
        <h2>{d.id ? `Edit ${draft.name}` : 'New agent type'}</h2>
        <label>
          Name
          <input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} autoFocus />
        </label>
        <label>
          What it does
          <textarea
            rows={8}
            value={d.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
            placeholder="Say what it is responsible for, what to look at, and when it is done."
          />
        </label>
        <label>
          Provider
          <select
            value={d.provider ?? d.model}
            onChange={(e) => {
              const auto = e.target.value === 'auto';
              set({ provider: auto ? null : ((e.target.value || null) as Provider | null), model: auto ? 'auto' : '' });
            }}
          >
            <option value="">Either</option>
            <option value="auto">Auto</option>
            <option value="claude">{NAMES.claude}</option>
            <option value="codex">{NAMES.codex}</option>
          </select>
          {!d.provider && d.model === 'auto' && (
            <small>Orvyn picks the provider and model for each task, also in plans. Your rules for it are under New agent.</small>
          )}
        </label>
        {d.provider && (
          <label>
            Model
            <select value={d.model} onChange={(e) => set({ model: e.target.value })}>
              <option value="">Provider's default</option>
              <option value="auto">Auto</option>
              {d.model && d.model !== 'auto' && !models.some((m) => m.id === d.model) && <option value={d.model}>{d.model}</option>}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset className="stack">
          <legend>Files</legend>
          <label className="choice">
            <input type="radio" name="access" checked={d.access === 'read'} onChange={() => set({ access: 'read' })} />
            Read-only
          </label>
          <label className="choice">
            <input type="radio" name="access" checked={d.access === 'write'} onChange={() => set({ access: 'write' })} />
            May edit files in its worktree
          </label>
          {d.access === 'read' && <small>Orvyn refuses its file edits. A Codex command you allow can still change files.</small>}
        </fieldset>
        <fieldset className="stack">
          <legend>Orvyn tools</legend>
          {tools.map((t) => (
            <label key={t.name} className="choice">
              <input
                type="checkbox"
                disabled={!allowed(t)}
                checked={allowed(t) && d.tools.includes(t.name)}
                onChange={(e) => set({ tools: e.target.checked ? [...d.tools, t.name] : d.tools.filter((x) => x !== t.name) })}
              />
              <span>
                <span className="code">{t.name}</span> <small>{t.description.split('. ')[0]}.</small>
              </span>
            </label>
          ))}
        </fieldset>
        {servers.length > 0 && (
          <fieldset className="stack">
            <legend>Outside tools</legend>
            {servers.map((s) => (
              <label key={s.id} className="choice">
                <input
                  type="checkbox"
                  checked={d.servers.includes(s.id)}
                  onChange={(e) => set({ servers: e.target.checked ? [...d.servers, s.id] : d.servers.filter((x) => x !== s.id) })}
                />
                <span>
                  <span className="code">{s.name}</span>{' '}
                  <small>
                    <Reach server={s} />
                  </small>
                </span>
              </label>
            ))}
            <small>
              A chosen server starts with each agent of this role, without asking. Every call to its tools asks you first.
              {d.access === 'read' &&
                ' Read-only does not hold for it: a call you allow can change files or anything else its server can reach.'}
            </small>
          </fieldset>
        )}
        {d.id && <p className="muted">Saving makes a new version. Agents that already started keep theirs.</p>}
        {error}
        <div className="row">
          <button className="primary" disabled={busy || !d.name.trim() || !d.instructions.trim()}>
            Save
          </button>
          <button type="button" onClick={onClose}>
            Back
          </button>
        </div>
      </form>
      <aside className="scroll context">
        <h2>Agent preview</h2>
        <article className="tile">
          <strong>{d.name || 'New role'}</strong>
          <p>{d.instructions}</p>
          <small>
            {d.provider ? NAMES[d.provider] : 'Either provider'} · {d.model === 'auto' ? 'Auto' : d.model || 'Default model'}
          </small>
        </article>
        <h3>File access</h3>
        {d.access === 'read' ? 'Read-only' : 'Worktree edits'}
        <h3>Allowed tools</h3>
        {tools
          .filter((t) => allowed(t) && d.tools.includes(t.name))
          .map((t) => (
            <span className="code" key={t.name}>
              {t.name}
            </span>
          ))}
      </aside>
    </>
  );
}
