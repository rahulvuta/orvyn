import type { Line } from './cart.ts';
import { findProduct } from './catalog.ts';

export function giftNote(lines: Line[]): string {
  return lines.map((l) => `${l.quantity} x ${findProduct(l.productId).name}`).join(', ');
}
