"""Finds what Python code declares and how it connects. Reads JSON from stdin and writes JSON to stdout.

It only parses the text it is given: nothing of the repository is imported or run. Works on Python 3.9 and later.

An expression is worth a list of values, each one of these tuples:
  ('ext', origin)       from an outside package, a builtin or a literal. `origin` is how it was reached, such as `requests.Session()`
  ('?',)                nobody can tell
  ('mod', place)        a module, package or folder of the repository
  ('fn', Function)  ('cls', Class)  ('inst', Class)  ('super', Class, Class of self)
  ('call', values)      something that gives these values when called
  ('box', kind, parts)  a list (its elements), dict (keys, values) or tuple (each place)
  ('of', box, name)     a method of a box
"""
import ast
import builtins
import gc
import json
import os
import re
import sys
import threading
import traceback

EXT, UNK = ('ext', ''), ('?',)
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
STRING = r'"""(?:\\.|[^\\])*?"""|\'\'\'(?:\\.|[^\\])*?\'\'\'|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\''
COMMENT = re.compile(r'(%s)|#[^\n]*' % STRING, re.S)
VERBS = ('get', 'post', 'put', 'delete', 'patch', 'head', 'options')
CLIENT = re.compile(r'(requests|httpx)$|(requests|httpx|aiohttp|fastapi|starlette)\.(\w+\.)*(Session|session|Client|AsyncClient|ClientSession|TestClient)\(\)$|flask\.Flask\(\)\.test_client\(\)$|django\.test\..*\.client$')
BUILTINS = set(dir(builtins))
LIB = os.path.dirname(os.__file__)
# Before Python 3.10 there is no list of them, only the folders they are in.
STDLIB = set(getattr(sys, 'stdlib_module_names', ())) or {f.split('.')[0] for f in [*sys.builtin_module_names, *(f for d in (LIB, LIB + '/lib-dynload') if os.path.isdir(d) for f in os.listdir(d))]}

squash = lambda s: ' '.join(s.split())
place_of = lambda path: re.sub(r'(^|/)__init__$', '', path[:-3])
last = lambda n: n.attr if isinstance(n, ast.Attribute) else n.id if isinstance(n, ast.Name) else ''
join = lambda *parts: '/'.join(p for p in parts if p)
parent = lambda path: path.rpartition('/')[0]


def layout(code):
    """Code on one line, the same however its author broke it over lines."""
    code = COMMENT.sub(lambda c: c.group(1) or '', code)
    return squash(re.sub(r'(?<=[(\[{])[ \t]*\n\s*|,?[ \t]*\n\s*(?=[)\]}])', '', code))


def unique(values):
    return list(dict.fromkeys(values))


class Binding:
    """One way a name gets its meaning. `target` is the node it belongs to, if any. `how` says how to find its values from `node`."""
    def __init__(self, how, node, scope=None, target=None):
        self.how, self.node, self.scope, self.target, self.cache = how, node, scope, target, None


class Scope:
    def __init__(self, kind, module, up=None, cls=None, fn=None):
        self.kind, self.module, self.up, self.cls, self.fn = kind, module, up, cls, fn
        self.names, self.moved = {}, {}


class Function:
    def __init__(self, node, scope, id, cls):
        self.node, self.scope, self.id, self.cls, self.cache = node, scope, id, cls, None
        self.returns, self.yields, self.inner, self.me = [], [], None, None
        self.marks = {last(d.func if isinstance(d, ast.Call) else d) for d in node.decorator_list}
        self.property = any(m.endswith('property') or m in ('setter', 'getter', 'deleter') for m in self.marks)


class Class:
    def __init__(self, node, scope, id):
        self.node, self.scope, self.id, self.attrs, self.inner = node, scope, id, {}, None
        self.line_up = None


class Module:
    def __init__(self, path, text, broken=False):
        self.path, self.place, self.broken = path, place_of(path), broken
        self.stars, self.listed, self.scopes, self.owner = [], None, {}, {}
        self.nodes, self.imports, self.annotations = {}, [], {}
        self.lines = [l.encode('utf-8', 'replace') for l in re.split('\r\n|\r|\n', text)]
        self.tree = ast.parse(text)
        self.scope = Scope('module', self)

    def text(self, a, b):
        """The source between two (line, column) places. Columns count bytes."""
        lines = self.lines[a[0] - 1:b[0]]
        if len(lines) == 1:
            return lines[0][a[1]:b[1]].decode('utf-8', 'replace')
        return b'\n'.join([lines[0][a[1]:], *lines[1:-1], lines[-1][:b[1]]]).decode('utf-8', 'replace')

    def written(self, n):
        text = squash(self.text((n.lineno, n.col_offset), (n.end_lineno, n.end_col_offset)))
        return text if text.endswith(last(n)) else ast.unparse(n)  # before Python 3.12, places inside an f-string are wrong


modules, places, folders, others, roots = {}, {}, set(), set(), []


# --- what each file declares ---

