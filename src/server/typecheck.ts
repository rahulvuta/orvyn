import { posix } from 'node:path';
import { ts, type Project } from 'ts-morph';
import type { GraphEdge } from '../shared/graph.ts';
import type { Break } from '../shared/impact.ts';
import { gitText, type FileFacts } from './extract.ts';

export type Code = { commit: string; facts: Map<string, FileFacts>; wired: GraphEdge[]; project: Project };

const LIMIT_MS = 15_000, MAX_LISTED = 50;

/** Follow `strict` unless set by themselves. */
const STRICT = ['noImplicitAny', 'noImplicitThis', 'strictNullChecks', 'strictFunctionTypes', 'strictBindCallApply', 'strictPropertyInitialization', 'strictBuiltinIteratorReturn', 'useUnknownInCatchVariables'] as const;
const EXTRA = ['checkJs', 'exactOptionalPropertyTypes', 'noFallthroughCasesInSwitch', 'noImplicitOverride', 'noImplicitReturns', 'noPropertyAccessFromIndexSignature', 'noUncheckedIndexedAccess', 'noUnusedLocals', 'noUnusedParameters'] as const;

/** What packages usually add to the language's own types. Packages are not in a commit. */
const OUTSIDE = `interface ImportMeta { [name: string]: any }
interface ErrorConstructor { [name: string]: any }
declare namespace JSX {
  type Element = any;
  interface IntrinsicElements { [name: string]: any }
  interface IntrinsicAttributes { key?: any; ref?: any }
  interface ElementAttributesProperty { props: {} }
  interface ElementChildrenAttribute { children: {} }
}`;

const NO_NAME = new Set([2304, 2503, 2552]), NO_MODULE = new Set([2307, 2792, 2882]);
/** What a missing package causes by itself: globals of Node, a test runner or the browser, an unknown base class, an unused @ts-expect-error, an augmented package. */
const NOISE = new Set([2318, 2578, 2580, 2581, 2582, 2583, 2584, 2591, 2592, 2593, 2664, 2688, 2867, 2868, 4112]);
/** Where a value from a package ends up without a type. */
const UNTYPED = /globalThis|\bunknown\b|on type '\{\}'|^Type '\{\}' must|expression of type 'any'/;

/** What a check or an assignment before it can rule out. Neither does if a package is involved, so in edited files such an error proves nothing. */
const NULLISH = /\b(null|undefined)\b/, NARROWED = /does not exist on type| \| /, ASSERTS = /\b(assert|invariant)\b/;

/**
 * What the compiler rejects in these files now and accepted before. Undefined if it can check none of them.
 * The packages a repository uses are missing here, so whatever that alone could cause is left out: it can miss an error, but should not make one up.
 */
export function newErrors(repo: string, old: Code, now: Code, files: string[]): Break[] | undefined {
  const end = Date.now() + LIMIT_MS;
  const found = errors(repo, now, files, end);
  if (!found) return;
  const names = new Map<string, Set<string>>();
  const likely = found.filter(({ file, code, message }) => {
    const [, quoted = ''] = /'([^']*)'/.exec(message) ?? [];
    if (NO_NAME.has(code)) {
      // Only a name this file had. Any other may well come from a package, or from the browser.
      if (!names.has(file)) names.set(file, declared(source(old, file)));
      return names.get(file)!.has(quoted) && !new RegExp(`^(declare (var|function)|interface|type) ${quoted.replaceAll('$', '\\$')}\\b`, 'm').test(browser(now));
    }
    // The graph tells a path that should be in the repository from a package.
    if (NO_MODULE.has(code)) return old.facts.has(file) && now.facts.get(file)!.edges.some((e) => e.kind === 'imports' && !e.to && e.text === quoted);
    return !NOISE.has(code) && !(code >= 7000 && code < 8000 && code !== 7053) && !UNTYPED.test(message);
  });
  const before = new Set(likely.length ? errors(repo, old, [...new Set(likely.map((e) => e.file))], end)?.map((e) => e.key) : []);
  const fresh = likely.filter((e) => !before.has(e.key));
  if (!fresh.length) return [];
  const partly = partlyKnown(now);
  const unsure = ({ file, message }: { file: string; message: string }) => old.facts.get(file)?.hash !== now.facts.get(file)!.hash
    && (NULLISH.test(message) || (NARROWED.test(message) && ASSERTS.test(source(now, file)!.text)));
  const real = fresh.filter((e) => !unsure(e) && !e.message.match(/[\w$]+/g)?.some((w) => partly.has(w)));
  const listed = new Map<string, Break>();
  for (const { file, line, message } of real) {
    const [at] = now.facts.get(file)!.nodes.filter((n) => n.kind !== 'file' && n.line <= line && n.endLine >= line).sort((a, b) => a.endLine - a.line - (b.endLine - b.line));
    const id = at?.id ?? file, key = `${id} ${message}`;
    if (!listed.has(key)) listed.set(key, { id, file, line, message: message.replace(/\s+/g, ' ').slice(0, 300) });
  }
  return [...listed.values()].slice(0, MAX_LISTED);
}

