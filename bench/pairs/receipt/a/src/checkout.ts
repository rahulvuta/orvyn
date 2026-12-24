import { cartTotal, type Line } from './cart.ts';

export type Receipt = { charged: { amount: number; currency: string }; items: number };

export function checkout(lines: Line[]): Receipt {
  if (!lines.length) throw new Error('The cart is empty');
  return { charged: { amount: cartTotal(lines), currency: 'USD' }, items: lines.reduce((n, l) => n + l.quantity, 0) };
}