class Binder:
    """Finds the nodes of a file and what every name in it may stand for."""

    def __init__(self, module):
        self.m = module
        self.listed(module.tree.body)
        self.body(module.tree.body, module.scope, '', module.path, 'top')

    def listed(self, body):
        for s in body:
            t = s.targets[0] if isinstance(s, ast.Assign) else s.target if isinstance(s, (ast.AugAssign, ast.AnnAssign)) else None
            if isinstance(t, ast.Name) and t.id == '__all__':
                v = s.value
                plain = isinstance(v, (ast.List, ast.Tuple)) and all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in v.elts)
                if not plain or (isinstance(s, ast.AugAssign) and self.m.listed is None):
                    self.m.listed = None
                    return
                self.m.listed = (self.m.listed or []) + [e.value for e in v.elts]

    def public(self, name):
        return name in self.m.listed if self.m.listed is not None else not name.startswith('_')

    def add(self, kind, name, node, exported):
        id = '%s#%s' % (self.m.path, name)
        self.m.owner[node] = id
        start = min([node.lineno, *(d.lineno for d in getattr(node, 'decorator_list', []))])
        signature = ''
        if hasattr(node, 'body') and hasattr(node, 'decorator_list'):
            first = node.body[0]
            to = min([(first.lineno, first.col_offset), *((d.lineno, d.col_offset - 1) for d in getattr(first, 'decorator_list', []))])
            signature = re.sub(r'\s*:\s*\\?$', '', layout(self.m.text((node.lineno, node.col_offset), to)))
        elif kind != 'test':
            signature = layout(self.m.text((node.lineno, node.col_offset), (node.end_lineno, node.end_col_offset)))
        signature = signature[:300]
        before = self.m.nodes.get(id)
        if before:  # an overload, a setter, or another branch of an `if`
            before['exported'] = before['exported'] or exported
            if before['kind'] == kind != 'constant':
                before['endLine'] = max(before['endLine'], node.end_lineno)
                if kind == 'function' and any(last(d) == 'overload' for d in getattr(node, 'decorator_list', [])):
                    before['signature'] += '\n' + signature
            return id
        doc = squash(ast.get_docstring(node) or '')[:300] if hasattr(node, 'decorator_list') else ''
        self.m.nodes[id] = {'id': id, 'file': self.m.path, 'kind': kind, 'name': name, 'line': start, 'endLine': node.end_lineno, 'signature': signature, 'doc': doc, 'exported': exported}
        return id

    def bind(self, name, binding, scope, always=False):
        """A name keeps every meaning it is given, but a definition or import that always runs replaces an earlier one."""
        scope = scope.moved.get(name, scope)
        if always:
            scope.names[name] = [b for b in scope.names.get(name, []) if b.how == 'value']
        binding.scope = binding.scope or scope
        scope.names.setdefault(name, []).append(binding)

    def body(self, body, scope, prefix, owner, level):
        """`level` is `top` or `branch` (in an `if`) where all names become nodes, `loop` where only functions and classes do, and empty inside functions."""
        for s in body:
            self.statement(s, scope, prefix, owner, level)

    def statement(self, s, scope, prefix, owner, level):
        if isinstance(s, FUNCTIONS):
            id = self.add('function', prefix + s.name, s, self.public(prefix.split('.')[0] or s.name) and (not prefix or not s.name.startswith('_') or s.name.endswith('__'))) if level else owner
            fn = Function(s, scope, id, scope.cls if scope.kind == 'class' else None)
            self.bind(s.name, Binding('is', [('fn', fn)], None, id), scope, level == 'top')
            for n in [*s.decorator_list, *getattr(s, 'type_params', [])]:
                self.expression(n, scope, id)
            inner = self.parameters(s, scope, fn, id)
            if s.returns:
                self.expression(s.returns, scope, id)
            for name in getattr(s, 'type_params', []):
                self.bind(name.name, Binding('is', [UNK]), inner)
            self.body(s.body, inner, '', id, '')
        elif isinstance(s, ast.ClassDef):
            id = self.add('class', prefix + s.name, s, self.public(prefix.split('.')[0] or s.name)) if level else owner
            cls = Class(s, scope, id)
            self.bind(s.name, Binding('is', [('cls', cls)], None, id), scope, level == 'top')
            for n in [*s.decorator_list, *s.bases, *s.keywords]:
                self.expression(n, scope, id)
            cls.inner = self.m.scopes[s] = Scope('class', self.m, scope, cls)
            for name in getattr(s, 'type_params', []):
                self.bind(name.name, Binding('is', [UNK]), cls.inner)
            self.body(s.body, cls.inner, prefix + s.name + '.', id, level and 'loop')
        elif isinstance(s, (ast.Import, ast.ImportFrom)):
            self.imported(s, scope, level)
        elif isinstance(s, ast.Assign):
            targets = [e for t in s.targets for e in (t.elts if isinstance(t, ast.Tuple) else [t])]
            self.constants(s, targets, s.value, scope, level)
            self.expression(s.value, scope, owner)
            for t in s.targets:
                self.target(t, Binding('value', s.value, scope), scope, owner)
        elif isinstance(s, ast.AnnAssign):
            self.constants(s, [s.target], s.value, scope, level)
            self.expression(s.annotation, scope, owner)
            if s.value:
                self.expression(s.value, scope, owner)
            alias = last(s.annotation) == 'TypeAlias'
            self.target(s.target, Binding('value' if alias else 'type', s.value if alias else s.annotation, scope), scope, owner)
        elif type(s).__name__ == 'TypeAlias':
            id = self.add('type', prefix + s.name.id, s, self.public(s.name.id)) if level in ('top', 'branch') else owner
            self.bind(s.name.id, Binding('value', s.value, scope, id), scope)
        elif isinstance(s, (ast.Global, ast.Nonlocal)):
            for name in s.names:
                to = self.m.scope
                if isinstance(s, ast.Nonlocal):
                    to = scope.up
                    while to.up and (to.kind == 'class' or name not in to.names):
                        to = to.up
                scope.moved[name] = to
        elif isinstance(s, (ast.If, ast.Try, ast.With)) or type(s).__name__ == 'TryStar':
            main = isinstance(s, ast.If) and isinstance(s.test, ast.Compare) and last(s.test.left) == '__name__'
            self.parts(s, scope, prefix, owner, level and 'loop' if main or level == 'loop' else level and 'branch')
        else:
            self.parts(s, scope, prefix, owner, level and 'loop')

    def constants(self, s, targets, value, scope, level):
        if level not in ('top', 'branch'):
            return
        for t in targets:
            if not isinstance(t, ast.Name):
                continue
            called = last(value.func) if isinstance(value, ast.Call) else ''
            if isinstance(value, ast.Lambda):
                self.add('function', t.id, s, self.public(t.id))
            elif not t.id.startswith('_') or (self.m.listed and t.id in self.m.listed):
                self.add('type' if called == 'NewType' or (isinstance(s, ast.AnnAssign) and last(s.annotation) == 'TypeAlias') else 'constant', t.id, s, self.public(t.id))

    def parts(self, n, scope, prefix, owner, level):
        """The parts of a compound statement, a handler, a `match` case or a pattern."""
        if isinstance(n, (ast.For, ast.AsyncFor)):
            self.target(n.target, Binding('each', n.iter, scope), scope, owner)
        elif isinstance(n, ast.withitem) and n.optional_vars:
            self.target(n.optional_vars, Binding('with', n.context_expr, scope), scope, owner)
        elif isinstance(n, ast.ExceptHandler) and n.name:
            self.bind(n.name, Binding('caught', n.type, scope) if n.type else Binding('is', [EXT]), scope)
        elif type(n).__name__ in ('MatchAs', 'MatchStar', 'MatchMapping'):
            name = getattr(n, 'name', None) or getattr(n, 'rest', None)
            if name:
                self.bind(name, Binding('is', [UNK]), scope)
        elif isinstance(n, ast.Return) and n.value and scope.fn:
            scope.fn.returns.append((n.value, scope))
        for c in ast.iter_child_nodes(n):
            if isinstance(c, ast.stmt):
                self.statement(c, scope, prefix, owner, level)
            elif isinstance(c, ast.expr):
                self.expression(c, scope, owner)
            elif isinstance(c, ast.AST):
                self.parts(c, scope, prefix, owner, level)

    def parameters(self, n, scope, fn, owner):
        inner = self.m.scopes[n] = Scope('function', self.m, scope, scope.cls, fn or scope.fn)
        a = n.args
        for d in [*a.defaults, *(d for d in a.kw_defaults if d)]:
            self.expression(d, scope, owner)
        plain = [*a.posonlyargs, *a.args]
        given = dict(zip([p.arg for p in plain[len(plain) - len(a.defaults):]], a.defaults))
        given.update((p.arg, d) for p, d in zip(a.kwonlyargs, a.kw_defaults) if d)
        for p in [*plain, *a.kwonlyargs]:
            if p.annotation:
                self.expression(p.annotation, scope, owner)
                b = Binding('type', p.annotation, scope)
            else:
                b = Binding('default', given.get(p.arg), scope)
            inner.names[p.arg] = [b]
        for p, kind in ((a.vararg, 'list'), (a.kwarg, 'dict')):
            if p:
                if p.annotation:
                    self.expression(p.annotation, scope, owner)
                inner.names[p.arg] = [Binding(kind, p.annotation, scope)]
        if fn:
            fn.inner = inner
            if fn.cls and plain and 'staticmethod' not in fn.marks:
                fn.me = plain[0].arg
                kind = 'cls' if 'classmethod' in fn.marks or fn.node.name in ('__new__', '__init_subclass__', '__class_getitem__') else 'inst'
                inner.names[fn.me] = [Binding('is', [(kind, fn.cls)], scope)]
        return inner

    def expression(self, n, scope, owner):
        """Finds the names an expression binds: in lambdas, comprehensions and `:=`."""
        if isinstance(n, ast.Lambda):
            inner = self.parameters(n, scope, None, owner)
            self.expression(n.body, inner, owner)
            return
        if isinstance(n, COMPREHENSIONS):
            inner = self.m.scopes[n] = Scope('comprehension', self.m, scope, scope.cls, scope.fn)
            for i, g in enumerate(n.generators):
                around = inner if i else scope
                self.expression(g.iter, around, owner)
                self.target(g.target, Binding('each', g.iter, around), inner, owner)
                for c in g.ifs:
                    self.expression(c, inner, owner)
            for e in ([n.key, n.value] if isinstance(n, ast.DictComp) else [n.elt]):
                self.expression(e, inner, owner)
            return
        if isinstance(n, ast.NamedExpr):
            to = scope
            while to.kind == 'comprehension':
                to = to.up
            self.bind(n.target.id, Binding('value', n.value, scope), to)
        elif isinstance(n, (ast.Yield, ast.YieldFrom)) and scope.fn:
            scope.fn.yields.append((n, scope))
        for c in ast.iter_child_nodes(n):
            if not isinstance(c, (ast.expr_context, ast.operator, ast.cmpop, ast.boolop, ast.unaryop)):
                self.expression(c, scope, owner)

    def target(self, t, binding, scope, owner):
        if isinstance(t, ast.Name):
            to = scope.moved.get(t.id, scope)
            if to.kind == 'class':
                binding.target = to.cls.id
            elif to.kind == 'module':
                id = '%s#%s' % (self.m.path, t.id)
                binding.target = id if id in self.m.nodes else None
            self.bind(t.id, binding, scope)
        elif isinstance(t, (ast.Tuple, ast.List)):
            stars = [i for i, e in enumerate(t.elts) if isinstance(e, ast.Starred)]
            for i, e in enumerate(t.elts):
                self.target(e.value if isinstance(e, ast.Starred) else e, Binding('part', (binding, None if stars else i, len(t.elts), i in stars), scope), scope, owner)
        elif isinstance(t, ast.Attribute):
            self.expression(t.value, scope, owner)
            at = scope
            while isinstance(t.value, ast.Name) and at and t.value.id not in at.names:
                at = at.up
            if isinstance(t.value, ast.Name) and at and at.kind == 'function' and at.fn and at.fn.me == t.value.id and at is at.fn.inner:
                binding.target = at.fn.cls.id
                at.fn.cls.attrs.setdefault(t.attr, []).append(binding)
        else:
            self.expression(t, scope, owner)

    def imported(self, s, scope, level):
        if isinstance(s, ast.Import):
            for a in s.names:
                self.m.imports.append((s, a.name, 0, None))
                if a.asname:
                    self.bind(a.asname, Binding('module', a.name), scope, level == 'top')
                else:
                    self.bind(a.name.split('.')[0], Binding('module', a.name.split('.')[0]), scope, level == 'top')
            return
        self.m.imports.append((s, s.module or '', s.level, [a.name for a in s.names]))
        for a in s.names:
            if a.name == '*':
                self.m.stars.append((s.module or '', s.level))
            else:
                self.bind(a.asname or a.name, Binding('from', (s.module or '', s.level, a.name)), scope, level == 'top')


