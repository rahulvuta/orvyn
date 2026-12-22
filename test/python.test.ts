import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { extract, type FileFacts, type Known } from '../src/server/extract.ts';
import { predict } from '../src/server/impact.ts';
import { assigned, statements } from '../src/server/python.ts';
import { git, tempRepo } from '../spikes/shared.ts';

type Files = Record<string, string | null>;
type Facts = Record<string, FileFacts>;
const commit = (repo: string, files: Files) => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(repo, name)); continue; }
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), body);
  }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change', '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD').trim();
};
const newRepo = (files: Files) => { const repo = tempRepo({ 'README.md': 'x' }); commit(repo, files); return repo; };
const read = (repo: string, known: Record<string, Known> | null = null) => extract({ repo, commit: git(repo, 'rev-parse', 'HEAD').trim(), known });
const facts = (files: Files) => read(newRepo(files)).changed;
/** Every edge as one line, in order. */
const edges = (f: Facts) => Object.values(f).flatMap((x) => x.edges).map((e) => `${e.from} ${e.kind} ${e.to ?? `? ${e.text}`}`).sort();
const linked = (files: Files, expected: string[]) => assert.deepEqual(edges(facts(files)), expected.sort());

const shop: Files = {
  'shop/__init__.py': 'from .cart import Cart as Basket\nfrom .money import *\n',
  'shop/money.py': `"""Money."""
import os
from decimal import Decimal

__all__ = ['total', 'RATE', 'Price']
_FEE = 5
RATE = 2
Price = Decimal


def total(xs: list,
          tax=RATE) -> int:  # adds
    """Adds
    it up."""
    return len(xs) + _FEE


def helper(): return os.getcwd()
`,
  'shop/cart.py': `from __future__ import annotations
from . import money
from .money import total as add, Price
from .late import gone


class Base:
    def show(self): return self.sum()
    def sum(self): return 0


class Cart(Base):
    limit = money.RATE

    def __init__(self, owner: "Owner"):
        self.owner = owner
        self.lines = []

    @property
    def size(self): return len(self.lines)

    @classmethod
    def empty(cls): return cls(Owner())

    def sum(self):
        super().sum()
        return add(self.lines) + self.owner.discount() + self.size


class Owner:
    def discount(self) -> int: return gone()


async def checkout(cart: Cart, notify, price: Price | None = None):
    cart.show()
    notify.send(cart)
    ', '.join(['a'])
    await money.total([])
    return [handle(c) for c in (cart,)]

handle = lambda c: c.sum()
`,
  'app/main.py': `import shop
import shop.cart as carts
import requests
from shop import Basket, total

def run():
    b = Basket.empty()
    b.sum()
    total([])
    shop.total([])
    carts.checkout(b, None)
    requests.get('x').json()
    shop.missing()

if __name__ == '__main__':
    run()
`,
  'tests/test_cart.py': `import unittest
from shop.cart import Cart

def test_total():
    assert Cart(None).sum() == 0

class TestMore:
    def test_size(self): Cart(None).size
    def helper(self): pass

class Old(unittest.TestCase):
    def testShow(self): Cart(None).show()
`,
};

