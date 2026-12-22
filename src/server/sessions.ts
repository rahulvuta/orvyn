import { busyClaude, claudeSubagents, codexActivity } from './session-watch.ts';
import { claudeSummary, codexSummary, rollout } from './recovery.ts';
import type { Summary } from '../shared/recovery.ts';
import { listSessions, getSessionMessages, listSubagents, getSubagentMessages } from '@anthropic-ai/claude-agent-sdk';
import { realpathSync } from 'node:fs';
import type { Provider } from '../shared/types.ts';
import type { SavedSession, SessionLine, SessionList, Transcript } from '../shared/sessions.ts';
import { quiet } from './adapters/codex.ts';
import { UserError, redact, type Engine } from './engine.ts';
import { git } from './worktrees.ts';

type Item = Record<string, any>;
type Reader = {
  list(paths: string[]): Promise<SessionList>;
  history(session: SavedSession, child?: string): Promise<Transcript>;
};
const limit = 100;
const clean = (s: unknown, n = 200) => (typeof s === 'string' ? redact(s).slice(0, n) : '');
const canonical = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return '';
  }
};

export function transcript(items: Item[], more = false): Transcript {
  const lines: SessionLine[] = [];
  let truncated = more;
  function add(kind: SessionLine['kind'], value: unknown) {
    if (typeof value !== 'string' || !value.trim()) return;
    if (value.length > 6000) truncated = true;
    lines.push({ kind, text: clean(value, 6000) });
  }
  for (const item of items) {
    switch (item.type) {
      case 'user':
      case 'assistant':
      case 'userMessage': {
        const content = item.type === 'userMessage' ? item.content : item.message?.content;
        const role = item.type === 'assistant' ? 'assistant' : 'user';
        if (typeof content === 'string') add(role, content);
        if (Array.isArray(content))
          for (const block of content) {
            if (block?.type === 'text') add(role, block.text);
            if (block?.type === 'tool_use') add('tool', block.name);
          }
        break;
      }
      case 'agentMessage':
        add('assistant', item.text);
        break;
      case 'commandExecution':
        add('tool', 'Command · ' + clean(item.status));
        break;
      case 'fileChange':
        add('tool', 'File edits · ' + clean(item.status));
        break;
      case 'mcpToolCall':
        add('tool', clean(item.server) + ' / ' + clean(item.tool));
        break;
    }
  }
  return { lines: lines.slice(-200), truncated: truncated || lines.length > 200 };
}

const claude: Reader = {
  async list(paths) {
    const busy = await busyClaude();
    const rows = await listSessions({ dir: paths[0], includeWorktrees: true, includeProgrammatic: false, limit: limit + 1 });
    const subagents = await claudeSubagents(new Set(rows.map((r) => r.sessionId)), Date.now() - 3_600_000);
    return {
      sessions: rows
        .filter((r) => !r.archived && r.cwd)
        .slice(0, limit)
        .map((r) => ({
          id: r.sessionId,
          provider: 'claude',
          origin: 'Claude Code',
          cwd: r.cwd!,
          updated: r.lastModified,
          active: busy.has(r.sessionId),
          title: clean(r.customTitle || r.summary || r.firstPrompt) || 'Claude session',
          branch: clean(r.gitBranch),
          ...(subagents.has(r.sessionId) && { subagents: subagents.get(r.sessionId)!.map((a) => ({ ...a, title: clean(a.title) })) }),
        })),
      more: rows.length > limit,
    };
  },
  async history(s, child) {
    const options = { dir: s.cwd };
    const subagents = (await listSubagents(s.id, options)).filter((id) => /^[a-zA-Z0-9_-]+$/.test(id));
    if (child && !subagents.includes(child)) throw new UserError('Unknown subagent.');
    const messages = child ? await getSubagentMessages(s.id, child, options) : await getSessionMessages(s.id, options);
    const named = new Map((await claudeSubagents(new Set([s.id]), 0)).get(s.id)?.map((a) => [a.id, clean(a.title)]));
    return { ...transcript(messages), subagents: subagents.map((id) => ({ id, title: named.get(id) ?? `Subagent ${id}` })) };
  },
};
// Paths stay server-side and expire with the listing.
const logs = new WeakMap<SavedSession, string>();
const codex: Reader = {
  async list(paths) {
    const c = await quiet();
    try {
      const result = await c.request('thread/list', {
        cwd: paths.length === 1 ? paths[0] : paths,
        limit,
        sortKey: 'updated_at',
        archived: false,
        modelProviders: [],
        sourceKinds: ['cli', 'vscode', 'appServer', 'unknown', 'subAgent', 'subAgentThreadSpawn', 'subAgentReview', 'subAgentOther'],
        useStateDbOnly: true,
      });
      return {
        more: !!result.nextCursor,
        sessions: result.data
          .filter((r: Item) => !r.ephemeral)
          .map((r: Item) => {
            const session: SavedSession = {
              id: r.id,
              provider: 'codex',
              title: clean(r.name || r.agentNickname || r.preview) || 'Codex thread',
              origin:
                clean(r.originator) ||
                ({ cli: 'Codex CLI', vscode: 'VS Code', appServer: 'App Server' } as Record<string, string>)[r.source] ||
                (r.parentThreadId ? 'Codex subagent' : 'Codex'),
              cwd: r.cwd,
              branch: clean(r.gitInfo?.branch),
              model: clean(r.model),
              updated: r.updatedAt * 1000,
              active: r.status?.type === 'active',
              // Codex reviews its own approvals in threads nobody started.
              ...(r.source?.subAgent?.other === 'guardian' && { helper: true }),
            };
            if (typeof r.path === 'string') logs.set(session, r.path);
            return session;
          }),
      };
    } finally {
      c.close();
    }
  },
  async history(s) {
    const c = await quiet();
    try {
      const page = await c.request('thread/turns/list', { threadId: s.id, itemsView: 'full', limit: 30, sortDirection: 'desc' });
      return transcript(
        page.data.toReversed().flatMap((t: Item) => t.items),
        !!page.nextCursor,
      );
    } finally {
      c.close();
    }
  },
};