/** The names a file declares or imports, at any depth. */
function declared(sf: ts.SourceFile | undefined) {
  const names = new Set<string>();
  const visit = (n: ts.Node): void => {
    if ((ts.isDeclarationStatement(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isParameter(n) || ts.isTypeParameterDeclaration(n) || ts.isImportClause(n) || ts.isImportSpecifier(n) || ts.isNamespaceImport(n)) && n.name && ts.isIdentifier(n.name)) names.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  if (sf) visit(sf);
  return names;
}

const browser = (c: Code) => c.project.getProgram().compilerObject.getSourceFiles().find((f) => f.fileName.endsWith('/lib.dom.d.ts'))?.text ?? '';
const source = (c: Code, file: string) => c.project.getSourceFile(`/${file}`)?.compilerNode;

function errors(repo: string, code: Code, files: string[], end: number) {
  const settings = settingsAt(repo, code.commit);
  const groups = Map.groupBy(files.filter((f) => {
    const text = source(code, f)?.text;
    return text !== undefined && (/\.[cm]?tsx?$/.test(f) || settings(f).checkJs || /^\s*(\/\/|\/\*)\s*@ts-check\b/m.test(text.slice(0, 1000)));
  }), (f) => JSON.stringify(settings(f)));
  if (!groups.size) return;
  const stop: ts.CancellationToken = {
    isCancellationRequested: () => Date.now() > end,
    throwIfCancellationRequested: () => { if (Date.now() > end) throw new Error('Checking the types took too long.'); },
  };
  // The files and libraries are loaded already, and the graph knows where every import leads.
  const loaded = new Map(code.project.getProgram().compilerObject.getSourceFiles().map((f) => [f.fileName, f]));
  loaded.set('/orvyn-outside.d.ts', ts.createSourceFile('/orvyn-outside.d.ts', OUTSIDE, ts.ScriptTarget.ESNext));
  const lib = [...loaded.keys()].find((f) => f.endsWith('/lib.esnext.d.ts'))!;
  const host: ts.CompilerHost = {
    getSourceFile: (f) => loaded.get(f), fileExists: (f) => loaded.has(f), readFile: (f) => loaded.get(f)?.text, writeFile: () => {},
    getDefaultLibFileName: () => lib, getDefaultLibLocation: () => posix.dirname(lib), getCurrentDirectory: () => '/', getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
    resolveModuleNames: (wanted, from) => {
      const leads = new Map<string, { path?: string }>(JSON.parse(code.facts.get(from.slice(1))?.deps ?? '[]'));
      return wanted.map((name) => { const { path } = leads.get(name) ?? {}; return path ? { resolvedFileName: `/${path}`, extension: posix.extname(path) } as ts.ResolvedModuleFull : undefined; });
    },
  };
  // Whatever declares something for everyone belongs to the program even if nobody imports it.
  const everywhere = [...code.facts].filter(([, f]) => f.global).map(([f]) => f);
  return [...groups].flatMap(([options, group]) => {
    // Only the language itself: with the browser's types and without Node's, a timer would be a number.
    const program = ts.createProgram({ host, rootNames: [...new Set([...group, ...everywhere])].map((f) => `/${f}`).concat('/orvyn-outside.d.ts'), options: { ...code.project.getCompilerOptions(), lib: ['lib.esnext.d.ts'], ...JSON.parse(options) } });
    return group.flatMap((file) => {
      stop.throwIfCancellationRequested();
      const sf = program.getSourceFile(`/${file}`)!;
      return [...program.getSyntacticDiagnostics(sf, stop), ...program.getSemanticDiagnostics(sf, stop)].filter((d) => d.category === ts.DiagnosticCategory.Error).map((d) => {
        const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
        // Not the line, which moves, and not the suggestion, which new code elsewhere can change.
        return { file, code: d.code, message, line: sf.getLineAndCharacterOfPosition(d.start ?? 0).line + 1, key: `${file} ${message.replace(/[.,] Did you mean [^]*$/, '')}` };
      });
    });
  });
}

/** How strict the nearest tsconfig.json asks the compiler to be. One that only points to others gives way to the first that says. */
function settingsAt(repo: string, commit: string) {
  const readFile = (p: string) => { try { return gitText(repo, commit, p.slice(1)); } catch { return undefined; } };
  const host: ts.ParseConfigHost = { useCaseSensitiveFileNames: true, readDirectory: () => [], readFile, fileExists: (p) => readFile(p) !== undefined };
  const read = (path: string): ts.CompilerOptions | undefined => {
    const text = readFile(path);
    if (text === undefined) return;
    const { options, projectReferences = [] } = ts.parseJsonConfigFileContent(ts.parseConfigFileTextToJson(path, text).config ?? {}, host, posix.dirname(path), undefined, path);
    if (options.strict !== undefined) return options;
    for (const { path: p } of projectReferences) { const other = p.endsWith('.json') && p !== path ? read(p) : read(`${p}/tsconfig.json`); if (other?.strict !== undefined) return other; }
    return options;
  };
  const known = new Map<string, ts.CompilerOptions>();
  const of = (folder: string): ts.CompilerOptions => {
    if (!known.has(folder)) {
      const o = read(posix.join(folder, 'tsconfig.json')) ?? (folder === '/' ? {} : of(posix.dirname(folder)));
      known.set(folder, Object.fromEntries([['strict', o.strict ?? false], ...STRICT.map((k) => [k, o[k] ?? o.strict ?? false]), ...EXTRA.map((k) => [k, o[k] ?? false])]));
    }
    return known.get(folder)!;
  };
  return (file: string) => of(posix.dirname(`/${file}`));
}

/** Classes and interfaces that build on something from a package. What they get from it is unknown, so an error that names one proves nothing. */
function partlyKnown({ project }: Code) {
  const checker = project.getTypeChecker().compilerObject;
  const names = new Set<string>(), bases: [string, string][] = [];
  const visit = (n: ts.Node, outside: boolean): void => {
    // Code that adds to the globals or to a package shows only its own part.
    outside ||= ts.isModuleDeclaration(n) && (ts.isStringLiteral(n.name) || (n.flags & ts.NodeFlags.GlobalAugmentation) !== 0);
    if (ts.isClassLike(n) || ts.isInterfaceDeclaration(n)) {
      const name = n.name?.text ?? (ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : '');
      if (name && outside) names.add(name);
      for (const t of n.heritageClauses?.flatMap((h) => (h.token === ts.SyntaxKind.ExtendsKeyword ? [...h.types] : [])) ?? []) {
        if (checker.getTypeAtLocation(ts.isClassLike(n) ? t.expression : t).flags & ts.TypeFlags.Any) names.add(name);
        else if (name) for (const w of t.getText().match(/[\w$]+/g) ?? []) bases.push([name, w]);
      }
    }
    ts.forEachChild(n, (c) => visit(c, outside));
  };
  for (const f of project.getSourceFiles()) visit(f.compilerNode, false);
  for (let size = -1; size !== names.size;) { size = names.size; for (const [name, base] of bases) if (names.has(base)) names.add(name); }
  names.delete('');
  return names;
}
