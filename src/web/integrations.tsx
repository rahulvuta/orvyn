import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Bell, GitBranch, Plus, Server as ServerIcon, SquareTerminal } from 'lucide-react';
import type { ListedServer } from '../shared/outside.ts';
import type { Project, Provider, ProviderInfo, Role } from '../shared/types.ts';
import { get } from './api.ts';
import { Brand, HUES } from './brand.tsx';
import { GitHubView, useGitHub } from './github.tsx';
import { GuestSessions } from './guests.tsx';
import { Alerts, permission } from './notify.tsx';
import { Add, Server } from './outside.tsx';
import { NAMES, useAction } from './panels.tsx';
import { PlanLimits } from './usage.tsx';

const PROVIDERS: Provider[] = ['claude', 'codex'];
const SIGN_IN: Record<Provider, string> = { claude: 'claude auth login', codex: 'codex login' };

type Tone = 'done' | 'needs' | 'idle' | 'bad';

function Card({
  hue,
  logo,
  name,
  about,
  tone,
  status,
  pressed,
  onClick,
}: {
  hue: string;
  logo: ReactNode;
  name: string;
  about: string;
  tone: Tone;
  status: string;
  pressed: boolean;
  onClick(): void;
}) {
  return (
    <button className="integration" style={{ '--hue': hue } as CSSProperties} aria-pressed={pressed} onClick={onClick}>
      <span className="logo">{logo}</span>
      <span className="what">
        <strong>{name}</strong>
        <small>{about}</small>
      </span>
      <span className="link-state" data-tone={tone}>
        {status}
      </span>
    </button>
  );
}

