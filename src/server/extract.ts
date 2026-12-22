import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { Project, ts } from 'ts-morph';
import { isIgnored, type Folder } from './folder.ts';
import type { EdgeKind, GraphEdge, GraphNode, NodeKind, Wire } from '../shared/graph.ts';
import { isPython, readPython } from './python.ts';
import { join, wiring, type InlineRoute } from './wires.ts';

/** What an earlier run stored about a file, to see what has to be read again. */
export type Known = { hash: string; deps: string; global: boolean; wires: Wire[] };
export type FileFacts = Known & { nodes: GraphNode[]; edges: GraphEdge[] };
/** `changed` holds the files read again, `removed` those that are gone. Everything else is still right.
 * `wired` holds every link made by a shared name, also between files that were not read again. */
export type Extraction = { total: number; changed: Record<string, FileFacts>; removed: string[]; wired: GraphEdge[]; code: Loaded };
/** Files that were parsed, by content and path. Versions of one repository share most of them. */
export type Parsed = Map<string, ts.SourceFile>;
/** The code of one commit. The compiler reads only the files it is asked about and what those import. */
export type Loaded = { source(path: string): ts.SourceFile | undefined; program(paths: Iterable<string>, options?: ts.CompilerOptions, extra?: ts.SourceFile): ts.Program };
export type Progress = { done: number; total: number; file: string };
type Input = { repo: string; commit: string; known: Record<string, Known> | null; parsed?: Parsed; folder?: Folder };

const CODE = /\.[cm]?[jt]sx?$/;
const SKIP = /(^|\/)(node_modules|bower_components|generated|__generated__|\.[^/]+)\/|(^|\/)\.env|[.-](generated|gen|min|bundle)\.[cm]?[jt]sx?$/i;
// Inside `src`, a folder called `build` is source code.
const OUTPUT = /^(?!(.*\/)?src\/)(.*\/)?(dist|build|out|coverage|vendor)\//;
const GENERATED = /@generated|\bDO NOT EDIT\b|auto-?generated/i;
const MAX_BYTES = 1_000_000;

