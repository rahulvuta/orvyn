import { findProduct } from './catalog.ts';

export function wishlist(ids: string[]): string[] {
  return ids.map((id) => {
    const product = findProduct(id);
    if (!product) throw new Error(`Unknown product: ${id}`);
    return product.name;
  });
}