# --- which module a name leads to ---

def exists(place):
    return place in places or place in folders


def find(name, level, path):
    """(where a module is, or None; whether it should have been here). A place is a path without `.py` or `/__init__.py`."""
    here = parent(path)
    if level:
        for _ in range(level - 1):
            here = parent(here)
        place = join(here, name.replace('.', '/'))
        return (place, True) if exists(place) else (None, place not in others)
    rest = name.replace('.', '/')
    top = name.split('.')[0]
    up, above = here, []
    while up:
        up = parent(up)
        above.append(up)
    near = [r for r in ([here] if here not in packages else []) + above if r in roots or r == here]
    far = [] if top in STDLIB else [r for r in roots if r not in near]
    strong = [r for r in near + far if join(r, top) in places]
    weak = [] if top in STDLIB else [r for r in near + far if join(r, top) in folders and r not in strong]
    ours = False
    for group in (strong, weak):
        full = [r for r in group if exists(join(r, rest))]
        # Two unrelated folders that both have it: nobody can tell which one is meant.
        if full and (full[0] in near or full[0] in ('', 'src') or len(full) == 1):
            return join(full[0], rest), True
        ours = ours or bool(full) or (bool(group) and not any(join(r, rest) in others for r in group))
    return None, ours


def outside(name, ours):
    return [UNK] if ours else [('ext', name)]


def member(place, name, seen=()):
    """What a module gives for a name: bindings, `None` if it has nothing like it."""
    m = places.get(place)
    # `from . import x` in a package's own __init__ means the file x.
    if m and name in m.scope.names and (place, name) not in seen:
        return expand(m.scope.names[name], (*seen, (place, name)))
    if exists(join(place, name)):
        return [Binding('is', [('mod', join(place, name))])]
    if (place, name) in seen:
        return None
    seen = (*seen, (place, name))
    found, loose = None, []
    for star, level in m.stars if m else ():
        to, ours = find(star, level, m.path)
        if to is None:
            loose += outside('%s.%s' % (star, name), ours)
            continue
        source = places.get(to)
        if source and not (name in source.listed if source.listed is not None else not name.startswith('_')):
            continue
        found = member(to, name, seen) or found
    if found or loose:
        return found or [Binding('is', unique(loose))]
    if m and (m.broken or '__getattr__' in m.scope.names):
        return [Binding('is', [UNK])]
    return [Binding('is', [EXT])] if name.startswith('__') and name.endswith('__') else None


