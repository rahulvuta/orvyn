import type { Status } from '../shared/types.ts';

const next: Record<Status, Status[]> = {
  queued: ['running', 'failed', 'canceled', 'disconnected'],
  running: ['waiting', 'completed', 'failed', 'canceled', 'disconnected'],
  // Waiting again: an interrupt turns an open request into waiting for your next message.
  waiting: ['queued', 'running', 'waiting', 'completed', 'failed', 'canceled', 'disconnected'],
  completed: ['queued', 'canceled'],
  failed: ['queued', 'canceled'],
  disconnected: ['queued', 'canceled'],
  canceled: [],
};

export const canMove = (from: Status, to: Status) => next[from].includes(to);