test('Python is linked through relative imports, packages, inheritance, properties and annotations', () => {
  const f = facts(shop);
  assert.deepEqual(edges(f), [
    'app/main.py calls app/main.py#run',
    'app/main.py imports shop/__init__.py',
    'app/main.py imports shop/cart.py',
    'app/main.py#run calls ? shop.missing',
    'app/main.py#run calls shop/cart.py#Cart.empty',
    'app/main.py#run calls shop/cart.py#Cart.sum',
    'app/main.py#run calls shop/cart.py#checkout',
    'app/main.py#run calls shop/money.py#total',
    'app/main.py#run uses shop/cart.py#Cart',
    'shop/__init__.py imports shop/cart.py',
    'shop/__init__.py imports shop/money.py',
    'shop/cart.py imports ? .late',
    'shop/cart.py imports shop/money.py',
    'shop/cart.py#Base.show calls shop/cart.py#Base.sum',
    'shop/cart.py#Cart extends shop/cart.py#Base',
    'shop/cart.py#Cart uses shop/money.py#RATE',
    'shop/cart.py#Cart.__init__ uses shop/cart.py#Cart',
    'shop/cart.py#Cart.__init__ uses-type shop/cart.py#Owner',
    'shop/cart.py#Cart.empty calls shop/cart.py#Cart',
    'shop/cart.py#Cart.empty calls shop/cart.py#Cart.__init__',
    'shop/cart.py#Cart.empty calls shop/cart.py#Owner',
    'shop/cart.py#Cart.size uses shop/cart.py#Cart',
    'shop/cart.py#Cart.sum calls shop/cart.py#Base.sum',
    'shop/cart.py#Cart.sum calls shop/cart.py#Owner.discount',
    'shop/cart.py#Cart.sum calls shop/money.py#total',
    'shop/cart.py#Cart.sum uses shop/cart.py#Cart',
    'shop/cart.py#Cart.sum uses shop/cart.py#Cart.size',
    'shop/cart.py#Owner.discount calls ? gone',
    'shop/cart.py#checkout calls ? notify.send',
    'shop/cart.py#checkout calls shop/cart.py#Base.show',
    'shop/cart.py#checkout calls shop/cart.py#handle',
    'shop/cart.py#checkout calls shop/money.py#total',
    'shop/cart.py#checkout uses-type shop/cart.py#Cart',
    'shop/cart.py#checkout uses-type shop/money.py#Price',
    'shop/cart.py#handle calls ? c.sum',
    'shop/money.py#total uses shop/money.py#RATE',
    'tests/test_cart.py imports shop/cart.py',
    'tests/test_cart.py#Old.testShow tests shop/cart.py#Base.show',
    'tests/test_cart.py#Old.testShow tests shop/cart.py#Cart',
    'tests/test_cart.py#Old.testShow tests shop/cart.py#Cart.__init__',
    'tests/test_cart.py#TestMore.test_size tests shop/cart.py#Cart',
    'tests/test_cart.py#TestMore.test_size tests shop/cart.py#Cart.__init__',
    'tests/test_cart.py#TestMore.test_size tests shop/cart.py#Cart.size',
    'tests/test_cart.py#test_total tests shop/cart.py#Cart',
    'tests/test_cart.py#test_total tests shop/cart.py#Cart.__init__',
    'tests/test_cart.py#test_total tests shop/cart.py#Cart.sum',
  ].sort());
  const nodes = Object.values(f).flatMap((x) => x.nodes);
  assert.deepEqual(nodes.find((n) => n.id === 'shop/money.py#total'), { id: 'shop/money.py#total', file: 'shop/money.py', kind: 'function', name: 'total', line: 11, endLine: 15, signature: 'def total(xs: list, tax=RATE) -> int', doc: 'Adds it up.', exported: true });
  assert.deepEqual(nodes.filter((n) => n.file === 'shop/money.py').map((n) => `${n.kind} ${n.name} ${n.exported}`), ['file money.py true', 'constant RATE true', 'constant Price true', 'function total true', 'function helper false']);
  const size = nodes.find((n) => n.id === 'shop/cart.py#Cart.size')!;
  assert.deepEqual([size.line, size.endLine, size.signature], [19, 20, 'def size(self)'], 'it starts at its decorator');
  assert.deepEqual(nodes.filter((n) => n.kind === 'test').map((n) => n.name), ['test_total', 'TestMore.test_size', 'Old.testShow']);
});