def expand(bindings, seen=()):
    """Follows imports to what they bring in."""
    found = []
    for b in bindings:
        if b.how in ('module', 'from') and b.cache is not None:
            found += b.cache
            continue
        before = len(found)
        if b.how == 'module':
            to, ours = find(b.node, 0, b.scope.module.path)
            found.append(Binding('is', [('mod', to)] if to is not None else outside(b.node, ours)))
        elif b.how == 'from':
            name, level, what = b.node
            to, ours = find(name, level, b.scope.module.path)
            if to is None:
                found.append(Binding('is', outside('%s.%s' % (name, what), ours)))
            else:
                found += member(to, what, seen) or [Binding('is', [EXT if join(to, what) in others or (not level and to not in places) else UNK])]
        else:
            found.append(b)
        if b.how in ('module', 'from') and not seen:
            b.cache = found[before:]
    return found


def lookup(name, scope):
    first = True
    while scope:
        if name in scope.moved:
            scope, first = scope.moved[name], True
        if scope.kind == 'module':
            break
        if name in scope.names and (first or scope.kind != 'class'):
            return expand(scope.names[name])
        scope, first = scope.up, False
    m = scope.module
    if name in m.scope.names:
        return expand(m.scope.names[name])
    if name in BUILTINS:
        return [Binding('is', [('ext', 'builtins.' + name)])]
    return (m.stars and member(m.place, name)) or [Binding('is', [EXT])]


# --- what an expression is worth ---

busy = set()


def once(key, find):
    """No value while it is still being worked out, as in `x = x.next`."""
    if key in busy:
        return []
    busy.add(key)
    try:
        return unique(find())
    finally:
        busy.discard(key)


def depth(values):
    return max([1 + max([depth(p) for p in v[2]] or [0]) for v in values if v[0] == 'box'] or [0])


def box(kind, parts):
    parts = tuple(tuple(unique(p)) for p in parts)
    if parts and all(p and all(v[0] == 'ext' for v in p) for p in parts):
        return ('ext', '')
    return ('box', kind, tuple((UNK,) if depth(p) > 3 else p for p in parts))


def values(bindings):
    typed = [b for b in bindings if b.how == 'type']
    return unique(v for b in typed or bindings for v in value(b))


def value(b):
    if b.how == 'is':
        return b.node
    if b.cache is None:
        b.cache = once(b, lambda: worth(b))
    return b.cache


def worth(b):
    n, scope = b.node, b.scope
    if b.how == 'value':
        return ev(n, scope)
    if b.how == 'type':
        return typed(n, scope)
    if b.how == 'default':
        return (n and ev(n, scope)) or [UNK]
    if b.how in ('list', 'dict'):
        inside = typed(n, scope) if n else [UNK]
        return [box('list', [inside]) if b.how == 'list' else box('dict', [[EXT], inside])]
    if b.how == 'each':
        return each(ev(n, scope))
    if b.how == 'with':
        found = []
        for v in ev(n, scope):
            if v[0] == 'inst':
                got = attribute(v, '__aenter__' if has(v, '__aenter__') else '__enter__')
                found += [r for g in values(got) for r in called(g)] or [UNK]
            else:
                found += each([v]) if v[0] == 'box' else [v]
        return found
    if b.how == 'caught':
        return [i for e in (n.elts if isinstance(n, ast.Tuple) else [n]) for v in ev(e, scope) for i in (called(v) if v[0] in ('cls', 'ext') else [UNK])]
    source, i, size, star = n
    found = []
    for v in value(source):
        if v[0] == 'box' and v[1] == 'tuple' and i is not None and len(v[2]) == size:
            found += v[2][i]
        else:
            found += [box('list', [each([v])])] if star else each([v])
    return found


def each(vs):
    """What a loop over them gives."""
    found = []
    for v in vs:
        if v[0] == 'box':
            found += [e for p in (v[2][:1] if v[1] == 'dict' else v[2]) for e in p] or [UNK]
        elif v[0] == 'cls':
            found.append(('inst', v[1]))
        elif v[0] == 'inst':
            found += (has(v, '__iter__') and once(('each', v[1]), lambda: [e for r in values(attribute(v, '__iter__')) for e in each(called(r))])) or [UNK]
        else:
            found.append(EXT if v[0] == 'ext' else UNK)
    return found


# Bases that bring no methods of their own.
PLAIN = [('builtins.object',), ('abc.ABC',), ('typing.Generic',), ('typing.Protocol',), ('typing_extensions.Protocol',)]


def order(cls):
    """The classes a method is looked for in, in Python's own order, and what is known about bases that are not in the repository."""
    if cls.line_up is None:
        cls.line_up = ([cls], [])
        lines, loose = [], []
        for e in cls.node.bases:
            for v in ev(e.value if isinstance(e, ast.Subscript) else e, cls.scope):
                if v[0] == 'cls' and v[1] is not cls:
                    line, more = order(v[1])
                    lines.append(list(line))
                    loose += more
                elif v[0] != 'cls':
                    loose.append(v if v[0] == 'ext' else UNK)
        direct = [l[0] for l in lines]
        lines.append(direct)
        line = [cls]
        while any(lines):
            lines = [l for l in lines if l]
            # A class comes after everything that derives from it.
            head = next((l[0] for l in lines if not any(l[0] in o[1:] for o in lines)), lines[0][0])
            line.append(head)
            lines = [[c for c in l if c is not head] for l in lines]
        cls.line_up = (line, unique(v for v in loose if v[1:] not in PLAIN))
    return cls.line_up


def has(v, name):
    return any(name in c.inner.names for c in order(v[1])[0])


def attribute(v, name):
    """The bindings behind `v.name`."""
    kind = v[0]
    if kind == 'ext':
        origin = v[1] and '%s.%s' % (v[1], name)
        return [Binding('is', [('ext', origin if origin.count('.') < 6 else '')])]
    if kind == 'mod':
        return member(v[1], name) or [Binding('is', [EXT if join(v[1], name) in others or v[1] not in places else UNK])]
    if kind in ('cls', 'inst', 'super'):
        if name == '__class__' and kind == 'inst':
            return [Binding('is', [('cls', v[1])])]
        line, loose = order(v[2] if kind == 'super' else v[1])
        if kind == 'super':
            line = line[line.index(v[1]) + 1:] if v[1] in line else []
        for c in line:
            found = expand(c.inner.names.get(name, [])) + c.attrs.get(name, [])
            if found:
                return found
        away = [e for e in loose if e[0] == 'ext']
        if any('__getattr__' in c.inner.names for c in line):
            return [Binding('is', [UNK])]
        if away:
            return [Binding('is', [('ext', '%s.%s' % (away[0][1], name) if away[0][1] else '')])]
        return [Binding('is', [EXT if name.startswith('__') and name.endswith('__') and not loose else UNK])]
    if kind == 'box':
        return [Binding('is', [('of', v, name)])]
    return [Binding('is', [EXT if kind in ('fn', 'call', 'of') else UNK])]


def result(fn):
    """What a function returns, by its annotation or else its `return` statements."""
    if fn.cache is None:
        fn.cache = once(fn, lambda: returned(fn))
    return fn.cache


