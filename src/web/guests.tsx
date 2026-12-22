import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import type { Guests } from '../shared/guests.ts';
import { get, post } from './api.ts';
import { useAction } from './panels.tsx';
import { ago } from './ui.tsx';

/** Connects the user's own Claude Code and Codex sessions. Every step shows exactly what it writes or runs, and only ticked ones happen. */
export function GuestSessions({ onChange }: { onChange(connected: boolean): void }) {
  const [now, set] = useState<Guests | null>(null);
  const [off, setOff] = useState<string[]>([]);
  const { busy, run, error } = useAction();
  const show = (g: Guests) => { set(g); onChange(g.connected); };
  const look = () => run(async () => show(await get('guests')));
  useEffect(() => { void look(); }, []);
  if (!now) return <>{error || <p className="muted">Looking at your setup…</p>}{error && <div className="row"><button onClick={look}>Look again</button></div>}</>;
  const open = now.steps.filter((s) => !s.done && !s.problem), chosen = open.filter((s) => !off.includes(s.id)).map((s) => s.id);
  return (
    <>
      <p>Sessions you start yourself in this project can ask Orvyn’s code graph what uses what, instead of searching for it. They can only read, and only while Orvyn is open with this project.</p>
      {now.connected && <p className="muted">{now.usedAt ? `Asked ${now.calls} ${now.calls === 1 ? 'time' : 'times'}, last ${ago(now.usedAt)}.` : 'Connected, not asked yet. Sessions that are already open must be started again.'}</p>}
      {now.problems.map((p) => <p className="warn" key={p}>{p}</p>)}
      <ul className="steps">
        {now.steps.map((s) => (
          <li key={s.id} data-done={s.done}>
            {s.done ? <p><Check aria-hidden="true" />{s.title}<small>Done</small></p>
              : <label><input type="checkbox" disabled={busy || !!s.problem} checked={chosen.includes(s.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== s.id) : [...off, s.id])} />{s.title}</label>}
            {s.problem ? <p className="muted">{s.problem}</p> : !s.done && <details><summary>See exactly what</summary><p className="muted">{s.where}</p><pre className="output">{s.text}</pre></details>}
          </li>
        ))}
      </ul>
      {error}
      <p className="muted">The access token stays in Orvyn’s own folder, never in the project or in these settings.</p>
      <div className="row actions">
        {now.connected && <button className="quiet danger" disabled={busy} onClick={() => run(async () => show(await post('guests/disconnect')))}>Disconnect</button>}
        <button disabled={busy} onClick={look}>{busy ? 'Working…' : 'Look again'}</button>
        {(!now.connected || chosen.length > 0) && <button className="primary" disabled={busy} onClick={() => run(async () => show(await post('guests/connect', { steps: chosen, seen: now.seen })))}>{now.connected ? 'Do these' : 'Connect'}</button>}
      </div>
    </>
  );
}
