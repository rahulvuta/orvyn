import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { assumptionText, type Affected, type Assumption, type Impact, type SymbolChange } from '../shared/impact.ts';
import { NAMES, type Change, type Provider, type Validation } from '../shared/types.ts';
import { parseDiff } from '../web/diff.ts';
import { secretVars } from './adapters/claude.ts';
import { redact, UserError, type Engine } from './engine.ts';
import { bare, failures, place, type Failure } from './failures.ts';
import { Download, type Route } from './http.ts';
import { diffText, git } from './worktrees.ts';

/** A change and who made it. `at` is when it was blocked or landed, `commit` what it became on the landed code. */
type Side = { id: number; summary: string; agent: string; provider: Provider; at: number; commit: string };

/** All that a report says, as it is stored. Nothing in it is run or asked of a model. */
export type Report = {
  made: number; demo: boolean;
  change: Side & { state: Change['state']; detail: string; head: string; diff: string };
  validation: Validation;
  /** What landed between the start of the change and its test. `only`: it is one change and nothing else. */
  met: Side[]; only: boolean;
  /** Landed code that the change uses, by the code graph, with the change that landed it if that is stored. */
  relies: (SymbolChange & { by?: number })[]; uses: Affected[];
  /** For a conflict: what landed in those files. */
  landedDiff: string;
  stated: { by: string; of: string; name: string; path: string; test: string; verdict: string; command: string; report: string }[];
  fix?: Side & { head: string; diff: string };
};

/** Changes that Git or the tests blocked. One that Orvyn merely could not test has nothing to report. */
const BROKE = `SELECT c.id FROM changes c JOIN validations v ON v.change = c.id
  WHERE (json_array_length(v.data, '$.conflicts') > 0 OR (v.data ->> '$.together' IS NOT NULL AND v.data ->> '$.together.code' IS NOT 0))
  AND EXISTS (SELECT 1 FROM events e WHERE e.agent = c.agent AND e.type = 'change' AND e.data ->> 'id' = c.id AND e.data ->> 'state' = 'blocked')`;

/**
 * Which reports a change offers: its own, and that of the blocked one before it. A blocked change is `replaced`
 * when its agent hands in again and is then not shown anywhere, so the later one has to lead to it.
 */
export function reportsOf(db: DatabaseSync, id: number) {
  const own = !!db.prepare(`${BROKE} AND c.id = ?`).get(id);
  const earlier = db.prepare(`${BROKE} AND c.state <> 'canceled' AND c.id < ? AND c.agent = (SELECT agent FROM changes WHERE id = ?)
    AND c.id > coalesce((SELECT max(id) FROM changes WHERE agent = c.agent AND state = 'landed' AND id < ?), 0) ORDER BY c.id DESC LIMIT 1`).get(id, id, id) as { id: number } | undefined;
  return { own, earlier: earlier?.id };
}