def returned(fn):
    if fn.node.returns:
        return typed(fn.node.returns, fn.inner if getattr(fn.node, 'type_params', None) else fn.scope)
    if fn.yields:
        given = [v for y, s in fn.yields for v in ((each(ev(y.value, s)) if isinstance(y, ast.YieldFrom) else ev(y.value, s)) if y.value else [EXT])]
        return [box('list', [given or [UNK]])]
    if fn.returns:
        return [v for e, s in fn.returns for v in ev(e, s)]
    stub = all(isinstance(s, (ast.Raise, ast.Pass)) or (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant)) for s in fn.node.body)
    return [UNK if stub else EXT]


def called(v, n=None, scope=None):
    """What calling a value gives. `n` is the call, if there is one."""
    kind = v[0]
    if kind == 'cls':
        return [('inst', v[1])]
    if kind == 'fn':
        return result(v[1]) or [UNK]
    if kind == 'call':
        return list(v[1])
    if kind == 'inst':
        return [r for f in values(attribute(v, '__call__')) if f[0] != 'inst' for r in called(f)] or [UNK]
    if kind == 'of':
        _, (_, shape, parts), name = v
        if name in ('copy', 'union', 'difference', 'intersection'):
            return [v[1]]
        if shape == 'dict' and name in ('keys', 'values', 'items', 'popitem'):
            pair = box('tuple', parts)
            return [pair if name == 'popitem' else box('list', [parts[0] if name == 'keys' else parts[1] if name == 'values' else [pair]])]
        if name in ('get', 'pop', 'popleft', 'setdefault', '__getitem__'):
            return list(parts[1] if shape == 'dict' else each([v[1]])) or [UNK]
        return [EXT]
    if kind == 'ext':
        known = n and builtin(v[1], n, scope)
        return known if known else [('ext', v[1] and v[1] + '()')]
    return [UNK]


def builtin(name, n, scope):
    """Outside functions that hand on what they are given. None for all others."""
    name = re.sub(r'^(builtins|collections|copy|typing|functools|dataclasses|itertools)\.', '', name)
    arg = lambda i: ev(n.args[i], scope) or [UNK]
    count = len(n.args)
    if name == 'super':
        fn = scope.fn
        while fn and not fn.cls:
            fn = fn.scope.fn
        cls = next((v[1] for v in arg(0) if v[0] == 'cls'), None) if count else fn and fn.cls
        return [('super', cls, fn.cls if fn and fn.cls else cls)] if cls else [UNK]
    if name in ('list', 'set', 'tuple', 'sorted', 'reversed', 'frozenset', 'iter', 'deque', 'chain'):
        return [box('list', [[e for i in range(count) for e in each(arg(i))]])]
    if name in ('dict', 'OrderedDict', 'defaultdict'):
        inside = [v for r in arg(0) for v in called(r)] if name == 'defaultdict' and count else [UNK]
        copied = [v for v in arg(0) if v[0] == 'box' and v[1] == 'dict'] if name != 'defaultdict' and count else []
        return copied or [box('dict', [[UNK], inside])]
    if name in ('getattr', 'vars', 'globals', 'locals', '__import__', 'eval'):
        return [UNK]
    if not count:
        return None
    if name in ('next', 'max', 'min'):
        return each(arg(0)) if count == 1 or name == 'next' else [v for i in range(count) for v in arg(i)]
    if name == 'enumerate':
        return [box('list', [[box('tuple', [[EXT], each(arg(0))])]])]
    if name == 'zip':
        return [box('list', [[box('tuple', [each(arg(i)) for i in range(count)])]])]
    if name == 'map':
        return [box('list', [[r for f in arg(0) for r in called(f)]])]
    if name == 'filter' and count > 1:
        return [box('list', [each(arg(1))])]
    if name == 'type' and count == 1:
        return [('cls', v[1]) if v[0] == 'inst' else EXT if v[0] == 'ext' else UNK for v in arg(0)]
    if name in ('copy', 'deepcopy', 'replace'):
        return arg(0)
    if name == 'cast' and count > 1:
        return typed(n.args[0], scope)
    if name == 'partial':
        return [('call', tuple(r for f in arg(0) for r in called(f)))]
    return None


memo = {}


def ev(n, scope):
    if n not in memo:
        found = evaluate(n, scope)
        if busy:
            return found
        memo[n] = found
    return memo[n]


def evaluate(n, scope):
    if isinstance(n, ast.Name):
        return values(lookup(n.id, scope))
    if isinstance(n, ast.Attribute):
        found = []
        for v in ev(n.value, scope) or [UNK]:
            bindings = attribute(v, n.attr)
            got = values(bindings) or [UNK]
            if v[0] == 'inst':
                got = [r for g in got for r in (result(g[1]) or [UNK] if g[0] == 'fn' and g[1].property else [g])]
            found += got
        return unique(found)
    if isinstance(n, ast.Call):
        loaded = loads(n)
        if loaded is not None:
            to, ours = find(loaded, 0, scope.module.path) if loaded else (None, True)
            return [('mod', to)] if to is not None else outside(loaded, ours)
        return unique(r for v in ev(n.func, scope) or [UNK] for r in called(v, n, scope))
    if isinstance(n, ast.Constant):
        return [] if n.value is None else [EXT]
    if isinstance(n, (ast.Await, ast.NamedExpr)):
        return ev(n.value, scope)
    if isinstance(n, ast.Starred):
        return each(ev(n.value, scope))
    if isinstance(n, ast.IfExp):
        return unique(ev(n.body, scope) + ev(n.orelse, scope))
    if isinstance(n, ast.BoolOp):
        return unique(v for e in n.values for v in ev(e, scope))
    if isinstance(n, ast.Tuple):
        if any(isinstance(e, ast.Starred) for e in n.elts):
            return [box('list', [[v for e in n.elts for v in ev(e, scope) or [UNK]]])]
        return [box('tuple', [ev(e, scope) or [UNK] for e in n.elts])]
    if isinstance(n, (ast.List, ast.Set)):
        return [box('list', [[v for e in n.elts for v in ev(e, scope) or [UNK]]])]
    if isinstance(n, ast.Dict):
        return [box('dict', [[v for k in n.keys for v in (ev(k, scope) if k else [UNK])], [v for k, e in zip(n.keys, n.values) for v in (ev(e, scope) if k else [UNK]) or [UNK]]])]
    if isinstance(n, COMPREHENSIONS):
        inner = scope.module.scopes[n]
        if isinstance(n, ast.DictComp):
            return [box('dict', [ev(n.key, inner) or [UNK], ev(n.value, inner) or [UNK]])]
        return [box('list', [ev(n.elt, inner) or [UNK]])]
    if isinstance(n, ast.Lambda):
        return [('call', tuple(ev(n.body, scope.module.scopes[n]) or [UNK]))]
    if isinstance(n, ast.Subscript):
        return unique(e for v in ev(n.value, scope) or [UNK] for e in item(v, n.slice))
    if isinstance(n, ast.BinOp):
        sides = ev(n.left, scope) + ev(n.right, scope)
        return unique(EXT if v[0] == 'ext' else v if v[0] == 'box' else UNK for v in sides)
    if isinstance(n, ast.UnaryOp):
        return [EXT] if isinstance(n.op, ast.Not) else [EXT if v[0] == 'ext' else UNK for v in ev(n.operand, scope)]
    return [EXT] if isinstance(n, (ast.JoinedStr, ast.Compare)) else [UNK]


