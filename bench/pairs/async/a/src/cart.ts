import { findProduct } from './catalog.ts';

export type Line = { productId: string; quantity: number };

/** The price of everything in the cart. */
export async function cartTotal(lines: Line[]): Promise<number> {
  let sum = 0;
  for (const line of lines) sum += (await findProduct(line.productId)).price * line.quantity;
  return sum;
}
