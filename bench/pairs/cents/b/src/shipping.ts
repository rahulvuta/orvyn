import { cartTotal, type Line } from './cart.ts';

export function shippingCost(lines: Line[]): number {
  return cartTotal(lines) >= 50 ? 0 : 5;
}