def item(v, at):
    if v[0] == 'box':
        if isinstance(at, ast.Slice):
            return [box('list', [each([v])])]
        i = at.value if isinstance(at, ast.Constant) else -at.operand.value if isinstance(at, ast.UnaryOp) and isinstance(at.op, ast.USub) and isinstance(at.operand, ast.Constant) else None
        if v[1] == 'tuple' and isinstance(i, int) and -len(v[2]) <= i < len(v[2]):
            return list(v[2][i])
        return list(v[2][1]) or [UNK] if v[1] == 'dict' else each([v])
    if v[0] == 'inst':
        return [r for f in values(attribute(v, '__getitem__')) for r in called(f)] or [UNK]
    return [v if v[0] == 'cls' else EXT if v[0] == 'ext' else UNK]


def annotation(n, scope):
    """An annotation in quotes, read as code. None if it is not code."""
    cache = scope.module.annotations
    if n not in cache:
        try:
            cache[n] = ast.parse(n.value.strip(), mode='eval').body
        except (SyntaxError, ValueError):
            cache[n] = None
        for c in ast.walk(cache[n]) if cache[n] else ():
            if hasattr(c, 'lineno'):
                c.lineno = c.end_lineno = n.lineno
    return cache[n]


def typed(n, scope):
    """The values something with this annotation may have."""
    if isinstance(n, ast.Constant):
        if not isinstance(n.value, str):
            return []
        n = annotation(n, scope)
        return typed(n, scope) if n else [UNK]
    if isinstance(n, ast.BinOp):
        return unique(typed(n.left, scope) + typed(n.right, scope))
    if isinstance(n, ast.Subscript):
        return generic(n, scope)
    if not isinstance(n, (ast.Name, ast.Attribute)):
        return [UNK]
    bindings = targets(n, scope)
    found = []
    for b in bindings:
        if b.how == 'value':  # another name for a type
            found += once((b, 'type'), lambda: variable(b.node, b.scope) if isinstance(b.node, ast.Call) else typed(b.node, b.scope))
            continue
        for v in value(b):
            if v[0] == 'cls':
                found.append(('inst', v[1]))
            elif v[0] != 'ext' or last(n) in ('Any', 'object'):
                found.append(UNK)
            elif last(n) == 'Self' and scope.cls:
                found.append(('inst', scope.cls))
            elif last(n) == 'Callable':
                found.append(('call', (UNK,)))
            elif last(n) in GENERIC:
                found.append(('box', 'dict', ((UNK,), (UNK,))) if last(n) in MAPS else ('box', 'list', ((UNK,),)))
            else:
                found.append(('ext', v[1] and v[1] + '()'))
    return found


MAPS = ('dict', 'Dict', 'Mapping', 'MutableMapping', 'DefaultDict', 'defaultdict', 'OrderedDict')
GENERIC = (*MAPS, 'list', 'List', 'set', 'Set', 'tuple', 'Tuple', 'frozenset', 'FrozenSet', 'Sequence', 'MutableSequence', 'Iterable', 'Iterator', 'Collection', 'Generator', 'AsyncIterator', 'AsyncIterable', 'AsyncGenerator', 'Deque', 'deque')


def variable(n, scope):
    """A type variable or a new type stands for its bound."""
    name = last(n.func)
    if name == 'NewType' and len(n.args) > 1:
        return typed(n.args[1], scope)
    bound = next((k.value for k in n.keywords if k.arg == 'bound'), None)
    return typed(bound, scope) if name == 'TypeVar' and bound else [UNK]


def generic(n, scope):
    name = last(n.value)
    args = n.slice.elts if isinstance(n.slice, ast.Tuple) else [n.slice]
    if any(b.how == 'value' for b in targets(n.value, scope)):  # another name for a type, with arguments
        return typed(n.value, scope)
    heads = ev(n.value, scope)
    if any(v[0] != 'ext' for v in heads):
        return [('inst', v[1]) if v[0] == 'cls' else UNK for v in heads]
    if name in ('Literal', 'LiteralString') or not args:
        return [EXT]
    if name == 'Callable':
        return [('call', tuple(typed(args[-1], scope) or [EXT]))]
    if name in ('Type', 'type'):
        return [('cls', v[1]) if v[0] == 'inst' else v if v[0] == 'ext' else UNK for v in typed(args[0], scope)]
    if name in ('Optional', 'Union'):
        return unique(v for a in args for v in typed(a, scope))
    if name in ('Annotated', 'Final', 'ClassVar', 'Required', 'NotRequired', 'ReadOnly', 'InitVar', 'Awaitable', 'Coroutine'):
        return typed(args[-1 if name == 'Coroutine' else 0], scope)
    if name in ('Tuple', 'tuple') and not isinstance(getattr(args[-1], 'value', None), type(...)):
        return [box('tuple', [typed(a, scope) or [UNK] for a in args])]
    if name in MAPS and len(args) == 2:
        return [box('dict', [typed(a, scope) or [UNK] for a in args])]
    return [box('list', [[v for a in (args[:1] if name in GENERIC else args) for v in typed(a, scope) or [UNK]]])]


def loads(n):
    """The module a call imports by name, '' if the name is not written out. None for any other call."""
    if isinstance(n.func, ast.Attribute) and not (n.func.attr == 'import_module' and last(n.func.value) == 'importlib'):
        return None
    if last(n.func) not in ('import_module', '__import__') or not n.args:
        return None
    text = n.args[0].value if isinstance(n.args[0], ast.Constant) else None
    return text if isinstance(text, str) and not text.startswith('.') else ''


# --- how it connects ---

def targets(n, scope):
    """The bindings behind a name or an attribute."""
    if isinstance(n, ast.Name):
        return lookup(n.id, scope)
    return [b for v in ev(n.value, scope) for b in attribute(v, n.attr)] if isinstance(n, ast.Attribute) else []


