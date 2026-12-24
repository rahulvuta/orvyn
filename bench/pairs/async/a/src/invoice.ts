import { cartTotal, type Line } from './cart.ts';
import { findProduct } from './catalog.ts';

export async function invoice(lines: Line[]): Promise<string> {
  const rows = await Promise.all(lines.map(async (l) => `${l.quantity} x ${(await findProduct(l.productId)).name}`));
  return [...rows, `Total: $${(await cartTotal(lines)).toFixed(2)}`].join('\n');
}
