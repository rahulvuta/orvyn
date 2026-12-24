import type { Receipt } from './checkout.ts';

export function points(receipt: Receipt): number {
  return Math.floor(receipt.charged.amount);
}
