import { useEffect, useState } from 'react';
import type { AgentPack } from '../shared/graph.ts';
import type { Agent } from '../shared/types.ts';
import { get } from './api.ts';
import { useAction } from './panels.tsx';

/** What the agent was given with its first message, and why. */
export function ContextTab({ agent }: { agent: Agent }) {
  const [given, setGiven] = useState<AgentPack | null>(null);
  const loading = useAction();
  useEffect(() => { void loading.run(async () => setGiven(await get(`context/${agent.id}`))); }, [agent.status, agent.activity]);
  const pack = given?.pack;
  return (
    <div className="scroll">
      {loading.error}
      {given && !pack && <p className="muted">{given.problem ? `It started without context. ${given.problem}` : agent.status === 'queued' || agent.status === 'running' ? 'Its context is chosen when it starts.' : 'It was given no context.'}</p>}
      {pack && <>
        <p className="muted">Given with its first message, from commit <span className="code">{pack.revision.slice(0, 7)}</span>. About {pack.tokens.toLocaleString('en-US')} of {pack.budget.toLocaleString('en-US')} tokens, estimated.{pack.left > 0 && ` ${pack.left} more did not fit.`}</p>
        {given.stale && <p className="warn">Out of date: {given.stale.map((s) => `${s.name} (changed by #${s.change})`).join(', ')}. The rest still holds.</p>}
        {pack.items.map((i, n) => (
          <details key={n} className="entry tool">
            <summary><strong>{i.name}</strong> <span className="muted">{i.kind}, about {i.tokens} tokens</span><p>{i.reason}</p>{i.line > 0 && i.name !== i.file && <p className="code muted">{i.file}:{i.line}</p>}</summary>
            <pre>{i.text}</pre>
          </details>
        ))}
      </>}
    </div>
  );
}