test('a local name hides an outer one, and scopes are Python\'s own', () => {
  linked({
    'a.py': `def f(): return 1
def g(f): return f()
def h():
    f = 2
    return f
def i(): return [f for f in range(3)]
def j(): return (lambda f: f)(1)
def k():
    def f(): return 2
    return f()
def l():
    from os import getcwd as f
    return f()
class C:
    f = 3
    def m(self): return f()
    def n(self): return self.f
def o():
    global late
    late = C()
def p(): return late.m()
def q(x):
    for f in x: f.go()
    try: pass
    except ValueError as e: e.with_traceback(None)
    if (f := 2): return f
`,
  }, ['a.py#g calls ? f', 'a.py#C.m calls a.py#f', 'a.py#C.n uses a.py#C', 'a.py#o calls a.py#C', 'a.py#p calls a.py#C.m', 'a.py#q calls ? f.go']);
});

test('methods are found on values whose class is known, and never by name alone', () => {
  linked({
    'k.py': `class A:
    def go(self): return self
    def __enter__(self): return self
    def __iter__(self): yield B()
class B(A):
    def stop(self): pass
class C(A):
    def go(self): return 1
class D(B, C): pass
`,
    'u.py': `from typing import Dict, List, Optional, Tuple
import json
from k import A, B, C, D
def built(none: Tuple[()] = ()): B().go()
def order(): D().go()
Pairs = Dict[str, B]
def alias(x: Pairs): x['a'].stop()
def chained(): A().go().go()
def opt(a: Optional[A]): a.go()
def many(xs: List[B]):
    for x in xs: x.stop()
def table(xs: Dict[str, B]):
    for k, v in xs.items():
        k.upper()
        v.stop()
def pair():
    a, b = 1, B()
    a.bit_length()
    b.stop()
def ctx():
    with A() as a: a.go()
def gen():
    for b in A(): b.stop()
def make(): return B()
def made(): make().stop()
def either(x):
    y = B() if x else C()
    y.go()
def outside():
    json.loads('').get('x').go()
    'a'.go()
    {}.get('go')
def unknown(a, b=None, *c, d: 'Any' = 1):
    a.go()
    a.b().go()
    f'''{1} {b.go()}'''
    c[0].go()
    A().nope()
class Has:
    b: B
    def __init__(self, other): self.a, self.other = A(), other
    def run(self):
        self.a.go()
        self.b.stop()
        self.other.go()
`,
  }, [
    'k.py#A.__iter__ calls k.py#B', 'k.py#B extends k.py#A', 'k.py#C extends k.py#A', 'k.py#D extends k.py#B', 'k.py#D extends k.py#C',
    'u.py imports k.py', 'u.py#built calls k.py#B', 'u.py#built calls k.py#A.go', 'u.py#order calls k.py#D', 'u.py#order calls k.py#C.go',
    'u.py#chained calls k.py#A', 'u.py#chained calls k.py#A.go', 'u.py#opt uses-type k.py#A', 'u.py#opt calls k.py#A.go',
    'u.py#Pairs uses k.py#B', 'u.py#alias uses-type u.py#Pairs', 'u.py#alias calls k.py#B.stop',
    'u.py#many uses-type k.py#B', 'u.py#many calls k.py#B.stop', 'u.py#table uses-type k.py#B', 'u.py#table calls k.py#B.stop',
    'u.py#pair calls k.py#B', 'u.py#pair calls k.py#B.stop', 'u.py#ctx calls k.py#A', 'u.py#ctx calls k.py#A.go', 'u.py#gen calls k.py#A', 'u.py#gen calls k.py#B.stop',
    'u.py#make calls k.py#B', 'u.py#made calls u.py#make', 'u.py#made calls k.py#B.stop',
    'u.py#either calls k.py#B', 'u.py#either calls k.py#C', 'u.py#either calls k.py#A.go', 'u.py#either calls k.py#C.go',
    'u.py#unknown calls ? a.go', 'u.py#unknown calls ? a.b', 'u.py#unknown calls ? b.go', 'u.py#unknown calls ? c[0].go', 'u.py#unknown calls ? A().nope', 'u.py#unknown calls k.py#A',
    'u.py#Has uses-type k.py#B', 'u.py#Has.__init__ calls k.py#A', 'u.py#Has.__init__ uses u.py#Has', 'u.py#Has.run uses u.py#Has',
    'u.py#Has.run calls k.py#A.go', 'u.py#Has.run calls k.py#B.stop', 'u.py#Has.run calls ? self.other.go',
  ]);
});

