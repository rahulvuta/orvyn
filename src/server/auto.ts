import type { DatabaseSync } from 'node:sqlite';
import { NAMES, type Limits, type ModelRule, type Provider, type ProviderInfo, type Role } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import { UserError } from './engine.ts';
import type { Route } from './http.ts';
import { readLimits } from './usage.ts';

/** How long a choice waits for plan limits, how old they may be, and how long it waits for a provider to say it is ready. */
const PATIENCE = 2000, FRESH = 120_000, CHECK = 10_000;
/** What unknown limits count as: a provider with less than this left loses to one that did not say. */
const UNKNOWN = 20;

/** `rule` is true when the user's own rule decided. */
export type Choice = { provider: Provider; model: string; reason: string; rule: boolean };
type Size = 'small' | 'default' | 'large';
type Asked = { /** Everything known about the task. */ task: string; /** The part a rule is matched with, if that is less. */ about?: string; role?: Pick<Role, 'id' | 'name'> };

/** Model families by size, in ids and names. A model that is in neither list is only used as its provider's default, or if you name it.
 *  Fable is left out on purpose: it uses up a plan fastest, and a guess should not decide that. */
const SIZES = { small: /\b(haiku|luna|mini|nano)\b/i, large: /\b(opus|astra)\b/i };
const HARD = /\b(refactor(?:s|ed|ing)?|migrat(?:e|es|ed|ing|ions?)|(?:re)?design|rewrite|architecture|concurren(?:t|cy)|race|deadlocks?|security)\b/gi;
const EASY = /\b(renam(?:e|es|ing)|typos?|docs|documentation|readme|wording|spelling|changelog)\b/gi;
const HARD_ROLES = ['architect', 'project-manager', 'feature-lead', 'security-reviewer'], EASY_ROLES = ['documentation-manager'];

/** A guess from the words, the length and the files of the task. The reason says what it saw. */
export function difficulty({ task, role }: Asked): { size: Size; why: string } {
  const found = (words: RegExp) => [...new Set((task.match(words) ?? []).map((w) => w.toLowerCase()))].slice(0, 3).map((w) => `“${w}”`);
  const files = new Set(task.match(/[\w@./-]*[\w-]{2,}\.[a-z][a-z0-9]{0,4}\b/g)).size, length = task.trim().split(/\s+/).length;
  const by = (roles: string[]) => (role && roles.includes(role.id) ? [`the role ${role.name}`] : []);
  const hard = [...found(HARD), ...by(HARD_ROLES), ...(files > 3 ? [`${files} files`] : []), ...(length > 250 ? ['a long description'] : [])];
  const easy = [...found(EASY), ...by(EASY_ROLES)];
  if (hard.length && easy.length) return { size: 'default', why: `Signs of both hard and easy work (${[...hard, ...easy].join(', ')})` };
  if (hard.length) return { size: 'large', why: `Looks hard (${hard.join(', ')})` };
  if (easy.length && length <= 60) return { size: 'small', why: `Looks easy (${easy.join(', ')})` };
  return { size: 'default', why: 'Looks neither easy nor hard' };
}

