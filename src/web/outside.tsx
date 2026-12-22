import { Server as ServerIcon, ShieldCheck, Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { ListedServer, OutsideTool } from '../shared/outside.ts';
import type { Role } from '../shared/types.ts';
import { get, post } from './api.ts';
import { useAction } from './panels.tsx';

/** Exactly what runs or is contacted. Words that hold anything unusual are quoted, so none can pass for two. */
export const Reach = ({ server: s }: { server: Pick<ListedServer, 'command' | 'args' | 'url'> }) => (
  <>
    {s.url ? 'Contacts' : 'Runs'}{' '}
    <span className="code">
      {s.url || [s.command, ...s.args].map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(' ')}
    </span>
  </>
);

const EMPTY = { name: '', kind: 'command', command: '', args: '', url: '', key: '' };

export function OutsidePanel({ roles, onClose }: { roles: Role[]; onClose(): void }) {
  const [servers, setServers] = useState<ListedServer[] | null>(null);
  const [adding, setAdding] = useState(false);
  const { run, error } = useAction();
  const load = () => run(async () => setServers(await get('servers')));
  useEffect(() => {
    void load();
  }, []);
  const [selected, select] = useState('');
  const current = servers?.find((s) => s.id === selected) ?? servers?.[0];
  if (adding)
    return (
      <section className="surface column narrow">
        <Add
          onClose={() => {
            setAdding(false);
            void load();
          }}
        />
      </section>
    );
  return (
    <>
      <section className="surface side scroll">
        <h2>MCP servers</h2>
        <button className="primary" onClick={() => setAdding(true)}>
          <Plus />
          Add a server
        </button>
        {error}
        {servers?.map((s) => (
          <button key={s.id} className="pick" aria-pressed={current === s} onClick={() => select(s.id)}>
            <ServerIcon />
            {s.name}
          </button>
        ))}
      </section>
      <section className="surface scroll grow">
        {current ? (
          <Server key={current.id} server={current} roles={roles.filter((r) => r.servers.includes(current.id))} onRemoved={load} />
        ) : (
          <div className="placeholder">
            <ServerIcon />
            {servers ? 'No servers configured' : 'Loading servers…'}
          </div>
        )}
      </section>
      <section className="surface scroll context">
        <h3 className="row">
          <ShieldCheck />
          Tool permissions
        </h3>
        <p>Roles grant access to individual servers. Each tool call requires your approval, including calls from read-only agents.</p>
        <button onClick={onClose}>Manage roles</button>
        <p className="muted">Orvyn only starts servers you add here. Claude Code and Codex settings stay separate.</p>
      </section>
    </>
  );
}

const Key = ({ server: s }: { server: ListedServer }) =>
  s.key ? (
    <p className={s.keyMissing ? 'error' : 'muted'}>
      Its key comes from <span className="code">{s.key}</span>
      {s.keyMissing && ', which is not set. Set it in your terminal and start Orvyn again.'}
    </p>
  ) : null;

function Server({ server: s, roles, onRemoved }: { server: ListedServer; roles: Role[]; onRemoved(): void }) {
  const [tools, setTools] = useState<OutsideTool[] | null>(null);
  const { busy, run, error } = useAction();
  return (
    <article className="stack">
      <p>
        <strong>{s.name}</strong>{' '}
        <span className="muted">
          {roles.length ? `for ${roles.map((r) => r.name).join(', ')}` : 'no role has it yet. Edit a role to grant it.'}
        </span>
      </p>
      <p>
        <Reach server={s} />
      </p>
      <Key server={s} />
      {error}
      <div role="status">
        {busy
          ? 'Waiting for the server'
          : tools &&
            (tools.length
              ? `It works and has ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}:`
              : 'It works, but has no tools.')}
      </div>
      {!busy && !!tools?.length && (
        <ul className="places">
          {tools.map((t) => (
            <li className="tile" key={t.name}>
              <span className="code">{t.name}</span> <small>{t.description}</small>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <button
          disabled={busy}
          aria-label={`Test ${s.name}`}
          onClick={() => {
            setTools(null);
            void run(async () => setTools(await post(`servers/${s.id}/test`)));
          }}
        >
          Test
        </button>
        <button
          disabled={busy}
          aria-label={`Remove ${s.name}`}
          className="danger"
          onClick={() =>
            confirm('Remove ' + s.name + ' from Orvyn?') &&
            run(async () => {
              await post(`servers/${s.id}/remove`);
              onRemoved();
            })
          }
        >
          Remove
        </button>
      </div>
    </article>
  );
}

function Add({ onClose }: { onClose(): void }) {
  const [d, setD] = useState(EMPTY);
  const [review, setReview] = useState<ListedServer | null>(null);
  const { busy, run, error } = useAction();
  const set = (change: Partial<typeof EMPTY>) => setD((old) => ({ ...old, ...change }));
  const web = d.kind === 'url';
  const next = (e: FormEvent) => {
    e.preventDefault();
    void run(async () =>
      setReview(
        await post('servers/review', {
          name: d.name,
          key: d.key,
          ...(web ? { url: d.url } : { command: d.command, args: d.args.split('\n').filter((a) => a.trim()) }),
        }),
      ),
    );
  };
  if (review)
    return (
      <section className="scroll">
        <h2>Add {review.name}?</h2>
        <p>
          <Reach server={review} />
        </p>
        <p className="warn">
          {review.url
            ? 'Agents you give it to will connect to this address. What they send to its tools goes there.'
            : 'It runs on your Mac from your home folder, with your full access. No worktree or read-only role limits it. Add it only if you trust it.'}
        </p>
        <Key server={review} />
        <p className="muted">
          It runs when you test it, and when an agent starts whose role has it. No role has it yet. Every call to its tools asks you
          first.
        </p>
        {error}
        <div className="row">
          <button
            className="primary"
            autoFocus
            disabled={busy}
            onClick={() =>
              run(async () => {
                await post('servers', review);
                onClose();
              })
            }
          >
            Add
          </button>
          <button onClick={() => setReview(null)}>Back</button>
        </div>
      </section>
    );
  return (
    <form className="scroll" onSubmit={next}>
      <h2>Add a server</h2>
      <label>
        Name
        <input
          value={d.name}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={30}
          placeholder="docs"
          autoFocus
          spellCheck={false}
          className="code"
        />
      </label>
      <fieldset>
        <legend>Reached by</legend>
        <label className="choice">
          <input type="radio" name="kind" checked={!web} onChange={() => set({ kind: 'command' })} />A command
        </label>
        <label className="choice">
          <input type="radio" name="kind" checked={web} onChange={() => set({ kind: 'url' })} />A URL
        </label>
      </fieldset>
      {web ? (
        <label>
          URL
          <input
            value={d.url}
            onChange={(e) => set({ url: e.target.value })}
            placeholder="https://example.com/mcp"
            spellCheck={false}
            className="code"
          />
        </label>
      ) : (
        <>
          <label>
            Command
            <input
              value={d.command}
              onChange={(e) => set({ command: e.target.value })}
              placeholder="npx"
              spellCheck={false}
              className="code"
            />
          </label>
          <label>
            Arguments, one per line
            <textarea
              rows={3}
              value={d.args}
              onChange={(e) => set({ args: e.target.value })}
              placeholder={'-y\nsome-mcp-server'}
              spellCheck={false}
              className="code"
            />
          </label>
        </>
      )}
      <label>
        Key (optional)
        <input
          value={d.key}
          onChange={(e) => set({ key: e.target.value })}
          placeholder="DOCS_API_KEY"
          spellCheck={false}
          className="code"
        />
        <small>
          The name of an environment variable, not the key itself. {web ? 'Sent as a bearer token.' : 'The server gets that variable.'}{' '}
          Orvyn never stores its value.
        </small>
      </label>
      {error}
      <div className="row">
        <button className="primary" disabled={busy || !d.name.trim() || !(web ? d.url : d.command).trim()}>
          Review
        </button>
        <button type="button" onClick={onClose}>
          Back
        </button>
      </div>
    </form>
  );
}