export const git = (repo: string, args: string[], input?: string) => execFileSync('git', args, { cwd: repo, input, maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

/** One file as it is at a commit. */
export const gitText = (repo: string, commit: string, path: string) => git(repo, ['show', `${commit}:${path}`]).toString();

/** Reads a commit straight from Git, so nobody's working copy can leak in. Ignored files are not in a commit. */
export function readCommit(repo: string, commit: string) {
  const tree = new Map<string, string>();
  const wanted: string[] = [];
  for (const entry of git(repo, ['ls-tree', '-r', '-z', '-l', commit]).toString().split('\0')) {
    const [, mode, hash, size, path] = /^(\d+) blob (\w+) +(\d+)\t([^]*)$/.exec(entry) ?? [];
    if (!path || mode === '120000') continue; // a symlink's content is only a path
    tree.set(path, hash);
    if (!SKIP.test(path) && !OUTPUT.test(path) && Number(size) <= MAX_BYTES && (CODE.test(path) || isPython(path) || /(^|\/)(package|tsconfig[^/]*)\.json$/.test(path))) wanted.push(path);
  }
  const out = wanted.length ? git(repo, ['cat-file', '--batch'], `${wanted.map((p) => tree.get(p)).join('\n')}\n`) : Buffer.alloc(0);
  const texts = new Map<string, string>();
  let at = 0;
  for (const path of wanted) {
    const start = out.indexOf(10, at) + 1;
    const end = start + Number(out.toString('latin1', at, start).trim().split(' ')[2]);
    texts.set(path, out.toString('utf8', start, end));
    at = end + 1;
  }
  return { tree, texts };
}

const OPTIONS: ts.CompilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, strict: true, noEmit: true, allowJs: true, allowImportingTsExtensions: true, experimentalDecorators: true, types: [] };

let language: Map<string, ts.SourceFile> | undefined;
/** The language's own types, which ts-morph carries with it. */
export function libraries() {
  if (!language) {
    const project = new Project({ useInMemoryFileSystem: true, compilerOptions: OPTIONS });
    project.createSourceFile('/empty.ts', ''); // without any file they are not read
    language = new Map(project.getProgram().compilerObject.getSourceFiles().filter((f) => f.fileName !== '/empty.ts').map((f) => [f.fileName, f]));
  }
  return language;
}

function load(tree: Map<string, string>, texts: Map<string, string>, indexed: Set<string>, resolve: ReturnType<typeof resolver>, parsed: Parsed): Loaded {
  const source = (path: string) => {
    if (!indexed.has(path)) return;
    const key = `${tree.get(path)} ${path}`;
    if (!parsed.has(key)) parsed.set(key, ts.createSourceFile(`/${path}`, texts.get(path)!, ts.ScriptTarget.ESNext, true));
    return parsed.get(key);
  };
  return {
    source,
    program(paths, options = {}, extra) {
      const libs = libraries(), full = [...libs.keys()].find((f) => f.endsWith('/lib.esnext.full.d.ts'))!;
      const find = (f: string) => (f === extra?.fileName ? extra : libs.get(f) ?? source(f.slice(1)));
      const host: ts.CompilerHost = {
        getSourceFile: find, fileExists: (f) => !!find(f), readFile: (f) => find(f)?.text, writeFile: () => {},
        getDefaultLibFileName: () => full, getDefaultLibLocation: () => posix.dirname(full), getCurrentDirectory: () => '/', getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
        resolveModuleNames: (names, from) => names.map((name) => {
          const { path } = resolve(name, from.slice(1));
          return path ? { resolvedFileName: `/${path}`, extension: posix.extname(path) } as ts.ResolvedModuleFull : undefined;
        }),
      };
      return ts.createProgram({ host, rootNames: [...[...paths].map((p) => `/${p}`), ...extra ? [extra.fileName] : []], options: { ...OPTIONS, ...options } });
    },
  };
}

/** The names a file imports, once it was part of a program. */
const importsOf = (sf: ts.SourceFile) => ((sf as { imports?: readonly ts.StringLiteralLike[] }).imports ?? []).filter((l) => l.pos !== -1);

/**
 * Finds what the code declares and how it connects. The TypeScript compiler decides every link;
 * what it cannot follow is kept as unresolved. Given what is `known`, only affected files are read again.
 */
export function extract({ repo, commit, known, parsed = new Map(), folder }: Input, onProgress: (p: Progress) => void = () => {}): Extraction {
  const { tree, texts } = readCommit(repo, commit);
  if (folder?.ignore.length) for (const p of texts.keys()) if (isIgnored(folder, p)) texts.delete(p);
  const code = [...texts.keys()].filter((p) => CODE.test(p) && !GENERATED.test(texts.get(p)!.slice(0, 600))).sort();
  const indexed = new Set(code);
  const resolve = resolver(tree, texts, indexed);

  const loaded = load(tree, texts, indexed, resolve, parsed);

  // --- which files to read ---

  const edited = new Set(code.filter((p) => known?.[p]?.hash !== tree.get(p)));
  let program = loaded.program(edited), checker = program.getTypeChecker(); // which also finds what they import
  const now = new Map<string, Known>();
  const importers = new Map<string, string[]>();
  for (const path of code) {
    const before = edited.has(path) ? undefined : known![path], file = before ? undefined : loaded.source(path)!;
    const names = before ? (JSON.parse(before.deps) as [string][]).map(([name]) => name)
      : new Set([...importsOf(file!).map((l) => l.text), ...file!.referencedFiles.map((r) => (r.fileName.startsWith('.') ? r.fileName : `./${r.fileName}`))]);
    const deps = [...names].sort().map((name) => [name, resolve(name, path)] as const);
    for (const [, { path: to }] of deps) if (to) importers.set(to, [...importers.get(to) ?? [], path]);
    // What a file declares globally can be used without importing it.
    const global = before?.global ?? (!(ts.isExternalModule(file!) || (file as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator) || /^\s*declare\s+(global|module)\b/m.test(texts.get(path)!));
    now.set(path, { hash: tree.get(path)!, deps: JSON.stringify(deps), global, wires: [] });
  }
  const python = new Map([...texts].filter(([p, text]) => isPython(p) && !GENERATED.test(text.slice(0, 600))));
  const removed = Object.keys(known ?? {}).filter((p) => !indexed.has(p) && !python.has(p));
  const everything = !known || removed.some((p) => known[p].global) || [...edited].some((p) => known[p]?.global || now.get(p)!.global);
  // Importers of importers too: a re-export or an inferred type carries a change further than one step.
  const affected = new Set(everything ? code : code.filter((p) => edited.has(p) || known[p].deps !== now.get(p)!.deps));
  for (const path of affected) for (const p of importers.get(path) ?? []) affected.add(p);

  if (known && affected.size) {
    // What is declared for everyone can be used without an import, so it always belongs to the program.
    program = loaded.program(code.filter((p) => affected.has(p) || now.get(p)!.global));
    checker = program.getTypeChecker();
  }

  // --- what they declare ---

  type Declared = { nodes: Map<string, GraphNode>; owner: Map<ts.Node, string> };
  const declared = new Map<ts.SourceFile, Declared | null>();
  const declare = (sf: ts.SourceFile): Declared | null => {
    if (!declared.has(sf)) { const path = sf.fileName.slice(1); declared.set(sf, indexed.has(path) ? declarations(sf, path, isRunner, inlineRoutes(sf)) : null); }
    return declared.get(sf)!;
  };

  /** What the test runner is called is a package's or a global's business, never a function of this repository. */
  const isRunner = (name: ts.Identifier) => !symbolAt(name)?.declarations?.some((d) => ts.isFunctionDeclaration(d) && indexed.has(d.getSourceFile().fileName.slice(1)));

  const symbolAt = (n: ts.Node) => {
    const s = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
    return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  };

  /** The declared things a name stands for. What is not a node itself counts as part of the node around it. */
  const targets = (name: ts.Node): GraphNode[] => {
    const found = new Map<string, GraphNode>();
    for (const d of symbolAt(name)?.declarations ?? []) {
      const handed = handedOut(d);
      if (handed && handed !== name) { for (const t of targets(handed)) found.set(t.id, t); continue; }
      const at = declare(d.getSourceFile());
      for (let n: ts.Node | undefined = d; n && at; n = n.parent) {
        const id = at.owner.get(n);
        if (id) { found.set(id, at.nodes.get(id)!); break; }
      }
    }
    return [...found.values()];
  };

  const { wiresIn, inlineRoutes } = wiring({ checker, declare, symbolAt, targets });

  // --- how it connects ---

  const connect = (path: string): FileFacts => {
    const sf = loaded.source(path)!;
    const { nodes, owner } = declare(sf)!;
    const edges = new Map<string, GraphEdge>();
    const add = (from: string, to: string | null, toFile: string | null, kind: EdgeKind, at: ts.Node, text = '') => {
      const key = JSON.stringify([from, to, kind, text]);
      if (from !== to && !edges.has(key)) edges.set(key, { from, to, toFile, kind, text, file: path, line: lineOf(sf, at.getStart(sf)) });
    };
    const written = (n: ts.Node) => n.getText(sf).replace(/\s+/g, ' ').slice(0, 80);
    const isTest = (id: string) => nodes.get(id)?.kind === 'test';

    const link = (name: ts.Node, from: string, kind: EdgeKind) => {
      const found = targets(name);
      for (const t of found) {
        const isType = t.kind === 'interface' || t.kind === 'type';
        const as = kind === 'calls' || kind === 'uses' ? (isType ? 'uses-type' : isTest(from) ? 'tests' : kind) : kind;
        add(from, t.id, t.file, as, name);
      }
      return found.some((t) => t.id !== from);
    };

    for (const l of importsOf(sf)) {
      const { path: to, unresolved } = resolve(l.text, path);
      if (to || unresolved) add(path, to ?? null, to ?? null, 'imports', l, to ? '' : l.text);
    }

    const done = new Set<ts.Node>();
    const visit = (n: ts.Node, from: string, inType: boolean) => {
      from = owner.get(n) ?? from;
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n) || (ts.isExportAssignment(n) && ts.isIdentifier(n.expression))) return;
      const out = isJs(path) ? exportOf(n) : undefined;
      if (out && ts.isIdentifier(out.value)) return;
      if (out && ts.isObjectLiteralExpression(out.value)) { for (const p of out.value.properties) if (!handedOut(p)) visit(p, from, false); return; }
      if (ts.isHeritageClause(n)) for (const t of n.types) {
        const name = nameOf(t.expression);
        if (!name) continue;
        const kind = n.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements';
        if (!link(name, from, kind) && isAny(t.expression) && !external(t.expression)) add(from, null, null, kind, name, written(t.expression));
        done.add(name);
      }
      const callee = calleeOf(n);
      if (callee) {
        const name = nameOf(callee);
        const arg = ts.isCallExpression(n) ? n.arguments[0] : undefined;
        const loads = callee.kind === ts.SyntaxKind.ImportKeyword || isRequire(callee);
        if (loads) {
          const literal = arg && ts.isStringLiteralLike(arg) ? arg.text : null;
          if (literal === null || (!isJs(path) && callee.kind !== ts.SyntaxKind.ImportKeyword && resolve(literal, path).path !== undefined) || (!isJs(path) && resolve(literal, path).unresolved)) add(path, null, null, 'imports', n, written(n));
        } else if (name && link(name, from, 'calls')) done.add(name);
        else if (isAny(callee) && !unknownAlready(callee) && !external(callee)) { add(from, null, null, 'calls', n, written(callee)); if (name) done.add(name); }
      }
      if (ts.isIdentifier(n) && !done.has(n) && !isDeclaredName(n)) link(n, from, inType ? 'uses-type' : 'uses');
      const type = inType || (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n));
      ts.forEachChild(n, (c) => visit(c, from, type));
    };
    visit(sf, path, false);
    // Calling something is the stronger statement; the same name passed along adds nothing.
    for (const [key, e] of edges) if (e.kind === 'uses' && edges.has(JSON.stringify([e.from, e.to, 'calls', '']))) edges.delete(key);
    return { ...now.get(path)!, wires: wiresIn(path, sf), nodes: [...nodes.values()], edges: [...edges.values()] };
  };

  const isRequire = (n: ts.Node) => ts.isIdentifier(n) && n.text === 'require' && !symbolAt(n)?.declarations?.length;

  const isAny = (n: ts.Node) => (checker.getTypeAtLocation(n).flags & ts.TypeFlags.Any) !== 0;

  /** `a().b()` with an unknown `a` is one gap, not two. */
  const unknownAlready = (n: ts.Node): boolean => {
    const s = strip(n);
    if (ts.isCallExpression(s)) return isAny(s.expression);
    return (ts.isPropertyAccessExpression(s) || ts.isElementAccessExpression(s) || ts.isAwaitExpression(s)) && unknownAlready(s.expression);
  };

  /** True if a value is unknown only because it comes from a package or global that is not part of the graph. */
  const external = (n: ts.Node | undefined, seen = new Set<ts.Node>()): boolean => {
    if (!n || seen.has(n)) return false;
    seen.add(n);
    if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
      const own = checker.getSymbolAtLocation(n);
      if (!own) return !ts.isPropertyAccessExpression(n.parent) || n.parent.name !== n; // an undeclared global
      const real = symbolAt(n)?.declarations?.[0];
      if (real) return external(real, seen);
      const from = own.declarations?.[0] && ts.findAncestor(own.declarations[0], ts.isImportDeclaration);
      const required = own.declarations?.[0] && ts.findAncestor(own.declarations[0], ts.isVariableDeclaration)?.initializer;
      if (required) return external(required, seen);
      return !!from && ts.isStringLiteral(from.moduleSpecifier) && isPackage(from.moduleSpecifier.text, from.getSourceFile().fileName.slice(1));
    }
    if (ts.isPropertyAccessExpression(n)) { const s = checker.getSymbolAtLocation(n.name); return external(s?.declarations?.[0] ?? n.expression, seen); }
    if (ts.isVariableDeclaration(n) && !n.type && !n.initializer && ts.isForOfStatement(n.parent.parent)) return external(n.parent.parent.expression, seen);
    if (ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isPropertySignature(n) || ts.isParameter(n)) {
      if (n.type) return namesPackage(n.type, seen);
      if ('initializer' in n && n.initializer) return external(n.initializer as ts.Node, seen);
      if (!ts.isParameter(n)) return false;
      // A callback's argument comes from whoever is given the callback.
      const giver = ts.findAncestor(n.parent.parent, (p) => ts.isCallOrNewExpression(p) || ts.isJsxAttribute(p) || (ts.isStatement(p) && 'quit'));
      return !!giver && (ts.isCallOrNewExpression(giver) ? external(giver.expression, seen) : ts.isJsxAttribute(giver) && external(giver.parent.parent.tagName, seen));
    }
    if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) return external(ts.findAncestor(n, ts.isClassLike)?.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0].expression, seen);
    if (ts.isFunctionLike(n)) {
      if (n.type) return namesPackage(n.type, seen);
      const body = 'body' in n ? n.body as ts.Node | undefined : undefined;
      const returns = (b: ts.Node): boolean => (ts.isReturnStatement(b) ? external(b.expression, seen) : !ts.isFunctionLike(b) && !!ts.forEachChild(b, (c) => returns(c) || undefined));
      return !!body && (ts.isBlock(body) ? returns(body) : external(body, seen));
    }
    if (ts.isPropertyAssignment(n)) return external(n.initializer, seen);
    if (ts.isShorthandPropertyAssignment(n)) return external(checker.getShorthandAssignmentValueSymbol(n)?.declarations?.[0], seen);
    if (ts.isBindingElement(n)) {
      const from = ts.isObjectBindingPattern(n.parent) ? checker.getTypeAtLocation(n.parent).getProperty((n.propertyName ?? n.name).getText())?.declarations?.[0] : undefined;
      return external(from ?? n.parent.parent, seen);
    }
    if (ts.isCallExpression(n) && isRequire(n.expression)) return !!n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && isPackage(n.arguments[0].text, n.getSourceFile().fileName.slice(1));
    if (ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isElementAccessExpression(n) || ts.isAwaitExpression(n) || ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n)) return external(n.expression, seen);
    if (ts.isTaggedTemplateExpression(n)) return external(n.tag, seen);
    if (ts.isBinaryExpression(n)) return external(n.left, seen) || external(n.right, seen);
    if (ts.isConditionalExpression(n)) return external(n.whenTrue, seen) || external(n.whenFalse, seen);
    if (ts.isAsExpression(n)) return namesPackage(n.type, seen);
    return false;
  };
  const isPackage = (name: string, from: string) => { const r = resolve(name, from); return !r.path && !r.unresolved; };
  const namesPackage = (type: ts.Node, seen: Set<ts.Node>): boolean =>
    (ts.isTypeReferenceNode(type) && external(ts.isQualifiedName(type.typeName) ? type.typeName.left : type.typeName, seen)) || !!ts.forEachChild(type, (c) => namesPackage(c, seen) || undefined);

  const changed: Record<string, FileFacts> = readPython(tree, python, known);
  let done = 0;
  for (const path of [...affected].sort()) {
    onProgress({ done: done++, total: affected.size, file: path });
    changed[path] = connect(path);
  }
  const gone = new Set(removed);
  const wires = Object.entries({ ...known, ...changed }).filter(([p]) => !gone.has(p)).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, f]) => f.wires);
  return { total: code.length + python.size, changed, removed, wired: join(wires), code: loaded };
}

