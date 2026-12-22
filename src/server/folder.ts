import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { GraphEdge, GraphNode } from '../shared/graph.ts';
import { writesInside } from './worktrees.ts';

/** The folder in a project where the user tells Orvyn about it. It is theirs to edit and to commit. */
export const FOLDER = '.orvyn';

const path = z.string().trim().min(1).max(500);
const link = z.object({ from: path, to: path, why: z.string().max(500).optional() });
const settings = z.object({ ignore: z.array(path).max(200).default([]), contextTokens: z.number().int().min(200).max(20_000).nullable().default(null) });
const links = z.object({ add: z.array(link).max(1000).default([]), remove: z.array(link).max(1000).default([]) });

export type HandLink = z.infer<typeof link>;
export type Folder = z.infer<typeof settings> & z.infer<typeof links> & {
  notes: { title: string; body: string }[];
  /** What could not be read, in words for the user. That file then counts as empty. */
  problems: string[];
};

/** What a new folder starts with. */
export const TEMPLATE: Record<string, string> = {
  [`${FOLDER}/settings.json`]: `${JSON.stringify({ ignore: [], contextTokens: null }, null, 2)}\n`,
  [`${FOLDER}/links.json`]: `${JSON.stringify({ add: [], remove: [] }, null, 2)}\n`,
  [`${FOLDER}/notes.md`]: `# Orvyn

What you write here helps every agent that works on this project. Commit this folder to share it. The code graph itself is not in it, since it changes with every commit.

- \`settings.json\`: \`ignore\` lists files and folders the graph leaves out, such as \`"legacy/"\`. \`contextTokens\` is how much context a new agent gets, 4,000 if it is \`null\`.
- \`links.json\`: links you \`add\` or \`remove\`, which override the graph. For example \`{ "from": "src/jobs.ts#run", "to": "src/mail.ts#send", "why": "called by name" }\`. A file path alone stands for all of its code.
- Notes: each \`## Title\` below is one note. An agent gets it when it names a file it works on or fits its task.
`,
};

/** Reads the folder as it is on disk now, whether committed or not. */
export function readFolder(repo: string): Folder {
  const problems: string[] = [];
  const read = (name: string) => {
    const file = `${FOLDER}/${name}`;
    try {
      // A link out of the repository could hand private files to an agent.
      if (!writesInside(repo, file)) { problems.push(`${file} leads out of the project.`); return ''; }
      return readFileSync(join(repo, file), 'utf8').slice(0, 500_000);
    } catch { return ''; }
  };
  const json = <T extends z.ZodType>(name: string, shape: T): z.infer<T> => {
    const text = read(name);
    if (!text.trim()) return shape.parse({});
    try { return shape.parse(JSON.parse(text)); } catch (e) {
      const why = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`)[0] : (e as Error).message;
      problems.push(`${FOLDER}/${name} is not used. ${why}`);
      return shape.parse({});
    }
  };
  const notes = read('notes.md').split(/^## +/m).slice(1).map((s) => { const [title, ...body] = s.split('\n'); return { title: title.trim(), body: body.join('\n').trim() }; }).filter((n) => n.body);
  return { ...json('settings.json', settings), ...json('links.json', links), notes, problems };
}

/** Changes when the graph has to be made again because of the folder. Empty if the folder says nothing about it. */
export const markOf = (f: Folder) => (f.ignore.length || f.add.length || f.remove.length ? JSON.stringify([f.ignore, f.add, f.remove]) : '');

export const isIgnored = (f: Folder, file: string) => f.ignore.some((i) => { const p = i.replace(/^\.?\//, '').replace(/\/$/, ''); return file === p || file.startsWith(`${p}/`); });

/** `spec` is an id, or a file that stands for all of its code. */
const covers = (spec: string, id: string) => id === spec || id.startsWith(`${spec}#`);

export const isRemoved = (f: Pick<Folder, 'remove'>, from: string, to: string | null) => !!to && f.remove.some((l) => covers(l.from, from) && covers(l.to, to));

/** The links added by hand whose two ends both exist. */
export const handMade = (f: Pick<Folder, 'add'>, node: (id: string) => Pick<GraphNode, 'file' | 'line'> | undefined): GraphEdge[] => f.add.flatMap(({ from, to, why }) => {
  const [a, b] = [node(from), node(to)];
  return a && b ? [{ from, to, toFile: b.file, kind: 'by-hand' as const, text: why || to, file: a.file, line: a.line }] : [];
});
