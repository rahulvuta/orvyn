import { findProduct } from './catalog.ts';

export type Line = { productId: string; quantity: number };

/** The price of everything in the cart, in whole cents. */
export function cartTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + Math.round(findProduct(line.productId).price * 100) * line.quantity, 0);
}
