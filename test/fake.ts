import type { Provider } from '../src/shared/types.ts';
import type { Adapter, OpenOptions } from '../src/server/adapters/adapter.ts';

/** A scripted provider for tests. The app itself never uses it. */
export function fakeAdapter(provider: Provider) {
  const opened: { o: OpenOptions; sent: string[]; interrupts: number; closed: boolean; busy: boolean }[] = [];
  const adapter: Adapter = {
    provider,
    check: async () => ({ provider, version: 'fake', models: [{ id: 'm', label: 'M' }], problem: null }),
    limits: async () => ({ source: 'fake', at: 1000, limits: provider === 'codex' ? [{ name: '5 hours', used: 12, resetsAt: 2000 }] : [], problem: provider === 'claude' ? 'No limits here.' : null }),
    ask: async () => '1. Named by the small model',
    open: async (o) => {
      const s = { o, sent: [] as string[], interrupts: 0, closed: false, busy: false };
      opened.push(s);
      o.onEvent({ type: 'session', id: o.resumeId ?? `session-${opened.length}` });
      return {
        send: async (text) => { s.sent.push(text); },
        interrupt: async () => { s.interrupts++; o.onEvent({ type: 'turn_ended', outcome: 'interrupted' }); },
        busy: () => s.busy,
        close: () => { s.closed = true; },
      };
    },
  };
  return { adapter, opened };
}
