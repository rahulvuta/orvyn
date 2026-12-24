import { cartTotal, type Line } from './cart.ts';

export type Receipt = { charged: number; items: number };

export async function checkout(lines: Line[]): Promise<Receipt> {
  if (!lines.length) throw new Error('The cart is empty');
  return { charged: await cartTotal(lines), items: lines.reduce((n, l) => n + l.quantity, 0) };
}
