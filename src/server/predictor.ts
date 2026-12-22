import { parentPort, workerData } from 'node:worker_threads';
import { collide, predict, uses } from './impact.ts';

// Runs as a worker, so reading the code never holds up the service.
parentPort!.postMessage('loaded');
parentPort!.postMessage({ predict, uses, collide }[workerData.ask as 'predict' | 'uses' | 'collide'](workerData));