/** Whole words only: a rule for "test" does not match "latest" or "tests". */
const mentions = (text: string, words: string) => terms(words).find((w) => new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}_])`, 'iu').test(text));
const terms = (words: string) => words.split(',').map((w) => w.trim()).filter(Boolean);

/** Percent of the plan left in the tightest window that counts for this model. Null when nobody said. */
function left(limits: Limits | undefined, model: { id: string; label: string }) {
  const used = (limits?.limits ?? []).filter(({ name, used }) => {
    // A window is named by its length. Any other part is the model it is for, or Codex's name for its main limit.
    const scope = name.split(', ').filter((part) => !/^(\d+ (hours|days|minutes)|Window of unknown length)$/.test(part)).join(' ').toLowerCase();
    return used !== null && (!scope || scope === 'codex' || `${model.id} ${model.label}`.toLowerCase().includes(scope));
  }).map((l) => l.used!);
  return used.length ? Math.max(0, Math.round(100 - Math.max(...used))) : null;
}

/** Your rules, then how hard the task looks, then whose plan has more left. `providers` are the ones it may use, and a tie goes to the first. */
export function choose(o: Asked & { rules: ModelRule[]; providers: ProviderInfo[]; limits: Partial<Record<Provider, Limits>> }): Choice {
  const ready = o.providers.filter((p) => !p.problem && p.models.length);
  const missing = o.providers.filter((p) => !ready.includes(p)).map((p) => `${NAMES[p.provider]} is not ready: ${p.problem ?? 'it offers no model.'}`);
  if (!ready.length) throw new UserError(missing.join(' '));
  const notes: string[] = [];
  for (const rule of o.rules) {
    const word = mentions(o.about ?? o.task, rule.words);
    if (!word) continue;
    const info = o.providers.find((p) => p.provider === rule.provider), model = ready.find((p) => p === info)?.models.find((m) => m.id === rule.model);
    if (model) return { provider: rule.provider, model: model.id, reason: [...notes, `Your rule for “${word}” says ${NAMES[rule.provider]}, ${model.label}.`].join(' '), rule: true };
    notes.push(`Skipped your rule for “${word}”: ${!info ? `it names ${NAMES[rule.provider]}, but this has to be ${NAMES[o.providers[0].provider]}` : ready.includes(info) ? `${NAMES[rule.provider]} does not offer ${rule.model} now` : `${NAMES[rule.provider]} is not ready`}.`);
  }
  const { size, why } = difficulty(o);
  const options = ready.map(({ provider, models }) => {
    const sized = size === 'default' ? undefined : models.find((m) => SIZES[size].test(`${m.id} ${m.label}`));
    const model = sized ?? models[0];
    return { provider, model, sized, only: models.length === 1, left: left(o.limits[provider], model) };
  });
  const best = options.reduce((a, b) => ((b.left ?? UNKNOWN) > (a.left ?? UNKNOWN) ? b : a));
  const name = NAMES[best.provider];
  const what = best.only ? `${name} offers only ${best.model.label}` : best.sized ? `so ${name}’s ${best.model.label}` : `so ${name}’s default model${size === 'default' ? '' : ` (it lists no ${size} one Orvyn knows)`}`;
  const plan = options.length < 2 ? '' : options.every((x) => x.left === null) ? 'Neither provider said how much of its plan is left.'
    : `Plan left: ${options.map((x) => `${NAMES[x.provider]} ${x.left === null ? 'did not say' : `${x.left}%`}`).join(', ')}.`;
  return { provider: best.provider, model: best.model.id, reason: [...notes, `${why}, ${what}.`, plan, ...missing].filter(Boolean).join(' '), rule: false };
}

const within = <T, U>(p: Promise<T>, ms: number, otherwise: U) => {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<U>((ok) => { timer = setTimeout(ok, ms, otherwise); })]).finally(() => clearTimeout(timer));
};

/** Chooses a provider and model for work that was left to Orvyn, and keeps the user's rules for it. */
export class Auto {
  private db: DatabaseSync;
  private adapters: Record<Provider, Adapter>;

  constructor(o: { db: DatabaseSync; adapters: Record<Provider, Adapter> }) {
    this.db = o.db; this.adapters = o.adapters;
    this.db.exec('CREATE TABLE IF NOT EXISTS model_rules (id INTEGER PRIMARY KEY, words TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL)');
  }

  rules(): ModelRule[] { return this.db.prepare('SELECT words, provider, model FROM model_rules ORDER BY id').all().map((r) => ({ ...r }) as ModelRule); }

  /** `only` leaves just the model open. `first` wins a tie. */
  async pick({ only, first = 'claude', check = (p) => this.adapters[p].check(), ...asked }: Asked & { only?: Provider | null; first?: Provider; check?(p: Provider): Promise<ProviderInfo> }): Promise<Choice> {
    const order: Provider[] = only ? [only] : first === 'claude' ? ['claude', 'codex'] : ['codex', 'claude'];
    const providers = await Promise.all(order.map((p) => within(check(p), CHECK, { provider: p, version: '', models: [], problem: 'It did not answer in time.' })));
    const o = { ...asked, rules: this.rules(), providers };
    const quick = choose({ ...o, limits: {} });
    if (quick.rule || providers.filter((p) => !p.problem && p.models.length).length < 2) return quick; // limits would change nothing
    const [a, b] = await Promise.all(order.map((p) => within(readLimits(this.adapters[p], FRESH).catch(() => undefined), PATIENCE, undefined)));
    return choose({ ...o, limits: { [order[0]]: a, [order[1]]: b } });
  }

  routes: Route = async (method, [area], { rules }) => {
    if (area !== 'model-rules') return;
    if (method === 'POST') {
      if (!Array.isArray(rules) || rules.length > 20) throw new UserError('Keep it to 20 rules.');
      for (const r of rules) {
        if (typeof r?.words !== 'string' || !terms(r.words).length || r.words.length > 200) throw new UserError('Say which words a rule is for, in up to 200 characters.');
        if (r.provider !== 'claude' && r.provider !== 'codex' || typeof r.model !== 'string' || !r.model || r.model === 'auto' || r.model.length > 200) throw new UserError('Choose a model for each rule.');
      }
      this.db.exec('BEGIN');
      try {
        this.db.exec('DELETE FROM model_rules');
        for (const r of rules) this.db.prepare('INSERT INTO model_rules (words, provider, model) VALUES (?, ?, ?)').run(r.words.trim(), r.provider, r.model);
        this.db.exec('COMMIT');
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    } else if (method !== 'GET') return;
    return { rules: this.rules() };
  };
}
