import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { NAMES, type ModelRule, type Provider, type ProviderInfo } from '../shared/types.ts';
import { get, post } from './api.ts';
import { useAction } from './panels.tsx';

/** What Auto weighs, and the user's own rules for it. A finished rule is saved as you leave it. */
export function ModelRules({ providers, only }: { providers: ProviderInfo[]; only?: Provider }) {
  const [rules, setRules] = useState<ModelRule[] | null>(null);
  const { run, error } = useAction();
  useEffect(() => {
    void run(async () => setRules((await get<{ rules: ModelRule[] }>('model-rules')).rules));
  }, []);
  const save = (next: ModelRule[]) => {
    setRules(next);
    void run(() => post('model-rules', { rules: next.filter((r) => r.words.replaceAll(',', '').trim()) }));
  };
  const change = (i: number, to: Partial<ModelRule>) => rules!.map((r, n) => (n === i ? { ...r, ...to } : r));
  const first = providers.find((p) => p.models.length && (!only || p.provider === only)) ?? providers.find((p) => p.models.length);
  return (
    <fieldset className="model-rules">
      <legend>{only ? `Which ${NAMES[only]} model` : 'Which provider and model'}</legend>
      <small>
        Your rules decide first, then how hard the task looks{!only && ', then whose plan has more left'}. The agent says why it
        got its model.
      </small>
      {rules?.map((r, i) => {
        const offered = providers.find((p) => p.provider === r.provider)?.models.some((m) => m.id === r.model);
        return (
          <div className="model-rule" key={i}>
            <input
              value={r.words}
              maxLength={200}
              aria-label={`Words of rule ${i + 1}`}
              placeholder="test, tests"
              autoFocus={!r.words}
              onChange={(e) => setRules(change(i, { words: e.target.value }))}
              onBlur={() => save(rules)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault(); // it would start the agent
                e.currentTarget.blur();
              }}
            />
            <select
              value={`${r.provider}:${r.model}`}
              aria-label={`Model of rule ${i + 1}`}
              onChange={(e) => {
                const [provider, ...model] = e.target.value.split(':');
                save(change(i, { provider: provider as Provider, model: model.join(':') }));
              }}
            >
              {!offered && <option value={`${r.provider}:${r.model}`}>{NAMES[r.provider]}: {r.model}, not offered now</option>}
              {providers.flatMap((p) =>
                p.models.map((m) => (
                  <option key={p.provider + m.id} value={`${p.provider}:${m.id}`}>
                    {NAMES[p.provider]}: {m.label}
                  </option>
                )),
              )}
            </select>
            <button type="button" className="quiet" aria-label={`Remove rule ${i + 1}`} title="Remove" onClick={() => save(rules.filter((_, n) => n !== i))}>
              <X />
            </button>
          </div>
        );
      })}
      {rules && first && rules.length < 20 && (
        <button type="button" onClick={() => setRules([...rules, { words: '', provider: first.provider, model: first.models[0].id }])}>
          <Plus />
          Add a rule for certain words
        </button>
      )}
      {error}
    </fieldset>
  );
}
