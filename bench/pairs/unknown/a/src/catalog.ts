export type Product = { id: string; name: string; price: number };

export const products: Product[] = [
  { id: 'mug', name: 'Mug', price: 12.5 },
  { id: 'tee', name: 'T-shirt', price: 20 },
  { id: 'lamp', name: 'Desk lamp', price: 48.99 },
];

/** Undefined if the shop no longer has it. */
export function findProduct(id: string): Product | undefined {
  return products.find((p) => p.id === id);
}
