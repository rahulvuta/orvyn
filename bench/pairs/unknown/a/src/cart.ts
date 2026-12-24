import { findProduct } from './catalog.ts';

export type Line = { productId: string; quantity: number };

/** The price of everything in the cart that the shop still has. */
export function cartTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + (findProduct(line.productId)?.price ?? 0) * line.quantity, 0);
}
