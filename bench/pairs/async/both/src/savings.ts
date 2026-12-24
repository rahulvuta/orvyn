import { cartTotal, type Line } from './cart.ts';

export async function savings(before: Line[], after: Line[]): Promise<number> {
  return await cartTotal(before) - await cartTotal(after);
}