const lineOf = (sf: ts.SourceFile, at: number) => sf.getLineAndCharacterOfPosition(at).line + 1;

/**
 * Module lookup over the commit's files alone. A package is external and says nothing about this repository;
 * a path that should be here and is not, or a package that lives in this repository, is unresolved.
 */
function resolver(tree: Map<string, string>, texts: Map<string, string>, indexed: Set<string>) {
  const folders = new Set(['']);
  for (const p of tree.keys()) for (let d = posix.dirname(p); d !== '.' && !folders.has(d); d = posix.dirname(d)) folders.add(d);
  const host: ts.ParseConfigHost & ts.ModuleResolutionHost = {
    useCaseSensitiveFileNames: true, readDirectory: () => [],
    fileExists: (p) => tree.has(p.slice(1)), readFile: (p) => texts.get(p.slice(1)), directoryExists: (p) => folders.has(p.slice(1).replace(/\/$/, '')),
  };
  const workspaces = new Set<string>();
  const configs = new Map<string, ts.CompilerOptions>();
  for (const [p, body] of [...texts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const folder = posix.dirname(p);
    if (posix.basename(p) === 'package.json') { try { workspaces.add(JSON.parse(body).name); } catch { /* not ours to judge */ } }
    if (!/^tsconfig.*\.json$/.test(posix.basename(p)) || configs.get(folder)?.paths) continue;
    // Only path aliases are taken: everything else in it changes checking, not what links to what.
    const { paths, baseUrl, pathsBasePath } = ts.parseJsonConfigFileContent(ts.parseConfigFileTextToJson(`/${p}`, body).config ?? {}, host, posix.join('/', folder), undefined, `/${p}`).options;
    configs.set(folder, { paths, baseUrl, pathsBasePath });
  }
  const cache = new Map<string, { path?: string; unresolved?: true }>();
  return (name: string, from: string): { path?: string; unresolved?: true } => {
    let folder = posix.dirname(from);
    const key = `${folder}\0${name}`;
    const before = cache.get(key);
    if (before) return before;
    while (folder !== '.' && !configs.has(folder)) folder = posix.dirname(folder);
    const options = { ...configs.get(folder), module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
    const found = ts.resolveModuleName(name, `/${from}`, options, host).resolvedModule?.resolvedFileName.slice(1);
    const relative = /^\.{0,2}\//.test(name) || name === '.' || name === '..';
    const alias = Object.keys(options.paths ?? {}).some((p) => p !== '*' && (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));
    const own = workspaces.has(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
    // Found but deliberately not indexed, such as generated code or a stylesheet.
    const skipped = found !== undefined || (/\.\w+$/.test(name) && !/\.[cm]?[jt]sx?$/.test(name) && relative);
    const result = found && indexed.has(found) ? { path: found } : !skipped && (relative || alias || own || name.startsWith('#')) ? { unresolved: true as const } : {};
    cache.set(key, result);
    return result;
  };
}

export const strip = (n: ts.Node): ts.Node => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) ? strip(n.expression) : n);
const isFunction = (n: ts.Node | undefined): n is ts.ArrowFunction | ts.FunctionExpression => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));