export async function gather({ db, engine }: { db: DatabaseSync; engine: Engine }, id: number): Promise<Report> {
  const change = engine.change(id), project = engine.project();
  if (!project || !engine.agents().some((a) => a.id === change.agentId)) throw new UserError('That change does not exist.');
  if (!reportsOf(db, id).own) throw new UserError('There is no report for this change. Neither Git nor the tests ever blocked it.');
  const repo = project.path;
  const stored = <T>(sql: string, ...args: (string | number)[]) => {
    const r = db.prepare(sql).get(...args) as { data: string } | undefined;
    return r && JSON.parse(r.data) as T;
  };
  const validationOf = (n: number) => stored<Validation>('SELECT data FROM validations WHERE change = ?', n);
  const impactOf = (n: number) => stored<Impact>('SELECT data FROM impacts WHERE change = ?', n);
  const event = (agent: string, n: number, state: Change['state']) => db.prepare("SELECT at, data ->> 'detail' AS detail FROM events WHERE agent = ? AND type = 'change' AND data ->> 'id' = ? AND data ->> 'state' = ? ORDER BY id DESC LIMIT 1").get(agent, n, state) as { at: number; detail: string } | undefined;
  const side = (c: Change, state: 'blocked' | 'landed', commit: string): Side => {
    const a = engine.agent(c.agentId);
    return { id: c.id, summary: c.summary, agent: a.name, provider: a.provider, at: event(c.agentId, c.id, state)?.at ?? c.at, commit };
  };
  const out = (args: string[]) => git(repo, args).then((s) => s.trim());

  const validation = validationOf(id)!;
  const since = new Set((await out(['rev-list', `${change.base}..${validation.target}`])).split('\n'));
  const landed = (db.prepare("SELECT c.id FROM changes c JOIN agents a ON a.id = c.agent WHERE a.project = ? AND c.state = 'landed' ORDER BY c.id").all(repo) as { id: number }[])
    .flatMap(({ id: n }) => { const merged = validationOf(n)?.merged; return merged && since.has(merged) ? [side(engine.change(n), 'landed', merged)] : []; });
  // Each landing is one step on the first line of the landed code, so anything more came from elsewhere.
  const only = landed.length === 1 && await out(['rev-list', '--count', '--first-parent', `${change.base}..${validation.target}`]) === '1';
  const relies = impactOf(id)?.relies;

  const agentOf = (s: Side) => engine.change(s.id).agentId;
  const theirs = JSON.stringify(landed.map(agentOf));
  const rows = db.prepare(`SELECT * FROM assumptions WHERE stated AND ((by_agent = ? AND of_agent IN (SELECT value FROM json_each(?))) OR (of_agent = ? AND by_agent IN (SELECT value FROM json_each(?)))) ORDER BY rowid`)
    .all(change.agentId, theirs, change.agentId, theirs) as { by_agent: string; of_agent: string; id: string; name: string; path: string; test: string; data: string; evidence: string }[];
  // The same two agents may have met before: only what is about code that one of these changes touches belongs here.
  const touched = new Set([id, ...landed.map((s) => s.id)].flatMap((n) => impactOf(n)?.changes.map((c) => c.id) ?? []));
  const nameOf = (a: string) => engine.agent(a).name;

  const report: Report = {
    made: Date.now(), demo: engine.demo,
    change: { ...side(change, 'blocked', ''), state: change.state, detail: event(change.agentId, id, 'blocked')!.detail, head: change.head, diff: await diffText(repo, [`${change.base}...${change.head}`]) },
    validation, met: landed, only,
    relies: (relies?.changes ?? []).map((c) => ({ ...c, by: landed.findLast((s) => impactOf(s.id)?.changes.some((x) => x.id === c.id))?.id })),
    uses: relies?.affected ?? [],
    landedDiff: validation.conflicts.length ? await diffText(repo, [`${change.base}...${validation.target}`, '--', ...validation.conflicts.map((f) => `:(literal)${f}`)]) : '',
    stated: rows.filter((r) => touched.has(r.id)).map((r) => {
      const verdict = JSON.parse(r.data) as Pick<Assumption, 'state' | 'names' | 'why'>;
      const failed = r.evidence ? JSON.parse(r.evidence) as { command: string; report: string } : { command: '', report: '' };
      return { by: nameOf(r.by_agent), of: nameOf(r.of_agent), name: r.name, path: r.path, test: r.test, ...failed, verdict: assumptionText({ ...verdict, by: r.by_agent, of: r.of_agent, id: r.id, name: r.name, testing: false, path: r.path, test: r.test }, nameOf) };
    }),
  };

  // The fix is the next change of the same agent that landed, if it grew out of the blocked one.
  const next = db.prepare("SELECT id FROM changes WHERE agent = ? AND state = 'landed' AND id > ? ORDER BY id LIMIT 1").get(change.agentId, id) as { id: number } | undefined;
  if (next) {
    const fix = engine.change(next.id), merged = validationOf(next.id)?.merged;
    if (merged && await git(repo, ['merge-base', '--is-ancestor', change.head, fix.head]).then(() => true, () => false)) {
      // Against the blocked work as Git merges it with what the fix started from, so only the agent's own edits show. A conflict exits with 1 and still gives the tree, with its markers.
      const tree = (await git(repo, ['merge-tree', '--write-tree', change.head, fix.base]).catch((e) => { if (e.code !== 1) throw e; return e.stdout as string; })).split('\n')[0];
      report.fix = { ...side(fix, 'landed', merged), head: fix.head, diff: await diffText(repo, [tree, fix.head]) };
    }
  }
  return report;
}

