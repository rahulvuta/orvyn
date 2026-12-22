import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { byName, type GraphNode } from '../shared/graph.ts';
import type { Affected, Impact, SymbolChange } from '../shared/impact.ts';
import { getContext, recordNote } from './context.ts';
import { moreTests, testsThatRan } from './coverage.ts';
import { asData } from './data.ts';
import { redact, UserError } from './engine.ts';
import { queryGraph, type Graph } from './graph.ts';
import { STEPS } from './impact.ts';
import { tool, type Tool } from './mcp.ts';
import { git, snapshot, unresolved } from './worktrees.ts';

const MAX_LINKS = 60;
const at = (n: GraphNode) => `${n.kind} ${n.id} (${n.file}:${n.line})`;

const HOW: Record<SymbolChange['change'], string> = { added: 'new', removed: 'removed', signature: 'signature changed', doc: 'description changed', body: 'changed inside' };

/** A prediction in as few words as an agent needs, what it has to act on first. */
function report(i: Impact) {
  const list = (title: string, lines: string[], max: number) => lines.length ? `${title}:\n${lines.slice(0, max).join('\n')}${lines.length > max ? `\n${lines.length - max} more are not shown.` : ''}` : '';
  const place = (a: Affected) => `${a.id}${a.usedAt ? `, line ${a.usedAt}` : ''}`;
  const rejected = new Set(i.breaks?.map((b) => b.id));
  const open = i.affected.filter((a) => !a.edited && !rejected.has(a.id));
  const how = new Map(i.changes.map((c) => [c.name, HOW[c.change]]));
  const files = Map.groupBy(i.tests, (t) => t.file);
  const altered = i.changes.filter((c) => c.change !== 'added'), added = i.changes.length - altered.length;
  const parts = [
    list('The compiler rejects this now and accepted it before', (i.breaks ?? []).map((b) => `${b.id}, line ${b.line}: ${b.message}`), 20),
    list(`May break, and you have not edited it${i.breaks?.length === 0 ? ' (the compiler sees no error, but does not know your packages)' : ''}`, open.filter((a) => a.risk === 'break').map((a) => `${place(a)}: uses ${a.via} (${how.get(a.via)})`), 30),
    list('Landed since you started, and your code relies on it', i.relies.changes.map((c) => `${c.id}: ${HOW[c.change]}. Used by ${i.relies.affected.filter((a) => a.via === c.name).slice(0, 3).map((a) => a.name).join(', ')}`), 10),
    list('Calls the compiler cannot follow, with a name you changed', i.uncertain.map((u) => `${u.text} at ${u.file}:${u.line}`), 10),
    list('Still fits, but may behave differently', open.filter((a) => a.risk !== 'break').map((a) => `${place(a)}${a.steps > 1 ? `, ${a.steps} steps away` : ''}`), 12),
    list('Tests to run', [...files].map(([file, tests]) => `${file}: ${tests.length > 2 ? `${tests.length} tests` : tests.map((t) => (t.ran ? 'ran this code last time' : t.name)).join(', ')}`), 15),
    list('You changed', [...altered.map((c) => `${c.id}: ${HOW[c.change]}`), ...added ? [`${added} new`] : []], 30),
  ];
  if (!i.changes.length && !i.breaks?.length) parts.unshift('Your edits change no function, type or exported constant that Orvyn can read, so it knows of nothing that depends on them.');
  else if (!open.length && !i.breaks?.length && !i.uncertain.length) parts.unshift(`Nothing you have not edited depends on this${i.tests.length ? ', except tests' : ''}.`);
  return parts.filter(Boolean).join('\n\n');
}