test('imports are looked up as Python does, in src, beside a script and through folders without __init__', () => {
  linked({
    'src/pkg/__init__.py': '', 'src/pkg/core.py': 'def core(): pass\n', 'src/pkg/sub/__init__.py': 'from . import deep\nfrom .deep import *\ndef __getattr__(name): pass\n', 'src/pkg/sub/deep.py': 'from .. import core\nfrom ..core import core as c\nfrom ... import far\ndef deep(): core.core(); c()\n',
    'src/pkg/api_pb2.py': 'x = 1\n', 'src/pkg/fast.pyx': '', 'src/pkg/json.py': 'def dumps(): pass\n',
    'services/a/lib/__init__.py': 'def one(): pass\n', 'services/a/run.py': 'from lib import one\none()\n', 'services/b/lib/__init__.py': 'def one(): pass\n', 'services/b/run.py': 'from lib import one\none()\n',
    'scripts/tool.py': 'def tool(): pass\n', 'scripts/use.py': 'import tool\ntool.tool()\n', 'yaml/x.py': '',
    'main.py': `import json, yaml, pkg.sub.deep
import lib
from pkg import api_pb2, fast, core, nothing
from pkg.gone import a
from pkg.sub import deep as d, core as star
from scripts.tool import tool
from numpy import array
import importlib
def main(name):
    json.dumps(1); yaml.load(''); array(); api_pb2.x(); fast.f()
    pkg.sub.deep.deep()
    d.deep()
    star.core()
    tool()
    a()
    lib.one()
    importlib.import_module('pkg.core')
    importlib.import_module(name)
`,
  }, [
    'src/pkg/sub/__init__.py imports src/pkg/sub/deep.py', 'main.py imports src/pkg/sub/__init__.py', 'main.py#main calls src/pkg/core.py#core',
    'src/pkg/sub/deep.py imports src/pkg/core.py', 'src/pkg/sub/deep.py imports ? ...far', 'src/pkg/sub/deep.py#deep calls src/pkg/core.py#core',
    'services/a/run.py imports services/a/lib/__init__.py', 'services/a/run.py calls services/a/lib/__init__.py#one', 'services/b/run.py imports services/b/lib/__init__.py', 'services/b/run.py calls services/b/lib/__init__.py#one',
    'scripts/use.py imports scripts/tool.py', 'scripts/use.py calls scripts/tool.py#tool',
    'main.py imports src/pkg/sub/deep.py', 'main.py imports src/pkg/core.py', 'main.py imports src/pkg/__init__.py', 'main.py imports scripts/tool.py', 'main.py imports ? lib', 'main.py imports ? pkg.nothing', 'main.py imports ? pkg.gone', 'main.py imports ? importlib.import_module(name)',
    'main.py#main calls src/pkg/sub/deep.py#deep', 'main.py#main calls scripts/tool.py#tool', 'main.py#main calls ? a', 'main.py#main calls ? lib.one',
  ]);
});

test('files that cannot be read, tools and generated code do not get in the way', () => {
  const f = facts({
    'ok.py': 'from bad import f\nfrom café import g\ndef ok(): f(); g()\n', 'bad.py': 'def f(:\n', 'café.py': '\ufeff# é\ndef g(a="é", b=1): return h(b)\ndef h(b): pass\n', 'nul.py': 'x = "\0"\n',
    'venv/lib/x.py': 'x = 1\n', '.venv/x.py': 'x = 1\n', 'lib/site-packages/x.py': 'x = 1\n', '__pycache__/x.py': 'x = 1\n', 'a_pb2.py': 'x = 1\n', 'gen.py': '# Generated by tool. DO NOT EDIT.\nx = 1\n', 'build/x.py': 'x = 1\n',
    'deep.py': `x = ${'('.repeat(3000)}1${')'.repeat(3000)}\n`, 'long.py': `def long(): return ${Array(3000).fill('1').join(' + ')}\n`, 'app.ts': 'export const a = 1;\n',
  });
  assert.deepEqual(Object.keys(f).sort(), ['app.ts', 'bad.py', 'café.py', 'deep.py', 'long.py', 'nul.py', 'ok.py']);
  assert.deepEqual(f['bad.py'].nodes.map((n) => n.id), ['bad.py']);
  assert.deepEqual(edges(f), ['café.py#g calls café.py#h', 'ok.py imports bad.py', 'ok.py imports café.py', 'ok.py#ok calls ? f', 'ok.py#ok calls café.py#g']);
  assert.deepEqual(f['long.py'].nodes.map((n) => n.name), ['long.py', 'long']);
});