/** The part of a called or extended expression that names it. */
export function nameOf(callee: ts.Node): ts.Node | undefined {
  const n = strip(callee);
  if (ts.isPropertyAccessExpression(n)) return n.name;
  if (ts.isElementAccessExpression(n)) return ts.isStringLiteralLike(n.argumentExpression) ? n.argumentExpression : undefined;
  return ts.isIdentifier(n) ? n : undefined;
}

function calleeOf(n: ts.Node): ts.Expression | undefined {
  if (ts.isCallExpression(n) || ts.isNewExpression(n)) return n.expression;
  if (ts.isTaggedTemplateExpression(n)) return n.tag;
  if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) return ts.isIdentifier(n.tagName) && /^[a-z]/.test(n.tagName.text) ? undefined : n.tagName as ts.Expression;
}

const isDeclaredName = (n: ts.Identifier) => {
  const p = n.parent as ts.Node & { name?: ts.Node; label?: ts.Node };
  return p.label === n || (p.name === n && !ts.isPropertyAccessExpression(p) && !ts.isShorthandPropertyAssignment(p));
};

const isJs = (path: string) => /\.[cm]?jsx?$/.test(path);

/** What `exports.name = value` or `module.exports = value` gives out. `name` is empty for the module as a whole. */
function exportOf(n: ts.Node): { name: string; value: ts.Expression } | undefined {
  const e = ts.isExpressionStatement(n) ? n.expression : n;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  const [, name] = /^(?:module\s*\.\s*)?exports(?:\s*\.\s*([\w$]+))?$/.exec(e.left.getText()) ?? [null, null];
  if (name === null) return;
  let value = e.right;
  while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = value.right;
  return { name: name ?? '', value };
}