class Linker:
    def __init__(self, m):
        self.m, self.edges, self.wires = m, {}, []
        self.imports()
        for s in m.tree.body:
            self.visit(s, m.path, m.scope, False)
        for key, e in list(self.edges.items()):
            if e['kind'] == 'uses' and (e['from'], e['to'], 'calls', '') in self.edges:
                del self.edges[key]

    def add(self, start, to, kind, n, text=''):
        key = (start, to, kind, text)
        if start != to and key not in self.edges:
            line = n.end_lineno if isinstance(n, ast.Attribute) and to else n.lineno
            self.edges[key] = {'from': start, 'to': to, 'toFile': to and re.sub(r'(?<=\.py)#.*', '', to), 'kind': kind, 'text': text, 'file': self.m.path, 'line': line}

    def link(self, start, to, kind, n):
        if to is None:
            return
        if kinds[to] == 'type' and kind != 'extends':
            kind = 'uses-type'
        elif kind in ('calls', 'uses') and kinds.get(start) == 'test':
            kind = 'tests'
        self.add(start, to, kind, n)

    def imports(self):
        for s, name, level, names in self.m.imports:
            to, ours = find(name, level, self.m.path)
            text = '.' * level + name
            if to is None:
                if ours:
                    self.add(self.m.path, None, 'imports', s, text)
                continue
            used = names is None
            for what in names or ():
                m = places.get(to)
                if what == '*' or (m and what in m.scope.names):
                    used = True
                elif join(to, what) in places:
                    self.add(self.m.path, places[join(to, what)].path, 'imports', s)
                elif member(to, what):
                    used = True
                elif join(to, what) not in others:
                    used = used or bool(m)
                    if to in packages or (level and not m):
                        self.add(self.m.path, None, 'imports', s, text + ('' if text.endswith('.') else '.') + what)
            if used and to in places:
                self.add(self.m.path, places[to].path, 'imports', s)

    def gap(self, n, scope):
        """`a().b()` with an unknown `a` is one gap, not two."""
        if isinstance(n, ast.Call):
            return UNK in (ev(n.func, scope) or [UNK])
        return isinstance(n, (ast.Attribute, ast.Subscript, ast.Await)) and self.gap(n.value, scope)

    def visit(self, n, start, scope, in_type):
        start = self.m.owner.get(n, start)
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            return
        if isinstance(n, FUNCTIONS):
            self.routes(n, start, scope)
            for d in n.decorator_list:
                self.visit(d, start, scope, False)
            self.arguments(n.args, start, scope)
            if n.returns:
                self.visit(n.returns, start, scope, True)
            for s in n.body:
                self.visit(s, start, self.m.scopes[n], False)
            return
        if isinstance(n, ast.Lambda):
            self.arguments(n.args, start, scope)
            return self.visit(n.body, start, self.m.scopes[n], False)
        if isinstance(n, ast.ClassDef):
            for d in [*n.decorator_list, *n.keywords]:
                self.visit(d, start, scope, False)
            for b in n.bases:
                self.base(b, start, scope)
            for s in n.body:
                self.visit(s, start, self.m.scopes[n], False)
            return
        if isinstance(n, COMPREHENSIONS):
            inner = self.m.scopes[n]
            for i, g in enumerate(n.generators):
                self.visit(g.iter, start, inner if i else scope, False)
                for e in [g.target, *g.ifs]:
                    self.visit(e, start, inner, False)
            for e in ([n.key, n.value] if isinstance(n, ast.DictComp) else [n.elt]):
                self.visit(e, start, inner, False)
            return
        if isinstance(n, ast.AnnAssign):
            self.visit(n.target, start, scope, False)
            self.visit(n.annotation, start, scope, True)
            if n.value:
                self.visit(n.value, start, scope, last(n.annotation) == 'TypeAlias')
            return
        if type(n).__name__ == 'TypeAlias':
            return self.visit(n.value, start, scope, True)
        if in_type and isinstance(n, ast.Subscript) and last(n.value) in ('Literal', 'LiteralString'):
            return
        if in_type and isinstance(n, ast.Subscript) and last(n.value) == 'Annotated' and isinstance(n.slice, ast.Tuple):
            for i, c in enumerate(n.slice.elts):
                self.visit(c, start, scope, not i)
            return
        if in_type and isinstance(n, ast.Constant) and isinstance(n.value, str):
            n = annotation(n, scope)
            return n and self.visit(n, start, scope, True)
        if isinstance(n, ast.Call):
            return self.call(n, start, scope)
        if isinstance(n, (ast.Name, ast.Attribute)):
            for b in targets(n, scope):
                self.link(start, b.target, 'uses-type' if in_type else 'uses', n)
            if isinstance(n, ast.Name):
                return
        for c in ast.iter_child_nodes(n):
            self.visit(c, start, scope, in_type)

    def arguments(self, a, start, scope):
        for p in [*a.posonlyargs, *a.args, *a.kwonlyargs, a.vararg, a.kwarg]:
            if p and p.annotation:
                self.visit(p.annotation, start, scope, True)
        for d in [*a.defaults, *a.kw_defaults]:
            if d:
                self.visit(d, start, scope, False)

    def base(self, b, start, scope):
        name = b.value if isinstance(b, ast.Subscript) else b
        if not isinstance(name, (ast.Name, ast.Attribute)):
            return self.visit(b, start, scope, False)
        found = [t.target for t in targets(name, scope) if t.target]
        for t in found:
            self.link(start, t, 'extends', name)
        if not found and UNK in (ev(name, scope) or [UNK]):
            self.add(start, None, 'extends', name, self.m.written(name)[:80])
        if isinstance(name, ast.Attribute):
            self.visit(name.value, start, scope, False)
        if isinstance(b, ast.Subscript):
            self.visit(b.slice, start, scope, True)

    def call(self, n, start, scope):
        f = n.func
        loaded = loads(n)
        if loaded is not None:
            to, ours = find(loaded, 0, self.m.path) if loaded else (None, True)
            if to in places:
                self.add(self.m.path, places[to].path, 'imports', n)
            elif to is None and ours:
                self.add(self.m.path, None, 'imports', n, self.m.written(n)[:80])
        found = False
        if isinstance(f, (ast.Name, ast.Attribute)):
            for b in targets(f, scope):
                # A field of a class is only read here. What it holds is what gets called.
                field = b.target and kinds[b.target] == 'class' and b.how != 'is'
                self.link(start, b.target, 'uses' if field else 'calls', f)
                found = found or bool(b.target and not field)
        worth = ev(f, scope) or [UNK]
        for v in worth:
            if v[0] == 'cls':
                self.link(start, v[1].id, 'calls', f)
                for b in [b for name in ('__init__', '__new__') for b in attribute(v, name)]:
                    if b.how == 'is' and b.target:
                        self.link(start, b.target, 'calls', f)
            elif v[0] == 'inst':
                for b in attribute(v, '__call__'):
                    self.link(start, b.target, 'calls', f)
        if UNK in worth and not found and loaded is None and not self.gap(f, scope):
            self.add(start, None, 'calls', n, self.m.written(f)[:80])
        self.request(n, start, scope)
        self.visit(f.value if isinstance(f, ast.Attribute) else f, start, scope, False) if not isinstance(f, ast.Name) else None
        for a in [*n.args, *n.keywords]:
            self.visit(a, start, scope, False)

    # --- the web ---

    def routes(self, n, start, scope):
        for d in n.decorator_list:
            f = d.func if isinstance(d, ast.Call) else None
            if not isinstance(f, ast.Attribute) or f.attr not in (*VERBS, 'route', 'api_route'):
                continue
            path = string(d.args[0] if d.args else next((k.value for k in d.keywords if k.arg in ('path', 'rule')), None))
            if path is None or path[:1] not in ('', '/'):
                continue
            methods = [f.attr]
            if f.attr not in VERBS:
                listed = next((k.value for k in d.keywords if k.arg == 'methods'), None)
                methods = [string(e) for e in listed.elts] if isinstance(listed, (ast.List, ast.Tuple, ast.Set)) else [] if listed else ['get']
            for prefix in prefixes(targets(f.value, scope)):
                if prefix + path:
                    self.wires += [{'role': 'route', 'name': '%s %s' % (m.upper(), tidy(prefix + path)), 'from': start, 'line': d.lineno} for m in methods if m]

    def request(self, n, start, scope):
        f = n.func
        if not isinstance(f, ast.Attribute) or f.attr not in (*VERBS, 'request'):
            return
        args = [*n.args, *(k.value for k in n.keywords if k.arg == 'method'), *(k.value for k in n.keywords if k.arg == 'url')]
        method = f.attr if f.attr != 'request' else args and string(args.pop(0))
        url = args and string(args[0])
        if not method or not url:
            return
        url = re.sub(r'^\{\}(?=/)', '', url)  # a base address
        bare = re.sub(r'^\w+://[^/?#]*', '', url)
        if not bare.startswith('/') and bare == url:
            return
        worth = ev(f.value, scope)
        # What a test calls `client` and gets from its framework is a web client.
        given = kinds.get(start) == 'test' and isinstance(f.value, ast.Name) and f.value.id in ('client', 'test_client', 'async_client') and worth == [UNK]
        if given or any(v[0] == 'ext' and CLIENT.match(v[1]) for v in worth):
            self.wires.append({'role': 'request', 'name': '%s %s' % (method.upper(), tidy(bare)), 'from': start, 'line': n.lineno})