test('without a working python3 only the Python files are left empty, and it is tried again later', () => {
  const files = { 'a.ts': "import { b } from './b.ts';\nexport const a = () => b();\n", 'b.ts': 'export const b = () => 1;\n', 'p.py': 'def p(): return p()\ndef q(): return p()\n' };
  const repo = newRepo(files), whole = read(repo).changed;
  const path = process.env.PATH!, bin = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-bin-')));
  const program = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  program('git', `PATH='${path}' exec git "$@"`);
  try {
    process.env.PATH = bin;
    for (const broken of ['', 'exit 1', 'echo nonsense', "echo '{}'; exit 3"]) {
      if (broken) program('python3', broken);
      const { changed, total } = read(repo);
      assert.equal(total, 3);
      assert.deepEqual([changed['a.ts'], changed['b.ts']], [whole['a.ts'], whole['b.ts']]);
      assert.deepEqual([changed['p.py'].nodes.map((n) => n.id), changed['p.py'].edges], [['p.py'], []]);
      process.env.PATH = path;
      assert.deepEqual(read(repo, changed).changed, { 'p.py': whole['p.py'] }, 'read as soon as Python works');
      process.env.PATH = bin;
    }
    program('python3', `echo ran >> '${bin}/log'; exit 1`);
    read(newRepo({ 'a.ts': 'export const a = 1;\n' }));
    read(repo, whole);
    assert.throws(() => readFileSync(join(bin, 'log')), 'nothing to read, so Python is not started');
  } finally { process.env.PATH = path; }
});

/** Applies one update on top of what is known and checks it against reading everything again. */
function follow(repo: string) {
  let now = read(repo).changed;
  return (what: string, files: Files) => {
    commit(repo, files);
    const { changed, removed, total } = read(repo, now);
    for (const p of removed) delete now[p];
    now = { ...now, ...changed };
    const sorted = (f: Facts) => Object.fromEntries(Object.entries(f).sort(([a], [b]) => (a < b ? -1 : 1)));
    const full = read(repo);
    assert.deepEqual([sorted(now), total], [sorted(full.changed), full.total], what);
    return { facts: now, reread: Object.keys(changed).sort() };
  };
}

test('an update equals a full rebuild after edits, adds, deletes and renames', () => {
  const step = follow(newRepo({ ...shop, 'web/a.ts': 'export const a = 1;\n' }));
  assert.deepEqual(step('nothing changed', {}).reread, []);
  assert.deepEqual(step('only TypeScript changed', { 'web/a.ts': 'export const a = 2;\n' }).reread, ['web/a.ts']);
  assert(edges(step('a missing module appears', { 'shop/late.py': 'def gone(): pass\n' }).facts).includes('shop/cart.py#Owner.discount calls shop/late.py#gone'));
  assert(edges(step('and goes away', { 'shop/late.py': null }).facts).includes('shop/cart.py imports ? .late'));
  assert(!edges(step('it is a module the graph skips', { 'shop/late.pyx': '' }).facts).some((e) => e.includes('? .late')));
  step('a function behind a star import is renamed', { 'shop/money.py': shop['shop/money.py']!.replaceAll('total', 'sum_up') });
  step('a package becomes a plain folder', { 'shop/__init__.py': null });
  step('a file breaks', { 'shop/cart.py': 'class (:\n' });
  step('and is mended', { 'shop/cart.py': shop['shop/cart.py'] });
  step('no Python is left', Object.fromEntries(Object.keys(shop).filter((p) => p !== 'shop/__init__.py').map((p) => [p, null])));
});

