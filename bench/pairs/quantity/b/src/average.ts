import { cartTotal, type Line } from './cart.ts';

export function averagePrice(lines: Line[]): number {
  const items = lines.reduce((n, l) => n + l.quantity, 0);
  return items ? cartTotal(lines) / items : 0;
}