/** What must not leave this computer with a page. */
export type Private = { /** Folders whose insides are shown relative to them. */ roots: string[]; /** Where Orvyn keeps its worktrees. */ worktrees: string; home: string; secrets: string[] };

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Takes folders of this computer and keys out of text.
 * shortcut: a key is found by its shape or as the value of a variable named like a secret; one written into code in another shape stays.
 */
export function hide(text: string, { roots, worktrees, home, secrets }: Private) {
  let s = secrets.reduce((all, secret) => all.replaceAll(secret, '[hidden key]'), text);
  // Orvyn's own keys and tokens are 64 hex digits; `redact` knows those of the providers.
  s = redact(s).replace(/\b[0-9a-f]{64}\b/gi, '[hidden key]').replace(/\b(Bearer\s+)[\w.~+/=-]{12,}/gi, '$1[hidden key]');
  // A worktree goes first and whole, so that nothing of where Orvyn keeps them stays.
  const inWorktree = (_: string, slash: string) => (slash ? '' : '.');
  s = s.replace(/file:\/\/(localhost)?/gi, '')
    .replace(new RegExp(`(?:/private)?${literal(worktrees.replace(/^\/private/, ''))}/[\\w-]+(/|(?![\\w-]))`, 'g'), inWorktree)
    .replace(/(?:\/[^\s'"`()<>]{0,300}?)?\/worktrees\/(?:(?:integration|preview)-\w+|[0-9a-f]{8}-[0-9a-f-]{27})(\/|(?![\w-]))/g, inWorktree);
  // Git and the system name a temporary folder on a Mac with and without /private.
  for (const root of [...roots].sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(`(?:/private)?${literal(root.replace(/^\/private/, ''))}(/|(?![\\w-]))`, 'g'), (_, slash) => (slash ? '' : '.'));
  if (home.length > 1) s = s.replace(new RegExp(`${literal(home)}(?![\\w-])`, 'g'), '~');
  return s.replace(/(?<![\w.~-])(?:\/private)?(?:\/var\/folders\/[^/\s]+\/[^/\s]+\/T|\/tmp)\//g, '…/')
    .replace(/(?<![\w.~-])(?:\/Users\/|\/home\/|[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/))[^/\\\s'"`<>:;,()[\]{}|*?]+/g, '~')
    .replace(/(?<![\w.~/-])\/root(?=\/)/g, '~');
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Lines of one diff, and characters of one line, output or signature, before the page says that it cuts. */
const MAX_LINES = 400, MAX_LINE = 500, MAX_TEXT = 4000, MAX_FAILURES = 5;

const when = (at: number) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(at);
const short = (commit: string) => commit.slice(0, 7);

const FONT = readFileSync(join(import.meta.dirname, '../../node_modules/@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2')).toString('base64');

/** The app's graphite, and a light scheme of its own for paper and bright rooms. */
const LIGHT = '--ground:#eef0f2;--panel:#fff;--line:#dcdfe4;--ink:#17191d;--soft:#454c56;--faint:#646b75;--bad:#b3261e;--good:#0e6b37;--claude:#a8461f;--codex:#4a45c4;--add:#e0f4e6;--del:#fce8e6;--code:#f5f6f8';
const STYLE = `
@font-face{font-family:'Host Grotesk';font-weight:300 800;src:url(data:font/woff2;base64,${FONT}) format('woff2')}
:root{color-scheme:light dark;--ground:#15171a;--panel:#1f2327;--line:#30353b;--ink:#f4f2ec;--soft:#b9bec6;--faint:#8d949e;--bad:#ff7a78;--good:#4fd08a;--claude:#e8825a;--codex:#8b8cff;--add:#4fd08a1f;--del:#ff7a781f;--code:#1a1d21}
@media (prefers-color-scheme:light){:root{${LIGHT}}}
@media print{:root{color-scheme:light;${LIGHT};--ground:#fff}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.55 'Host Grotesk',system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:920px;margin:0 auto;padding:28px 24px 64px}
h1,h2,h3,p,pre,figure{margin:0}
h1{font-size:clamp(27px,4.4vw,42px);font-weight:660;line-height:1.14;letter-spacing:-.028em;text-wrap:balance;max-width:22em}
h2{font-size:23px;font-weight:640;letter-spacing:-.018em;margin-bottom:18px;break-after:avoid}
h3{font-size:16px;font-weight:640;break-after:avoid}
p{text-wrap:pretty;max-width:70ch}
pre,code,.lines{font-family:ui-monospace,'SF Mono',Menlo,Consolas,monospace;font-size:13px;line-height:1.65}
pre{white-space:pre-wrap}
.brand{display:flex;align-items:center;gap:9px;margin-bottom:40px;font-weight:660;font-size:19px;letter-spacing:-.02em}
.brand span{margin-left:auto;font-weight:400;font-size:14px;letter-spacing:0;color:var(--faint)}
.when{margin-top:16px;font-size:17px;color:var(--soft)}
.demo{margin-top:14px;font-size:14px;color:var(--faint)}
.story{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.85fr) minmax(0,1fr);margin-top:34px;break-inside:avoid}
.side{--hue:var(--faint);padding:15px 17px 16px;border-radius:16px;background:color-mix(in srgb,var(--hue) 10%,var(--panel));box-shadow:0 0 0 1px color-mix(in srgb,var(--hue) 34%,var(--line))}
[data-by=claude]{--hue:var(--claude)}[data-by=codex]{--hue:var(--codex)}
.side small,.who{display:block;font-size:13px;color:var(--soft)}
.side strong{display:block;margin:5px 0 3px;font-weight:640;line-height:1.35}
.who i{display:inline-block;width:10px;height:10px;margin-right:7px;border-radius:3px;background:var(--hue,var(--faint))}
.wire{position:relative;display:grid;place-items:center;padding:0 16px;min-height:96px}
.wire::before{content:'';position:absolute;left:0;right:0;top:calc(50% - 1.5px);border-top:3px dashed var(--bad)}
.tag{position:relative;padding:8px 12px 9px;border-radius:11px;background:color-mix(in srgb,var(--bad) 14%,var(--panel));box-shadow:0 0 0 1.5px var(--bad);text-align:center;line-height:1.35}
.tag b{display:block;font-size:12.5px;color:var(--bad)}.tag span{display:block;font-weight:640;font-size:14px}
.link{grid-column:3;justify-self:center;height:34px;border-left:3px solid var(--good)}
.story .fixed{grid-column:3;--hue:var(--good)}
.fixed small{color:var(--good);font-weight:640}
section{margin-top:56px}
section>*+*{margin-top:14px}
.turn{margin-top:30px}
.turn>*+*{margin-top:12px}
.file{border-radius:12px;background:var(--code);box-shadow:0 0 0 1px var(--line);overflow:hidden}
.file figcaption{display:flex;gap:12px;padding:8px 14px;border-bottom:1px solid var(--line);font:13px ui-monospace,'SF Mono',Menlo,Consolas,monospace;break-after:avoid}
.file figcaption span{margin-right:auto}.plus{color:var(--good)}.minus{color:var(--bad)}
.lines{padding:6px 0}
.lines div{display:grid;grid-template-columns:4.5ch 2.5ch minmax(0,1fr);padding-right:12px;white-space:pre-wrap;break-inside:avoid}
.lines i{font-style:normal;text-align:right;color:var(--faint);user-select:none}
.lines b{text-align:center;user-select:none}
.lines [data-k='+']{background:var(--add)}.lines [data-k='+'] b{color:var(--good)}
.lines [data-k='-']{background:var(--del)}.lines [data-k='-'] b{color:var(--bad)}
.lines [data-k='@']{color:var(--faint)}
.was,.now,.out{padding:10px 14px;border-radius:12px;background:var(--code);box-shadow:0 0 0 1px var(--line)}
.was{background:var(--del)}.now{background:var(--add)}
.label{display:block;font:600 13px 'Host Grotesk',system-ui,sans-serif;color:var(--soft);margin-bottom:3px}
.note,.cut{font-size:14px;color:var(--faint)}
.cut{padding:6px 14px}
.failed{color:var(--bad)}
.passed{color:var(--good)}
table{width:100%;border-collapse:collapse;font-size:14.5px;break-inside:avoid}
th,td{text-align:left;vertical-align:top;padding:10px 14px 10px 0;border-bottom:1px solid var(--line)}
th{font-size:13px;font-weight:640;color:var(--faint)}
td.failed,td.passed{font-weight:640;white-space:nowrap}
footer{margin-top:64px;padding-top:18px;border-top:1px solid var(--line);font-size:13.5px;color:var(--faint)}
footer p+p{margin-top:6px}
@media (max-width:640px){
main{padding:20px 16px 48px}.brand{margin-bottom:28px}
.story{grid-template-columns:minmax(0,1fr)}
.wire{min-height:104px}.wire::before{left:calc(50% - 1.5px);right:auto;top:0;bottom:0;border-top:0;border-left:3px dashed var(--bad)}
.link,.story .fixed{grid-column:1}
table,tbody,tr,td{display:block}thead,tr.head{display:none}
tr{padding:12px 0;border-bottom:1px solid var(--line)}td{border:0;padding:2px 0}
}`;

/** The two squares of the app's logo. */
const EMBLEM = '<svg width="24" height="24" viewBox="0 0 64 64" aria-hidden="true"><rect x="5" y="5" width="38" height="38" rx="13" fill="#e8825a"/><rect x="21" y="21" width="38" height="38" rx="13" fill="#8b8cff"/><clipPath id="o"><rect x="5" y="5" width="38" height="38" rx="13"/></clipPath><rect x="21" y="21" width="38" height="38" rx="13" fill="#ffc857" clip-path="url(#o)"/></svg>';

/** The report as one HTML file that needs nothing else and runs nothing. */
export function page(r: Report, secret: Private): string {
  const { change, validation: v, met, fix } = r;
  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n[cut: ${(s.length - max).toLocaleString('en-US')} more characters]` : s);
  /** The one way that words from code, agents or output get onto the page. */
  const t = (s: string, max = MAX_TEXT) => escape(cut(hide(s, secret), max));
  // Hidden before it is cut, or half a key would be left that no longer looks like one.
  const named = (s: Side, max = 90) => {
    const summary = hide(s.summary, secret);
    return `#${s.id} “${escape(summary.length > max ? `${summary.slice(0, max).trimEnd()}…` : summary)}”`;
  };
  const who = (s: Side) => `<span class="who" data-by="${s.provider}"><i></i>${t(s.agent)}, ${NAMES[s.provider]}</span>`;

  const diff = (text: string) => {
    let left = MAX_LINES, over = 0;
    const files = parseDiff(hide(text, secret)).filter((f) => f.lines.length || f.path !== 'Changes').map((f) => {
      // Git's line about the file's mode says nothing to a reader.
      const lines = f.lines.filter((l) => l.kind !== 'note' || !/ mode \d+$/.test(l.text)), shown = lines.slice(0, left);
      left -= shown.length;
      over += lines.length - shown.length;
      return shown.length || !lines.length ? `<figure class="file"><figcaption><span>${escape(f.path)}</span><b class="plus">+${f.added}</b><b class="minus">−${f.removed}</b></figcaption><div class="lines">${shown.map((l) => `<div data-k="${l.kind}"><i>${l.new ?? l.old ?? ''}</i><b>${l.kind === '+' ? '+' : l.kind === '-' ? '−' : ''}</b><span>${escape(cut(l.text, MAX_LINE))}</span></div>`).join('')}</div></figure>` : '';
    });
    return files.join('') + (over ? `<p class="cut">Cut here: ${over.toLocaleString('en-US')} more lines of this diff are not shown.</p>` : '');
  };

  const found = failures(v.together?.output ?? '');
  const before = new Set(v.before?.code ? failures(v.before.output).map((f) => place(f.name)) : []);
  const own = found.filter((f) => !before.has(place(f.name)));
  const testName = ({ name }: Failure) => bare(place(name));
  /** Without the indent that all of its lines share. */
  const dedent = (s: string) => s.replace(new RegExp(`^ {${Math.min(...s.split('\n').filter((l) => l.trim()).map((l) => l.length - l.trimStart().length))}}`, 'gm'), '');

  // Which combination broke, as far as the runs show it.
  const conflict = v.conflicts.length > 0, landedFails = !!v.before && v.before.code !== 0, aloneFails = !landedFails && !!v.alone && v.alone.code !== 0;
  const combined = !landedFails && !aloneFails;
  const other = r.only ? named(met[0]) : 'the landed code';
  const headline = conflict ? `${named(change)} conflicted with ${other} in ${t(v.conflicts.slice(0, 3).join(', '))}${v.conflicts.length > 3 ? ` and ${v.conflicts.length - 3} more files` : ''}`
    : landedFails ? `${named(change)} was blocked because the landed code already failed without it`
      : aloneFails ? `${named(change)} failed its tests by itself`
        : `${named(change)} broke when combined with ${other}`;
  const outcome = fix ? ` ${t(fix.agent)} handed in ${named(fix)}, which passed and landed on ${when(fix.at)}.` : change.state === 'canceled' ? ' It was canceled and did not land.' : ' It has not landed.';

  const card = (label: string, s: Side, more = '') => `<div class="side${more}" data-by="${s.provider}"><small>${label}</small><strong>${named(s)}</strong>${who(s)}</div>`;
  const tagged = conflict ? v.conflicts : own.map(testName);
  const story = !combined ? '' : `<div class="story">
${r.only ? card('Landed first', met[0]) : `<div class="side"><small>Already there</small><strong>The landed code</strong><span class="who">${met.length ? `with ${met.map((s) => `#${s.id}`).join(', ')}` : ''}</span></div>`}
<div class="wire"><div class="tag"><b>${conflict ? 'Conflicts' : !tagged.length ? 'Breaks together' : `Together, ${tagged.length === 1 ? 'this test fails' : 'these tests fail'}`}</b>${tagged.length ? `<span>${t(tagged[0], 120)}${tagged.length > 1 ? ` and ${tagged.length - 1} more` : ''}</span>` : ''}</div></div>
${card('Blocked', change)}
${fix ? `<div class="link"></div>${card(`Fixed and landed as ${short(fix.commit)}`, fix, ' fixed')}` : ''}
</div>`;

  const contract = (c: Report['relies'][number]) => {
    const HOW = { added: 'is new', removed: 'was removed', signature: 'has a new signature', doc: 'has a new description', body: 'works differently inside' };
    return `<h3><code>${t(c.name)}</code> ${HOW[c.change]} <span class="note">${t(c.file)}:${c.line}</span></h3>${c.change === 'body' ? '' : `${c.before ? `<pre class="was"><span class="label">Before</span>${t(c.before, 1200)}</pre>` : ''}${c.after ? `<pre class="now"><span class="label">After</span>${t(c.after, 1200)}</pre>` : ''}`}`;
  };
  const relied = r.relies.slice(0, 8);
  const theirs = met.map((s) => `<div class="turn"><h3>Landed meanwhile: ${named(s)}</h3>${who(s)}<p class="note">Landed ${when(s.at)} as <code>${short(s.commit)}</code>.</p>${relied.filter((c) => c.by === s.id).map(contract).join('')}</div>`).join('');
  const rest = relied.filter((c) => !met.some((s) => s.id === c.by)).map(contract).join('');
  const inCode = r.uses.filter((a) => a.kind !== 'test');
  const uses = inCode.length ? `<p>The blocked change uses it in ${inCode.slice(0, 8).map((a) => `<code>${t(a.name)}</code> (${t(a.file)}:${a.usedAt ?? a.line})`).join(', ')}.</p>` : '';

  const said = r.stated.map((a) => `<div class="turn"><p>${t(a.by)} wrote one small test to say what its code needs from <code>${t(a.name)}</code>, which ${t(a.of)} was changing.${a.verdict ? ` <strong>${t(a.verdict)}.</strong>` : ''}</p>
<pre class="out"><span class="label">${t(a.path)}</span>${t(a.test)}</pre>${a.report ? `<pre class="out"><span class="label">Its last failure, with <code>${t(a.command)}</code></span>${t(a.report)}</pre>` : ''}</div>`).join('');

  const broke = own.length ? own.slice(0, MAX_FAILURES).map((f) => `<h3><span class="failed">${t(testName(f), MAX_LINE)}</span> <span class="note">${t(f.name.slice(testName(f).length).replace(/^ \(|\)$/g, ''), MAX_LINE)}</span></h3><pre class="out">${t(dedent(f.error), 2500)}</pre>`).join('')
    + (own.length > MAX_FAILURES ? `<p class="note">${own.length - MAX_FAILURES} more tests fail: ${t(own.slice(MAX_FAILURES, 35).map(testName).join(', '))}</p>` : '')
    : v.together?.output ? `<pre class="out"><span class="label">The end of the output</span>${escape(hide(v.together.output, secret).slice(-MAX_TEXT))}</pre>` : '';
  const ran = ([['This change and the landed code together', v.together], ['This change by itself', v.alone], ['The landed code by itself', v.before]] as const).filter(([, run]) => run);
  const table = ran.length ? `<table><thead><tr class="head"><th>What ran</th><th>Result</th><th>Command</th></tr></thead><tbody>${ran.map(([label, run]) => `<tr><td>${label}</td><td class="${run!.code === 0 ? 'passed' : 'failed'}">${run!.code === 0 ? 'Passed' : 'Failed'}, ${run!.code === null ? 'stopped before it ended' : `exit code ${run!.code}`}</td><td><code>${t(run!.command, 600)}</code></td></tr>`).join('')}</tbody></table>` : '';

  const commits = [v.target && `landed code <code>${short(v.target)}</code>`, `the blocked change <code>${short(change.head)}</code>`, v.merged && `the two merged <code>${short(v.merged)}</code>`, fix && `the fix <code>${short(fix.head)}</code>, landed as <code>${short(fix.commit)}</code>`].filter(Boolean).join(', ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<title>Orvyn report: change #${change.id}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="brand">${EMBLEM}orvyn<span>Blocked merge report</span></div>
<h1>${headline}</h1>
<p class="when">Blocked ${when(change.at)}. Orvyn’s verdict: <q>${t(change.detail, MAX_LINE)}</q>.${outcome}</p>
${r.demo ? '<p class="demo">This is Orvyn’s demo: the agents are recorded, the merging and testing are real.</p>' : ''}
${story}
<section><h2>What each side changed</h2>
<div class="turn"><h3>The blocked change: ${named(change)}</h3>${who(change)}${diff(change.diff)}</div>
${theirs}
${rest || uses ? `<div class="turn">${rest}${uses}<p class="note">What uses what is read from the code graph. It is a prediction and can miss things.</p></div>` : ''}
${conflict ? `<div class="turn"><h3>Git could not merge</h3><p>${v.conflicts.slice(0, 20).map((f) => `<code>${t(f)}</code>`).join(', ')}</p>${r.landedDiff ? `<p class="note">What landed in ${v.conflicts.length === 1 ? 'this file' : 'these files'}:</p>${diff(r.landedDiff)}` : ''}</div>` : ''}
</section>
${said ? `<section><h2>What one side said it needed</h2>${said}</section>` : ''}
${broke || table ? `<section><h2>${own.length === 1 ? 'The failing test' : 'The failing tests'}</h2>${broke}${before.size ? `<p class="note">Failures that the landed code has without this change are left out.</p>` : ''}${v.early ? '<p class="note">Only the tests that the change affects ran. The full check had not run on it.</p>' : ''}${table}</section>` : ''}
${fix ? `<section><h2>The fix</h2><p>${named(fix)} by ${t(fix.agent)} passed and landed. These are the agent’s own edits since the blocked version${conflict ? ', shown against Git’s merge of both sides with its conflict markers' : ', without the landed code that was merged in'}.</p>${diff(fix.diff) || '<p class="note">The agent changed no line of its own.</p>'}</section>` : ''}
<footer><p>Made by Orvyn from stored results on ${when(r.made)}. Commits: ${commits}.</p><p>The test results are from runs of the commands shown.${relied.length || inCode.length ? ' Which code relies on what is a prediction.' : ''} Orvyn takes keys and folders of the computer out of this page. Read it before you share it.</p></footer>
</main>
</body>
</html>
`;
}

export function reportRoutes({ db, engine, home }: { db: DatabaseSync; engine: Engine; home: string }): Route {
  return async (method, [area, id, action]) => {
    if (method !== 'GET' || area !== 'changes' || action !== 'report' || !/^\d+$/.test(id ?? '')) return;
    const n = Number(id), report = await gather({ db, engine }, n);
    const worktrees = join(home, 'worktrees');
    const secrets = secretVars().map((name) => process.env[name]!).filter((value) => value.length >= 8);
    return new Download(`orvyn-report-${n}.html`, page(report, { roots: [engine.project()!.path, home, ...engine.agents().flatMap((a) => a.worktree ?? [])], worktrees, home: homedir(), secrets }));
  };
}