test('an update equals a full rebuild over many random edits', () => {
  let seed = 11;
  const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return (seed >> 8) % n; };
  const names = Array.from({ length: 7 }, (_, i) => `m${i}`);
  const body = () => {
    const [a, b, c] = [0, 0, 0].map(() => names[pick(names.length)]);
    return [`from .${a} import f as g, T as U`, pick(2) ? `from .${b} import *` : `from . import ${b}`, pick(3) ? `class T(U):\n    def go(self): return self.go() or g()` : 'T = U', pick(3) ? `def f(x: U): return x.go()` : `f = g`, pick(3) ? `import ${c}` : `def n(): return ${b}.f(T()).go()`, pick(9) ? '' : 'def ('].join('\n');
  };
  const file = (n: string) => `p/${n}.py`;
  const step = follow(newRepo(Object.fromEntries([['p/__init__.py', ''], ...names.map((n) => [file(n), body()])])));
  const there = new Set(names);
  for (let i = 0; i < 25; i++) {
    const files: Files = {};
    for (let k = 0; k <= pick(2); k++) {
      const n = names[pick(names.length)];
      if (file(n) in files) continue;
      if (there.has(n) && pick(4) === 0) { files[file(n)] = null; there.delete(n); } else { files[file(n)] = body(); there.add(n); }
    }
    step(`edit ${i}: ${JSON.stringify(files)}`, files);
  }
});

test('routes and requests are found with their prefixes, and other clients are not', () => {
  const f = facts({
    'api/__init__.py': '',
    'api/app.py': `from fastapi import FastAPI
from flask import Blueprint, Flask
from . import users
app = FastAPI()
app.include_router(users.router, prefix='/v1')
web = Flask(__name__)
bp = Blueprint('b', __name__, url_prefix='/shop')
web.register_blueprint(bp)

@app.get('/')
def home(): pass

@web.route('/items/<int:id>/', methods=['GET', 'POST'])
def items(id): pass

@bp.route('/cart')
def cart(): pass

@cache.get('key')
def other(): pass
`,
    'api/users.py': `from fastapi import APIRouter
router = APIRouter(prefix='/users')
@router.get('')
async def all(): pass
@router.delete('/{id:int}')
async def drop(id: int): pass
`,
    'api/client.py': `import httpx, requests, redis
BASE = 'http://x'
class Api:
    def __init__(self): self.http = requests.Session()
    def one(self, id): return self.http.get(f'{BASE}/v1/users/{id}?full=1')
async def go(client, id):
    requests.post('https://x.com:80/cart/', json={})
    requests.request('PUT', url='/cart')
    async with httpx.AsyncClient() as c: await c.delete(f'/v1/users/{id}')
    redis.Redis().get('/cart')
    client.get('/cart')
    {}.get('/cart')
    requests.get(id)
`,
    'tests/test_api.py': "from fastapi.testclient import TestClient\nfrom api.app import app\nc = TestClient(app)\ndef test_a(): c.get('/')\ndef test_b(client): client.post('/items/3')\n",
  });
  assert.deepEqual(Object.values(f).flatMap((x) => x.wires).map((w) => `${w.role} ${w.name} ${w.from} ${w.line}`), [
    'route GET / api/app.py#home 10', 'route GET /items/:param api/app.py#items 13', 'route POST /items/:param api/app.py#items 13', 'route GET /shop/cart api/app.py#cart 16',
    'request GET /v1/users/:param api/client.py#Api.one 5', 'request POST /cart api/client.py#go 7', 'request PUT /cart api/client.py#go 8', 'request DELETE /v1/users/:param api/client.py#go 9',
    'route GET /v1/users api/users.py#all 3', 'route DELETE /v1/users/:param api/users.py#drop 5',
    'request GET / tests/test_api.py#test_a 4', 'request POST /items/3 tests/test_api.py#test_b 5',
  ]);
});

