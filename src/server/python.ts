import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, posix } from 'node:path';
import type { FileFacts, Known } from './extract.ts';

const SKIP = /(^|\/)(venv|site-packages|__pycache__)\/|(_pb2(_grpc)?|[._-](generated|gen))\.py$/i;
export const isPython = (path: string) => path.endsWith('.py') && !SKIP.test(path);
/** Modules that Python can import and the graph does not read. */
const UNREAD = /\.(py|pyi|pyx|so|pyd)$/;

/**
 * The Python side of `extract`: what each file declares and how it connects, found by python.py.
 * Without a working python3 a file is only itself, and it is tried again next time.
 * shortcut: reads all Python files again when any changed, about 2 s for 100,000 lines. Read only what a change reaches if that is too slow.
 */
export function readPython(tree: Map<string, string>, texts: Map<string, string>, known: Record<string, Known> | null): Record<string, FileFacts> {
  if (!texts.size) return {};
  const others = [...tree.keys()].filter((p) => UNREAD.test(p) && !texts.has(p)).sort();
  // What is skipped decides whether an import is missing, so it belongs to what a file depends on.
  const deps = createHash('sha1').update(others.join('\0')).digest('hex');
  const before = Object.keys(known ?? {}).filter((p) => p.endsWith('.py'));
  if (before.length === texts.size && before.every((p) => texts.has(p) && known![p].hash === tree.get(p) && known![p].deps === deps)) return {};

  let read: Record<string, Pick<FileFacts, 'nodes' | 'edges' | 'wires'>> | null = null;
  try {
    // It gets only text, and -I keeps the environment and the working directory out of what it imports.
    read = JSON.parse(execFileSync('python3', ['-I', join(import.meta.dirname, 'python.py')], { cwd: import.meta.dirname, input: JSON.stringify({ files: Object.fromEntries(texts), others }), maxBuffer: 1024 * 1024 * 1024, timeout: 300_000, stdio: ['pipe', 'pipe', 'ignore'] }).toString());
  } catch { /* no python3, or it failed */ }
  return Object.fromEntries([...texts].map(([path, text]): [string, FileFacts] => [path, {
    hash: tree.get(path)!, deps: read ? deps : 'unread', global: false, wires: read?.[path]?.wires ?? [],
    nodes: [{ id: path, file: path, kind: 'file', name: posix.basename(path), line: 1, endLine: text.split('\n').length, signature: '', doc: '', exported: true }, ...read?.[path]?.nodes ?? []],
    edges: read?.[path]?.edges ?? [],
  }]));
}

/** The statements in some lines of Python, one per line and each after its depth, so only what Python itself ignores is lost: comments, blank lines, line breaks inside brackets and the width of an indent. */
export function statements(text: string): string[] {
  let depth = 0;
  const joined = text.replace(/("""|''')(?:\\[^]|[^\\])*?\1|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'|#.*|\\\r?\n|[([{\])}\n]/g, (m) => {
    if (m[0] === '#') return '';
    if (m === '\n') return depth ? '\r' : m;
    if (m[0] === '\\') return ' ';
    if (m.length === 1) { depth = Math.max(0, depth + ('([{'.includes(m) ? 1 : -1)); return m; }
    return m.replaceAll('\n', ' ');
  });
  const open: number[] = [];
  return joined.replace(/(?<=[([{]) *\r\s*|,? *\r\s*(?=[)\]}])/g, '').split('\n').filter((l) => l.trim()).map((l) => {
    const indent = l.search(/\S/);
    while (open.length && open.at(-1)! > indent) open.pop();
    if (open.at(-1) !== indent) open.push(indent);
    return `${open.length - 1} ${l.replace(/\s+/g, ' ').trim()}`;
  });
}

/** Every top-level statement of the file that gives names a value, by name. */
export function assigned(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const blocks: string[][] = [];
  for (const s of statements(text)) if (s.startsWith('0 ') || !blocks.length) blocks.push([s]); else blocks.at(-1)!.push(s);
  for (const block of blocks) {
    const names = block.flatMap((s) => /^\d+ ([\w, ()*]+?) ?(?::[^=]+)?(?:[-+*/|&%@^]|\/\/|<<|>>|\*\*)?=(?!=)/.exec(s)?.[1].match(/\w+/g) ?? []);
    for (const name of new Set(names)) found.set(name, `${found.get(name) ?? ''}\n${block.join('\n')}`);
  }
  return found;
}