def string(n):
    """The text of a literal, with `{}` for each hole of an f-string."""
    if isinstance(n, ast.JoinedStr):
        return ''.join(p.value if isinstance(p, ast.Constant) else '{}' for p in n.values)
    return n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else None


def tidy(path):
    path = re.split(r'[?#]', re.sub(r'<[^>]*>|\{[^}]*\}|(?<=/):\w+', ':param', path))[0]
    return path.rstrip('/') or '/'


mounts = {}


def collect(m):
    """Where `app.include_router(router, prefix='/x')` and `app.register_blueprint(bp, url_prefix='/x')` put a router."""
    def visit(n, scope):
        scope = m.scopes.get(n, scope)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in ('include_router', 'register_blueprint') and n.args and isinstance(n.args[0], (ast.Name, ast.Attribute)):
            for b in targets(n.args[0], scope):
                mounts.setdefault(b, []).append((n, scope))
        for c in ast.iter_child_nodes(n):
            visit(c, scope)
    if any(b'include_router' in l or b'register_blueprint' in l for l in m.lines):
        visit(m.tree, m.scope)


def prefixes(routers, seen=()):
    """Every address a router answers under. A prefix that is not written out leaves none, as the address is not known."""
    found = []
    for b in routers:
        made = b.node if b.how == 'value' and isinstance(b.node, ast.Call) else None
        own = ''
        if made and last(made.func) in ('APIRouter', 'Blueprint'):
            own = next((string(k.value) for k in made.keywords if k.arg in ('prefix', 'url_prefix')), '')
        if b in seen or b not in mounts:
            found.append(own)
            continue
        for call, scope in mounts[b]:
            named = [k.value for k in call.keywords if k.arg in ('prefix', 'url_prefix')]
            given = string(named[0]) if named else ''
            replaces = named and call.func.attr == 'register_blueprint'
            for up in prefixes(targets(call.func.value, scope), (*seen, b)):
                parts = [up, given, '' if replaces else own]
                found.append(None if None in parts else ''.join(parts))
    return unique(p for p in found if p is not None) if routers else ['']


# --- tests ---

def is_case(cls):
    line, loose = order(cls)
    return any(c.node.name.endswith('TestCase') for c in line[1:]) or any(v[0] == 'ext' and v[1].endswith('TestCase') for v in loose)


def mark_tests(m):
    base = m.path.rpartition('/')[2]
    collected = base.startswith('test_') or base.endswith('_test.py')
    marked = []
    for s, id in m.owner.items():
        if isinstance(s, FUNCTIONS) and collected and s.name.startswith('test_') and id == '%s#%s' % (m.path, s.name):
            marked.append(id)
        elif isinstance(s, ast.ClassDef):
            case = is_case(m.scopes[s].cls)
            if case or (collected and s.name.startswith('Test')):
                marked += [m.owner[f] for f in s.body if isinstance(f, FUNCTIONS) and f.name.startswith('test' if case else 'test_')]
    for id in marked:
        m.nodes[id].update(kind='test', signature='', exported=False)


kinds, packages = {}, set()


def main():
    given = json.loads(sys.stdin.buffer.read())
    # `fast.cpython-39-darwin.so` is imported as `fast`.
    others.update(place_of(join(parent(p), p.rpartition('/')[2].split('.')[0]) + '.py') for p in given['others'])
    for path, text in given['files'].items():
        place = parent(path)
        while place and place not in folders:
            folders.add(place)
            place = parent(place)
        place = place_of(path)
        if path.endswith('__init__.py'):
            packages.add(place)
        try:
            m = Module(path, text.lstrip('\ufeff'))
            Binder(m)
        except (SyntaxError, ValueError, RecursionError, MemoryError):
            m = Module(path, '', True)
        modules[path] = m
        if place not in places or path.endswith('__init__.py'):
            places[place] = m
    roots.extend(unique(['', 'src', *sorted(parent(p) for p in packages if parent(p) not in packages)]))
    for m in modules.values():
        mark_tests(m)
        kinds.update((id, n['kind']) for id, n in m.nodes.items())
        kinds[m.path] = 'file'
    for m in modules.values():
        collect(m)
    out = {}
    for path, m in modules.items():
        if m.broken:
            continue
        out[path] = {'nodes': list(m.nodes.values()), 'edges': [], 'wires': []}
        try:
            l = Linker(m)
        except Exception:  # code nobody thought of may cost its own links, not the whole repository's
            traceback.print_exc()
            continue
        out[path].update(edges=list(l.edges.values()), wires=l.wires)
    sys.stdout.write(json.dumps(out))


gc.disable()  # nothing becomes garbage before the end
# Deeply nested code needs a deep stack.
sys.setrecursionlimit(20000)
threading.stack_size(512 * 1024 * 1024)
runner = threading.Thread(target=main)
runner.start()
runner.join()
