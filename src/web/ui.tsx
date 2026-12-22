import { useState, useEffect, useId, type CSSProperties, type ReactNode } from 'react';
import { FolderGit2, SlidersHorizontal, Palette, ShieldCheck, Plug } from 'lucide-react';
import type { Provider, ProviderInfo, Project } from '../shared/types.ts';
import { get } from './api.ts';
import { OpenProject, useAction } from './panels.tsx';
import { Alerts } from './notify.tsx';
import { Brand } from './brand.tsx';

/** Two changes, and the ground they share lit up: what Orvyn tests before anything lands. They part and meet while an agent works. */
export function Emblem({ busy = false, size = 24 }: { busy?: boolean; size?: number }) {
  const first = useId();
  const square = { width: 38, height: 38, rx: 13 };
  return (
    <svg className="emblem" data-busy={busy} style={{ width: size, height: size }} viewBox="0 0 64 64" aria-hidden="true">
      <clipPath id={first}>
        <rect className="one" x="5" y="5" {...square} />
      </clipPath>
      <rect className="one" x="5" y="5" {...square} fill="var(--claude)" />
      <rect className="two" x="21" y="21" {...square} fill="var(--codex)" />
      {/* Clipped by a group, so the clip does not move with the square it cuts. */}
      <g clipPath={`url(#${first})`}>
        <rect className="two" x="21" y="21" {...square} fill="var(--wait)" />
      </g>
    </svg>
  );
}
export function Logo({ busy }: { busy?: boolean }) {
  return (
    <span className="brand">
      <Emblem busy={busy} />
      orvyn
    </span>
  );
}
/** Motion is on, both here and in the system settings. */
export const moves = () =>
  !matchMedia('(prefers-reduced-motion: reduce)').matches && document.querySelector<HTMLElement>('.app')?.dataset.motion !== 'false';
/** "3 hours ago", or "3h ago" where there is little room. */
export function ago(at: number, style: 'long' | 'narrow' = 'long') {
  const minutes = (at - Date.now()) / 60_000;
  if (style === 'narrow' && minutes > -1) return 'now';
  const [n, unit] = minutes > -60 ? [minutes, 'minute'] : minutes > -1440 ? [minutes / 60, 'hour'] : [minutes / 1440, 'day'];
  return new Intl.RelativeTimeFormat('en-US', { numeric: 'auto', style }).format(Math.round(n as number), unit as 'minute');
}
/** On a phone, what you picked opens further down the page. Go there. Where it is in view already nothing moves. */
export const reveal = (selector: string) => requestAnimationFrame(() => document.querySelector(selector)?.scrollIntoView({ block: 'nearest', behavior: moves() ? 'smooth' : 'auto' }));
export function Mark({ provider }: { provider: Provider }) {
  return (
    <span className={'mark-icon ' + provider} role="img" aria-label={provider}>
      <Brand name={provider} />
    </span>
  );
}
/** An icon on a tile of one hue. */
export function Tile({ hue, children }: { hue: string; children: ReactNode }) {
  return (
    <span className="icon-tile" style={{ '--hue': hue } as CSSProperties}>
      {children}
    </span>
  );
}
export function useSaved<T>(key: string, initial: T) {
  const [item, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(item));
    } catch {
      /* Storage disabled. Use in-memory state. */
    }
  }, [item, key]);
  return [item, set] as const;
}
export const defaults = { motion: true, map: true, dots: true, compact: false };
export type Preferences = typeof defaults;
function Providers() {
  const [list, set] = useState<ProviderInfo[]>([]);
  const { run, busy, error } = useAction();
  const load = () => run(async () => set(await get('providers')));
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <div className="row">
        <h2 className="grow">Providers</h2>
        <button disabled={busy} onClick={load}>
          {busy ? 'Detecting…' : 'Detect again'}
        </button>
      </div>
      {error}
      {list.map((p) => (
        <article className="tile" key={p.provider}>
          <div className="row">
            <Mark provider={p.provider} />
            <strong>{p.provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>
            <small>{p.version}</small>
            <span className="grow" />
            <span className="status" data-tone={p.problem ? 'needs' : 'done'}>
              {p.problem ? 'Needs setup' : 'Available'}
            </span>
          </div>
          {p.problem && <p>{p.problem}</p>}
          <div className="row">
            {p.models.map((m) => (
              <span key={m.id} className="status">
                {m.label}
              </span>
            ))}
          </div>
        </article>
      ))}
      <p className="muted">Orvyn uses your local CLI sign-in. Choose a model when starting a session.</p>
    </>
  );
}
export function Settings({
  project,
  done,
  prefs,
  update,
  repository,
}: {
  project: Project;
  done(): void;
  prefs: Preferences;
  update(p: Preferences): void;
  repository: boolean;
}) {
  const [tab, set] = useState(repository ? 0 : 1);
  return (
    <>
      <section className="side scroll">
        {[FolderGit2, Plug, ShieldCheck, SlidersHorizontal, Palette].map((Icon, i) => (
          <button key={i} className="pick" aria-pressed={i === tab} onClick={() => set(i)}>
            <Icon />
            {['Workspace', 'Providers', 'Permissions', 'Canvas', 'Appearance'][i]}
          </button>
        ))}
      </section>
      <div className="surface grow column">
        {tab === 0 ? (
          <OpenProject project={project} onDone={done} />
        ) : (
          <section className="scroll">
            {tab === 1 ? (
              <Providers />
            ) : tab === 2 ? (
              <>
                <h2>Permissions</h2>
                <article className="tile">
                  <h3>Agent access</h3>Manage file access and allowed tools in the agent library. Changes apply to new sessions.
                  Provider restrictions still apply.
                </article>
                <article className="tile">
                  <h3>Outside tools</h3>Each call asks for your approval. Commands or outside tools you allow can change files even for
                  read-only roles.
                </article>
                <Alerts />
              </>
            ) : (
              <>
                <h2>{tab === 3 ? 'Canvas' : 'Appearance'}</h2>
                {(tab === 3 ? (['map', 'dots'] as const) : (['motion', 'compact'] as const)).map((k) => (
                  <label className="choice tile" key={k}>
                    <input type="checkbox" checked={prefs[k]} onChange={() => update({ ...prefs, [k]: !prefs[k] })} />
                    {
                      {
                        map: 'Show minimap',
                        dots: 'Show dot grid',
                        motion: 'Animate the interface when system settings allow',
                        compact: 'Compact spacing',
                      }[k]
                    }
                  </label>
                ))}
              </>
            )}
          </section>
        )}
      </div>
    </>
  );
}
