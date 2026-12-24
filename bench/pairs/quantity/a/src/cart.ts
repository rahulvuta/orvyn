import { findProduct } from './catalog.ts';

export type Line = { productId: string; quantity: number };

/** The price of everything in the cart. */
export function cartTotal(lines: Line[]): number {
  for (const { quantity } of lines) if (!Number.isInteger(quantity) || quantity < 1) throw new Error(`Invalid quantity: ${quantity}`);
  return lines.reduce((sum, line) => sum + findProduct(line.productId).price * line.quantity, 0);
}
