import { findProduct } from './catalog.ts';

export type Line = { productId: string; quantity: number };

/** The price of everything in the cart, in dollars. */
export function cartTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + findProduct(line.productId).price * line.quantity, 0) / 100;
}
