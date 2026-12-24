import { findProduct } from './catalog.ts';

export type Line = { sku: string; quantity: number };

/** The price of everything in the cart. */
export function cartTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + findProduct(line.sku).price * line.quantity, 0);
}
