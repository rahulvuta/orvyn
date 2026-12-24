import { findProduct } from './catalog.ts';

export function wishlist(ids: string[]): string[] {
  return ids.map((id) => findProduct(id).name);
}
