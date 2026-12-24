export type Product = { id: string; name: string; /** In whole cents. */ price: number };

export const products: Product[] = [
  { id: 'mug', name: 'Mug', price: 1250 },
  { id: 'tee', name: 'T-shirt', price: 2000 },
  { id: 'lamp', name: 'Desk lamp', price: 4899 },
];

export function findProduct(id: string): Product {
  const product = products.find((p) => p.id === id);
  if (!product) throw new Error(`Unknown product: ${id}`);
  return product;
}
