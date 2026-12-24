import { products } from './catalog.ts';

export function affordable(dollars: number): string[] {
  return products.filter((p) => p.price <= dollars).map((p) => p.name);
}
