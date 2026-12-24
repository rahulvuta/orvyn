import { cartTotal, type Line } from './cart.ts';
import { findProduct } from './catalog.ts';

export function invoice(lines: Line[]): string {
  const rows = lines.flatMap((l) => {
    const product = findProduct(l.productId);
    return product ? [`${l.quantity} x ${product.name}`] : [];
  });
  return [...rows, `Total: $${cartTotal(lines).toFixed(2)}`].join('\n');
}