/** Everything Orvyn is connected to: the agents it runs, where the code lives, and tools from outside. */
export function Integrations({
  project,
  onRepository,
  onRoles,
  start,
}: {
  project: Project;
  onRepository(): void;
  onRoles(): void;
  start(): void;
}) {
  const [selected, select] = useState('claude');
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [servers, setServers] = useState<ListedServer[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [alerts, setAlerts] = useState(permission);
  const [guests, setGuests] = useState<boolean | null>(null);
  const github = useGitHub();
  const detect = useAction();
  const tools = useAction();
  const loadProviders = () => detect.run(async () => setProviders(await get('providers')));
  const loadServers = () =>
    tools.run(async () => {
      const [list, known] = await Promise.all([get<ListedServer[]>('servers'), get<{ roles: Role[] }>('roles')]);
      setServers(list);
      setRoles(known.roles);
    });
  useEffect(() => {
    void loadProviders();
    void loadServers();
  }, []);

  const card = (id: string, props: Omit<Parameters<typeof Card>[0], 'pressed' | 'onClick'>) => (
    <Card key={id} {...props} pressed={selected === id} onClick={() => select(id)} />
  );
  const provider = PROVIDERS.find((p) => p === selected);
  const info = providers?.find((p) => p.provider === provider);
  const server = servers?.find((s) => 'server:' + s.id === selected);
  const gh = github.found;

  return (
    <>
      <div className="scroll grow hub">
        {detect.error}
        {tools.error}
        <section>
          <h2>Agents</h2>
          <div className="cards">
            {PROVIDERS.map((p) => {
              const found = providers?.find((x) => x.provider === p);
              return card(p, {
                hue: HUES[p],
                logo: <Brand name={p} />,
                name: NAMES[p],
                about: found ? found.version : p === 'claude' ? 'Anthropic’s coding agent' : 'OpenAI’s coding agent',
                tone: !found ? 'idle' : found.problem ? 'needs' : 'done',
                status: !found ? 'Checking' : found.problem ? 'Needs setup' : 'Connected',
              });
            })}
            {card('gemini', {
              hue: '#4d8dff',
              logo: <Brand name="gemini" />,
              name: 'Gemini CLI',
              about: 'Google’s coding agent',
              tone: 'idle',
              status: 'Not supported yet',
            })}
            {card('guests', {
              hue: '#ff9d5c',
              logo: <SquareTerminal />,
              name: 'Your own sessions',
              about: 'The code graph in the terminal and the desktop apps',
              tone: guests ? 'done' : 'idle',
              status: guests ? 'Connected' : guests === null ? 'Set up' : 'Not connected',
            })}
          </div>
        </section>
        <section>
          <h2>Code</h2>
          <div className="cards">
            {card('github', {
              hue: '#b9c0cc',
              logo: <Brand name="github" />,
              name: 'GitHub',
              about: gh?.problem === null ? gh.repo : 'Branch, pull requests and checks',
              tone: !gh ? 'idle' : gh.problem === null ? 'done' : 'needs',
              status: !gh ? (github.busy ? 'Checking' : 'Not available') : gh.problem === null ? 'Connected' : 'Not connected',
            })}
            {card('git', {
              hue: '#f4664a',
              logo: <GitBranch />,
              name: 'Git repository',
              about: project.name,
              tone: project.checkCommand ? 'done' : 'needs',
              status: project.checkCommand ? 'Connected' : 'Needs a check command',
            })}
          </div>
        </section>
        <section>
          <h2>Tool servers</h2>
          <div className="cards">
            {servers?.map((s) =>
              card('server:' + s.id, {
                hue: '#4fd08a',
                logo: <ServerIcon />,
                name: s.name,
                about: s.url || [s.command, ...s.args].join(' '),
                tone: s.keyMissing ? 'bad' : 'done',
                status: s.keyMissing ? 'Key missing' : 'Added',
              }),
            )}
            <button className="integration add" aria-pressed={selected === 'add'} onClick={() => select('add')}>
              <span className="logo">
                <Plus />
              </span>
              <span className="what">
                <strong>Add an MCP server</strong>
                <small>A command on this Mac, or a URL</small>
              </span>
            </button>
          </div>
        </section>
        <section>
          <h2>Alerts</h2>
          <div className="cards">
            {card('alerts', {
              hue: '#ffc857',
              logo: <Bell />,
              name: 'Browser notifications',
              about: 'Approvals, blocked changes, landings',
              tone: alerts === 'granted' ? 'done' : 'idle',
              status: alerts === 'granted' ? 'On' : alerts === 'denied' ? 'Blocked by browser' : 'Off',
            })}
          </div>
        </section>
      </div>
      <aside className="surface scroll detail" key={selected}>
        {provider && (
          <>
            <Heading hue={HUES[provider]} logo={<Brand name={provider} />} title={NAMES[provider]} about={info?.version ?? 'Checking'} />
            {info?.problem && (
              <>
                <p className="warn">{info.problem}</p>
                <pre className="output">{SIGN_IN[provider]}</pre>
              </>
            )}
            {!!info?.models.length && (
              <>
                <h3>Models</h3>
                <p className="chips">
                  {info.models.map((m) => (
                    <span key={m.id}>{m.label}</span>
                  ))}
                </p>
              </>
            )}
            <h3>Plan limits</h3>
            <PlanLimits provider={provider} />
            <p className="muted">Orvyn starts the program you already have. It never asks for, reads or stores your login.</p>
            <div className="row actions">
              <button disabled={detect.busy} onClick={loadProviders}>
                {detect.busy ? 'Detecting…' : 'Detect again'}
              </button>
              <button className="primary" disabled={!info || !!info.problem} onClick={start}>
                New agent
              </button>
            </div>
          </>
        )}
        {selected === 'gemini' && (
          <>
            <Heading hue="#4d8dff" logo={<Brand name="gemini" />} title="Gemini CLI" about="Not supported yet" />
            <p>Orvyn can run Claude Code and Codex. It cannot start, approve or follow a Gemini agent.</p>
          </>
        )}
        {selected === 'guests' && (
          <>
            <Heading hue="#ff9d5c" logo={<SquareTerminal />} title="Your own sessions" about="Claude Code and Codex outside Orvyn" />
            <GuestSessions onChange={setGuests} />
          </>
        )}
        {selected === 'github' && (
          <>
            <Heading hue="#b9c0cc" logo={<Brand name="github" />} title="GitHub" about="Read through your gh sign-in" />
            <div className="embedded">
              <GitHubView {...github} />
            </div>
          </>
        )}
        {selected === 'git' && (
          <>
            <Heading hue="#f4664a" logo={<GitBranch />} title="Git repository" about={project.name} />
            <h3>Folder</h3>
            <p className="code">{project.path}</p>
            <h3>Check command</h3>
            <p className="code">{project.checkCommand || 'Not set, so nothing can land'}</p>
            <h3>Setup command</h3>
            <p className="code">{project.setupCommand || 'None'}</p>
            <div className="row actions">
              <button className="primary" onClick={onRepository}>
                Change
              </button>
            </div>
          </>
        )}
        {server && (
          <>
            <Heading hue="#4fd08a" logo={<ServerIcon />} title={server.name} about="MCP server" />
            <Server
              key={server.id}
              server={server}
              roles={roles.filter((r) => r.servers.includes(server.id))}
              onRemoved={() => {
                select('claude');
                void loadServers();
              }}
            />
            <p className="muted">Roles grant access. Each call to a tool asks you first, also from a read-only agent.</p>
            <div className="row">
              <button onClick={onRoles}>Manage roles</button>
            </div>
          </>
        )}
        {selected === 'add' && (
          <div className="embedded">
            <Add
              onClose={() => {
                select('claude');
                void loadServers();
              }}
            />
          </div>
        )}
        {selected === 'alerts' && (
          <>
            <Heading hue="#ffc857" logo={<Bell />} title="Alerts" about="While Orvyn is open in a tab" />
            <Alerts onChange={() => setAlerts(permission())} />
          </>
        )}
      </aside>
    </>
  );
}

function Heading({ hue, logo, title, about }: { hue: string; logo: ReactNode; title: string; about: string }) {
  return (
    <header className="heading" style={{ '--hue': hue } as CSSProperties}>
      <span className="logo">{logo}</span>
      <span>
        <h2>{title}</h2>
        <small>{about}</small>
      </span>
    </header>
  );
}
