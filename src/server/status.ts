import type { Status } from '../shared/types.ts';

const next: Record<Status, Status[]> = {
  // Waiting: a token budget is used up.
  queued: ['running', 'waiting', 'failed', 'canceled', 'disconnected'],
  running: ['waiting', 'completed', 'failed', 'canceled', 'disconnected'],
  // Waiting again: an interrupt turns an open request into waiting for your next message.
  waiting: ['queued', 'running', 'waiting', 'completed', 'failed', 'canceled', 'disconnected'],
  // An idle agent can turn out to be waiting for an answer, or to have stopped short.
  completed: ['queued', 'canceled', 'waiting', 'blocked'],
  blocked: ['queued', 'canceled', 'completed'],
  failed: ['queued', 'canceled'],
  disconnected: ['queued', 'canceled'],
  canceled: [],
};

export const canMove = (from: Status, to: Status) => next[from].includes(to);
