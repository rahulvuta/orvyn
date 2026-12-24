import { products } from './catalog.ts';

export function affordable(dollars: number): string[] {
  return products.filter((p) => p.price / 100 <= dollars).map((p) => p.name);
}
