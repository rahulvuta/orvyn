import { cartTotal, type Line } from './cart.ts';

export function savings(before: Line[], after: Line[]): number {
  return cartTotal(before) - cartTotal(after);
}
