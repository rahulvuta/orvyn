import { parentPort, workerData } from 'node:worker_threads';
import { readCoverage } from './coverage.ts';

// Runs as a worker: one process can write megabytes, and a check starts many.
parentPort!.postMessage('loaded');
parentPort!.postMessage(readCoverage(workerData));