/** The code graph, as tools for agents. */
export function graphTools({ graph, db }: { graph: Graph; db: DatabaseSync }): Record<string, Tool> {
  const answer = (revision: string, text: string) => asData(`The code graph at commit ${revision.slice(0, 7)}`, redact(text));
  /** The tests that ran some code though no link leads there from them. */
  const ranLastTime = (nodes: GraphNode[], found: GraphNode[]) => {
    const linked = new Set([nodes[0], ...found.filter((n) => n.kind === 'test')].map((n) => n.file));
    const ran = testsThatRan(db, graph.read((project) => project), nodes.map((n) => n.id)).filter((r) => !linked.has(r.test));
    const { known } = graph.users(ran.map((r) => r.test));
    const tests = ran.filter((r) => known.includes(r.test)).map((r) => r.test);
    return tests.length ? `Tests that ran it last time, at commit ${ran[0].commit.slice(0, 7)}, though the compiler sees no link:\n${tests.slice(0, MAX_LINKS).join('\n')}${tests.length > MAX_LINKS ? `\n${tests.length - MAX_LINKS} more are not shown.` : ''}` : '';
  };
  return {
    query_graph: tool({
      description: 'Look up code by meaning or by name. Use "search" to find functions, types and files, or "id" to see the source of one and everything that calls, uses or tests it. The compiler found the links, except those marked as found by a route or event name, which are likely but not proven. It describes the landed code, not your unsubmitted edits.',
      input: { search: z.string().max(500).optional(), id: z.string().max(500).optional().describe('An id from a search, such as src/cart.ts#cartTotal, a file path, or a unique name') },
      run: async (_, { search, id }) => {
        if (!search === !id) throw new UserError('Give either search or id.');
        await graph.refresh();
        if (search) {
          const { revision, nodes } = await queryGraph(graph, { search });
          return answer(revision, nodes.map((n) => `${at(n)}${n.signature && `\n  ${n.signature.split('\n')[0]}`}`).join('\n') || 'Nothing matches.');
        }
        const { revision, node, links, more, declares, source } = await queryGraph(graph, { id: id! });
        const hidden = more + Math.max(0, links.length - MAX_LINKS);
        return answer(revision, [
          at(node), source,
          declares.length ? `It declares:\n${declares.map(at).join('\n')}` : '',
          links.length ? `Links:\n${links.slice(0, MAX_LINKS).map((l) => `${l.direction === 'in' ? '<-' : '->'} ${l.kind} ${l.node ? l.node.id : `${l.text} (unresolved)`} at ${l.file}:${l.line}${byName(l.kind)}`).join('\n')}` : 'No links.',
          hidden ? `${hidden} more links are not shown.` : '',
        ].filter(Boolean).join('\n\n'));
      },
    }),
    get_impact: tool({
      description: 'See what depends on code before you change it: everything that uses it, directly or through other code, and the tests that cover it. For a direct use, the line is where it is used. It describes the landed code and cannot see calls the compiler cannot follow.',
      input: { id: z.string().min(1).max(500).describe('An id from query_graph, such as src/cart.ts#cartTotal, a file path, or a unique name') },
      run: async (_, { id }) => {
        await graph.refresh();
        const { revision, node, declares } = await queryGraph(graph, { id });
        const seen = new Set([node, ...declares].map((n) => n.id));
        const steps: GraphNode[][] = [], how = new Map<string, string>();
        for (let front = [node, ...declares]; front.length && steps.length < STEPS;) {
          const next = new Map<string, GraphNode>();
          for (const n of front) for (const l of graph.links(n.id)) if (l.direction === 'in' && l.kind !== 'imports' && l.node && !seen.has(l.node.id)) {
            if (how.get(l.node.id) !== '') how.set(l.node.id, byName(l.kind));
            if (!next.has(l.node.id)) next.set(l.node.id, steps.length ? l.node : { ...l.node, line: l.line });
          }
          for (const n of next.keys()) seen.add(n);
          front = [...next.values()];
          if (front.length) steps.push(front);
        }
        return answer(revision, [steps.map((found, i) => `${i ? `${i + 1} steps away` : 'Uses it directly'}:\n${found.slice(0, MAX_LINKS).map((n) => at(n) + (how.get(n.id) ?? '')).join('\n')}${found.length > MAX_LINKS ? `\n${found.length - MAX_LINKS} more are not shown.` : ''}`).join('\n\n') || `Nothing landed that the compiler can follow uses ${node.name}.`, ranLastTime([node, ...declares], steps.flat())].filter(Boolean).join('\n\n'));
      },
    }),
    check_change: tool({
      description: 'After you edit code others use, and before submit_change: see what your unsubmitted edits could break. It names the code to look at, with lines, what the compiler rejects, and the tests to run, so you do not have to search for callers.',
      input: {},
      writes: true,
      run: async (agent) => {
        const { worktree, base } = agent;
        if (!worktree || !existsSync(worktree)) throw new UserError('You have no worktree, so there are no edits to check.');
        const marked = await unresolved(worktree);
        if (marked.length) throw new UserError(`Resolve the conflict markers first: ${marked.join(', ')}`);
        const head = await snapshot(worktree, base);
        if (!await git(worktree, ['diff', '--name-only', base, head])) return 'You have not changed anything yet.';
        const found = await graph.predict(base, head).catch((e) => { throw new UserError(`This could not be worked out, so go on without it: ${(e as Error).message}`); });
        if (found.changes.length) found.tests.push(...moreTests(db, graph.read((project) => project), found.changes, found.tests));
        return asData('What your edits could affect', redact(report(found)));
      },
    }),
    get_context: tool({
      description: 'Get the code, tests, project rules and notes that matter for a task, with the reason for each piece. Use it when your work moves to a part of the code you have not seen.',
      input: { task: z.string().min(1).max(4000), files: z.array(z.string()).max(20).default([]).describe('Files that must be included') },
      run: async (_, { task, files }) => {
        await graph.refresh();
        const pack = await getContext({ graph, db }, { task, scope: files });
        return pack.items.length ? pack.text : 'Nothing in the landed code matches.';
      },
    }),
    record_note: tool({
      description: 'Save a decision or finding that later agents need and cannot see in the code, such as why something is done a certain way. Do not note what the code already says.',
      input: { body: z.string().min(1).max(4000), about: z.array(z.string()).max(10).default([]).describe('The files or functions it is about') },
      run: async (agent, { body, about }) => {
        await graph.refresh();
        const { id } = recordNote({ graph, db }, { author: agent.name, body, refs: about });
        return `Saved as note ${id}.`;
      },
    }),
  };
}