// Recheck membership on every read and fork. No caller-supplied path reaches a provider.
export function sessionLibrary(engine: Engine, readers: Record<Provider, Reader> = { claude, codex }) {
  return async function lookup(provider: Provider, project: string, id?: string, history = false, child?: string, offset?: number) {
    if (!project || engine.project()?.path !== project) throw new UserError('Reopen the current project before browsing sessions.');
    const managed = new Set(engine.agents().map((a) => a.worktree && canonical(a.worktree)));
    const trees = await git(project, ['worktree', 'list', '--porcelain', '-z']);
    const paths = [
      ...new Set([
        canonical(project),
        ...trees
          .split('\0')
          .filter((x) => x.startsWith('worktree '))
          .map((x) => canonical(x.slice(9))),
      ]),
    ].filter((p) => p && !managed.has(p));
    if (!paths.length) throw new UserError('No eligible checkout.');
    const reader = readers[provider];
    const list = await reader.list(paths).catch(() => {
      throw new UserError('Could not list local sessions. Check the provider installation and retry.');
    });
    const sessions = list.sessions.filter(
      (s) =>
        s.provider === provider &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(s.id) &&
        paths.includes(canonical(s.cwd)) &&
        !engine.ownsSession(provider, s.id),
    );
    if (provider === 'codex' && offset === undefined) {
      const recent = sessions.filter((s) => id ? s.id === id : Date.now() - s.updated < 3600000 || s.active);
      for (let i = 0; i < recent.length; i += 8)
        await Promise.all(recent.slice(i, i + 8).map((s) => codexActivity(s, logs.get(s))));
    }
    if (offset !== undefined) {
      const batch = [...sessions.filter((s) => !s.helper), ...sessions.filter((s) => s.helper)].slice(offset, offset + 5);
      const rows: Summary[] = [];
      const c = provider === 'codex' && batch.length ? await quiet() : undefined;
      try {
        for (const s of batch) {
          if (engine.project()?.path !== project) throw new UserError('The project changed.');
          try {
            if (c) {
              const page = await c.request('thread/turns/list', {
                threadId: s.id,
                itemsView: 'full',
                limit: 30,
                sortDirection: 'desc',
              });
              rows.push(codexSummary(s.id, page.data.toReversed(), !!page.nextCursor, await rollout(s.id, logs.get(s)), s.cwd));
            } else rows.push(claudeSummary(s.id, await getSessionMessages(s.id, { dir: s.cwd }), s.cwd));
          } catch {
            rows.push({ id: s.id, actions: [], partial: true, unavailable: true });
          }
        }
      } finally {
        c?.close();
      }
      if (engine.project()?.path !== project) throw new UserError('The project changed.');
      return { rows, more: offset + batch.length < sessions.length };
    }
    const session = sessions.find((s) => s.id === id);
    if (id !== undefined && !session) throw new UserError('This session is no longer available in this repository.');
    if (session && !history && session.active) throw new UserError('Wait for the provider to finish its turn.');
    const result =
      history && session
        ? await reader.history(session, child).catch(() => {
            throw new UserError('The provider could not read this transcript. Refresh the list and try again.');
          })
        : { sessions, more: list.more };
    if (engine.project()?.path !== project) throw new UserError('The project changed.');
    return result;
  };
}