/** The name that stands for the real thing, if this declaration only hands it out: `exports.a = b` or `module.exports = { a: b }`. */
export function handedOut(d: ts.Node): ts.Identifier | undefined {
  if (ts.isSourceFile(d) || !isJs(d.getSourceFile().fileName)) return;
  const inExports = ts.isObjectLiteralExpression(d.parent) && ts.isBinaryExpression(d.parent.parent) && exportOf(d.parent.parent);
  if (ts.isShorthandPropertyAssignment(d)) return inExports ? d.name : undefined;
  if (ts.isPropertyAssignment(d)) return inExports && ts.isIdentifier(d.initializer) ? d.initializer : undefined;
  const value = (exportOf(d) ?? exportOf(d.parent))?.value;
  return value && ts.isIdentifier(value) ? value : undefined;
}

/** Finds the nodes of one file, and which syntax belongs to which node. */
export function declarations(sf: ts.SourceFile, path: string, isRunner: (name: ts.Identifier) => boolean, routes: InlineRoute[] = []) {
  const nodes = new Map<string, GraphNode>();
  const owner = new Map<ts.Node, string>();
  nodes.set(path, { id: path, file: path, kind: 'file', name: posix.basename(path), line: 1, endLine: lineOf(sf, sf.end), signature: '', doc: '', exported: true });

  const listed = new Set<string>();
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) listed.add((e.propertyName ?? e.name).text);
    if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) listed.add(s.expression.text);
    const value = isJs(path) ? exportOf(s)?.value : undefined;
    if (value && ts.isIdentifier(value)) listed.add(value.text);
    if (value && ts.isObjectLiteralExpression(value)) for (const p of value.properties) { const name = handedOut(p); if (name) listed.add(name.text); }
  }
  const isExported = (s: ts.Node) => ts.canHaveModifiers(s) && !!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  const add = (kind: NodeKind, name: string, at: ts.Node, exported: boolean, end?: ts.Node) => {
    const id = `${path}#${name}`;
    owner.set(at, id);
    const text = sf.text.slice(at.getStart(sf), end ? end.getStart(sf) : at.end).replace(/\s+/g, ' ').replace(/ ?\{ ?$/, '').trim().slice(0, 300);
    const before = nodes.get(id);
    if (before) { // an overload, a merged interface, or a type sharing its value's name
      before.exported ||= exported;
      if (before.kind !== kind) return;
      if (kind === 'function' && !end) before.signature += `\n${text}`; // the implementation's own signature is not callable
      before.endLine = Math.max(before.endLine, lineOf(sf, at.end));
      return;
    }
    const doc = ts.getJSDocCommentsAndTags(at).filter(ts.isJSDoc).map((d) => ts.getTextOfJSDocComment(d.comment) ?? '').join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    nodes.set(id, { id, file: path, kind, name, line: lineOf(sf, at.getStart(sf)), endLine: lineOf(sf, at.end), signature: text, doc, exported });
  };

  const addClass = (c: ts.ClassLikeDeclaration, name: string, at: ts.Node, exported: boolean) => {
    const open = c.getChildren(sf).find((t) => t.kind === ts.SyntaxKind.OpenBraceToken);
    add('class', name, at, exported, open);
    owner.set(c, `${path}#${name}`);
    for (const m of c.members) {
      const field = ts.isPropertyDeclaration(m) && m.initializer ? strip(m.initializer) : undefined;
      const body = ts.isMethodDeclaration(m) || ts.isAccessor(m) ? m.body : isFunction(field) ? field.body : undefined;
      if (m.name && !ts.isComputedPropertyName(m.name) && (ts.isMethodDeclaration(m) || ts.isAccessor(m) || isFunction(field))) add('function', `${name}.${m.name.getText(sf)}`, m, exported, body);
    }
  };

  const addValue = (name: string, at: ts.Node, value: ts.Node | undefined, exported: boolean) => {
    const v = value && strip(value);
    if (isFunction(v)) add('function', name, at, exported, v.body);
    else if (v && ts.isClassExpression(v)) addClass(v, name, at, exported);
    else if (exported) add('constant', name, at, exported);
  };

  const addNames = (name: ts.BindingName, exported: boolean) => {
    if (!ts.isIdentifier(name)) for (const e of name.elements) if (ts.isBindingElement(e)) { if (ts.isIdentifier(e.name)) addValue(e.name.text, e, undefined, exported); else addNames(e.name, exported); }
  };

  const read = (statements: readonly ts.Statement[], prefix: string) => {
    for (const s of statements) {
      const is = (name: string) => isExported(s) || (!prefix && listed.has(name));
      if (ts.isFunctionDeclaration(s)) { const name = s.name?.text ?? 'default'; add('function', prefix + name, s, is(name), s.body); }
      else if (ts.isClassDeclaration(s)) { const name = s.name?.text ?? 'default'; addClass(s, prefix + name, s, is(name)); }
      else if (ts.isInterfaceDeclaration(s)) add('interface', prefix + s.name.text, s, is(s.name.text));
      else if (ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) add('type', prefix + s.name.text, s, is(s.name.text));
      else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) addValue(prefix + d.name.text, d, d.initializer, is(d.name.text));
        else addNames(d.name, isExported(s));
      }
      else if (ts.isExportAssignment(s) && !ts.isIdentifier(s.expression)) addValue('default', s, s.expression, true);
      else if (isJs(path) && ts.isExpressionStatement(s)) {
        const out = exportOf(s);
        if (!out || ts.isIdentifier(out.value)) continue;
        if (out.name || !ts.isObjectLiteralExpression(out.value)) addValue(out.name || 'default', s, out.value, true);
        else for (const p of out.value.properties) {
          if (!p.name || ts.isComputedPropertyName(p.name) || handedOut(p)) continue;
          const name = p.name.getText(sf);
          if (ts.isMethodDeclaration(p)) add('function', name, p, true, p.body);
          else if (ts.isPropertyAssignment(p)) addValue(name, p, p.initializer, true);
        }
      }
      else if (ts.isModuleDeclaration(s)) {
        let m: ts.ModuleDeclaration = s, name = prefix + s.name.text;
        while (m.body && ts.isModuleDeclaration(m.body)) { m = m.body; name += `.${m.name.text}`; }
        if (m.body && ts.isModuleBlock(m.body)) read(m.body.statements, `${name}.`);
      }
    }
  };
  read(sf.statements, '');

  const findTests = (n: ts.Node, group: string) => {
    if (ts.isCallExpression(n)) {
      let root: ts.Node = n.expression;
      while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isTaggedTemplateExpression(root)) root = ts.isTaggedTemplateExpression(root) ? root.tag : root.expression;
      const [title] = n.arguments;
      if (ts.isIdentifier(root) && /^(test|it|describe|suite)$/.test(root.text) && title && ts.isStringLiteralLike(title) && n.arguments.slice(1).some((a) => isFunction(a)) && isRunner(root)) {
        const name = group + title.text;
        if (/^(describe|suite)$/.test(root.text)) group = `${name} > `;
        else {
          let unique = name;
          for (let i = 2; nodes.has(`${path}#${unique}`); i++) unique = `${name} (${i})`;
          add('test', unique, n, false, title);
          nodes.get(`${path}#${unique}`)!.signature = '';
          return;
        }
      }
    }
    ts.forEachChild(n, (c) => findTests(c, group));
  };
  if (/\b(test|it)\b/.test(sf.text)) findTests(sf, '');

  // A handler written in place has no name of its own, so its route is its name. Inside a function or a test it is part of that.
  for (const { call, start, name, body } of routes) {
    if (ts.findAncestor(call, (n) => ['function', 'class', 'test'].includes(nodes.get(owner.get(n) ?? '')?.kind ?? ''))) continue;
    let unique = name;
    for (let i = 2; nodes.has(`${path}#${unique}`); i++) unique = `${name} (${i})`;
    const id = `${path}#${unique}`;
    nodes.set(id, { id, file: path, kind: 'function', name: unique, line: lineOf(sf, start.getStart(sf)), endLine: lineOf(sf, call.end), signature: sf.text.slice(start.getStart(sf), body.getStart(sf)).replace(/\s+/g, ' ').trim().slice(0, 300), doc: '', exported: false });
    for (const a of call.arguments) owner.set(a, id); // not the call, which holds the ones before it in a chain
  }
  return { nodes, owner };
}
