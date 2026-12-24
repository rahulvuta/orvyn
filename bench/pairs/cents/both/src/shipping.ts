import { cartTotal, type Line } from './cart.ts';

export function shippingCost(lines: Line[]): number {
  return cartTotal(lines) >= 5000 ? 0 : 500;
}
