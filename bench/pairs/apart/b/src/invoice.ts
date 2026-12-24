import { cartTotal, type Line } from './cart.ts';
import { findProduct } from './catalog.ts';

export function invoice(lines: Line[]): string {
  const rows = lines.map((l) => `${l.quantity} x ${findProduct(l.productId).name}`);
  return [...rows, `Total: $${cartTotal(lines).toFixed(2)}`, 'Thank you!'].join('\n');
}
