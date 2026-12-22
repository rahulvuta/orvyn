import { useEffect, useState } from 'react';
import type { GitHub, PullRequest } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get } from './api.ts';
import { useAction } from './panels.tsx';

const commits = (n: number) => `${n} ${n === 1 ? 'commit' : 'commits'}`;

function standing(b: { published: boolean; ahead: number | null; behind: number | null }) {
  if (!b.published) return 'It is not on GitHub.';
  if (b.ahead === null || b.behind === null) return 'You and GitHub each have commits the other does not.';
  if (!b.ahead && !b.behind) return 'Same as on GitHub.';
  return [b.ahead && `You have ${commits(b.ahead)} that GitHub does not.`, b.behind && `GitHub has ${commits(b.behind)} that you do not.`].filter(Boolean).join(' ');
}

function checksLabel(checks: PullRequest['checks']): Label {
  const count = (r: string) => checks.filter((c) => c.result === r).length;
  if (!checks.length) return { text: 'No checks', tone: 'idle' };
  if (count('failed')) return { text: `${count('failed')} of ${checks.length} failed`, tone: 'bad' };
  if (count('pending')) return { text: `${count('pending')} of ${checks.length} not finished`, tone: 'working' };
  return { text: `${checks.length} passed`, tone: 'done' };
}

const ORDER = ['failed', 'pending', 'passed'];

/** Read-only. Asked when it opens and when you press Refresh. */
export function useGitHub() {
  const [found, setFound] = useState<GitHub | null>(null);
  const { busy, run, error } = useAction();
  const load = () => run(async () => { setFound(null); setFound(await get('github')); });
  useEffect(() => { void load(); }, []);
  return { found, busy, error, load };
}

export function GitHubPanel() {
  return <GitHubView {...useGitHub()} />;
}

export function GitHubView({ found, busy, error, load }: ReturnType<typeof useGitHub>) {
  return (
    <section className="scroll">
      <div className="row"><button disabled={busy} onClick={load}>Refresh</button>
        <span className="muted" role="status">{busy ? 'Asking GitHub' : found?.problem === null && `As of ${new Date(found.at).toLocaleTimeString()}`}</span></div>
      {error}
      {found?.problem && <p className="warn">Not available. {found.problem}</p>}
      {found?.problem === null && <>
        <div><h3><a href={`https://github.com/${found.repo}`} target="_blank" rel="noreferrer">{found.repo}</a></h3>
          {found.branch ? <p>Your branch <span className="code">{found.branch.name}</span>{found.branch.remote !== found.branch.name && <>, there called <span className="code">{found.branch.remote}</span></>}. {standing(found.branch)}</p> : <p>You are not on a branch, so there is nothing to compare.</p>}</div>
        <h3>Open pull requests</h3>
        {!found.pulls.length && <p className="muted">None.</p>}
        <ul className="roles">
          {found.pulls.map((p) => {
            const tag = checksLabel(p.checks);
            return (
              <li key={p.number}>
                <p><a href={`https://github.com/${found.repo}/pull/${p.number}`} target="_blank" rel="noreferrer">#{p.number} {p.title}</a></p>
                <p className="muted"><span className="code">{p.branch}</span>{p.mine && ', your branch'}{p.draft && ', draft'}</p>
                {p.checks.length ? <details><summary><span className="status" data-tone={tag.tone}>{tag.text}</span></summary>
                  {[...p.checks].sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result)).map((c) => <p key={c.name}>{c.name} <span className="muted">{c.result === 'pending' ? 'not finished' : c.result}</span></p>)}</details>
                  : <p><span className="status" data-tone={tag.tone}>{tag.text}</span></p>}
              </li>
            );
          })}
        </ul>
        {found.more && <p className="muted">Only the newest {found.pulls.length} are shown.</p>}
      </>}
    </section>
  );
}