test('a prediction for Python is complete and has nothing extra', () => {
  const money = `import re
_FEE = 5
_SQL = """
select '#1'
from t
"""
_TABLE = {
    'a': 1,
}


def total(xs, tax=0):
    """In dollars."""
    out = 0
    for x in xs:
        out += x
        out += 1
    return out


def fee(): return _FEE
def bill(): return fee() * 2
def query(): return _SQL
def look(): return _TABLE


class Till:
    def __init__(self, size): self.size = size
    def open(self): return 1
    def close(self): return 2
`;
  const code: Files = {
    'money.py': money, 'order.py': 'from money import total\ndef order(): return total([1])\n', 'page.py': 'from order import order\ndef page(): return order()\n',
    'till.py': 'from money import Till\ndef run(): return Till(1).open()\ndef stop(t: Till): return t.close()\n', 'loose.py': 'def loose(x): return x.total([1])\n',
    'test_money.py': 'from money import total\ndef test_total(): total([])\ndef test_other(): pass\n',
  };
  const edit = (from: string, to: string) => { assert(money.includes(from), from); return { 'money.py': money.replace(from, to) }; };
  const cases: [string, Files, string[], string[]][] = [
    ['a signature', edit('total(xs, tax=0)', 'total(xs, tax)'), ['total signature'], ['order', 'page', 'test_total']],
    ['a docstring', edit('In dollars', 'In cents'), ['total doc'], ['order', 'page', 'test_total']],
    ['a private constant', edit('_FEE = 5', '_FEE = 6'), ['fee body'], ['bill']],
    ['a private text with a # and lines that start like code', edit('from t\n', 'from u\n'), ['query body'], []],
    ['a private table', edit("'a': 1", "'a': 2"), ['look body'], []],
    ['a line moved out of a loop', edit('        out += 1', '    out += 1'), ['total body'], ['order', 'page', 'test_total']],
    ['a constructor', edit('self, size)', 'self, size, name)'), ['Till.__init__ signature'], ['run']],
    ['one method', edit('return 2\n', 'return 3\n'), ['Till.close body'], ['stop']],
    ['only layout and comments', { 'money.py': `\n${money.replaceAll('    ', '  ').replace('_FEE = 5', '_FEE = 5  # dollars').replace('(xs, tax=0)', '(\n  xs,  # all\n  tax=0,\n)').replace("return out\n", '\n\n  # done\n  return out\n')}` }, [], []],
  ];
  for (const [what, files, changes, affected] of cases) {
    const repo = newRepo(code), base = git(repo, 'rev-parse', 'HEAD').trim();
    const p = predict({ repo, base, target: base, head: commit(repo, files) });
    assert.deepEqual([p.changes.map((c) => `${c.name} ${c.change}`), [...p.affected, ...p.tests].map((a) => a.name).sort()], [changes, affected], what);
    assert.deepEqual(p.uncertain, changes[0]?.startsWith('total') ? [{ text: 'x.total', file: 'loose.py', line: 1 }] : [], what);
  }
});

test('Python text is compared by statement and depth', () => {
  assert.deepEqual(statements('  if a:  # why\n\n      b(1,\n   2)\n  c = """x\n  # y"""\n'), ['0 if a:', '1 b(1, 2)', '0 c = """x # y"""']);
  assert.deepEqual(Object.fromEntries(assigned("_A, _B = 1, 2\n_C: int = f(\n  x=1)\nif a == 1:\n    _D = '#'\nelse:\n    _D = 2\n_A += 1\n")), { _A: '\n0 _A, _B = 1, 2\n0 _A += 1', _B: '\n0 _A, _B = 1, 2', _C: '\n0 _C: int = f(x=1)', _D: "\n0 if a == 1:\n1 _D = '#'\n0 else:\n1 _D = 2" });
});
