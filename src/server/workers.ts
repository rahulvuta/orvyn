import { Worker } from 'node:worker_threads';

export type Job = { done: Promise<void>; stop(): Promise<void> };

/** Runs a file beside the service. It must post 'loaded' first, once its imports are in. */
export function startJob<T>(file: URL, workerData: unknown, onMessage: (m: T) => void): Job {
  const worker = new Worker(file, { workerData });
  let ready!: () => void;
  const loaded = new Promise<void>((ok) => { ready = ok; });
  const done = new Promise<void>((ok, fail) => {
    worker.on('message', (m) => (m === 'loaded' ? ready() : onMessage(m)));
    worker.on('error', fail);
    worker.on('exit', (code) => { ready(); if (code === 0) ok(); else fail(new Error('Reading the code was stopped.')); });
  });
  // Node 26.0 aborts the whole service if a worker is stopped while it still loads a CommonJS library such as TypeScript.
  return { done, stop: async () => { await loaded; await worker.terminate(); } };
}

/** Has impact.ts work something out beside the service. */
export function askPredictor(ask: 'predict' | 'uses' | 'collide', input: object) {
  let answer: unknown;
  const job = startJob<unknown>(new URL('./predictor.ts', import.meta.url), { ...input, ask }, (m) => { answer = m; });
  return { job, answer: job.done.then(() => answer) };
}
