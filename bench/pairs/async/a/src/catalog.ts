export type Product = { id: string; name: string; price: number };

export const products: Product[] = [
  { id: 'mug', name: 'Mug', price: 12.5 },
  { id: 'tee', name: 'T-shirt', price: 20 },
  { id: 'lamp', name: 'Desk lamp', price: 48.99 },
];

export async function findProduct(id: string): Promise<Product> {
  const product = products.find((p) => p.id === id);
  if (!product) throw new Error(`Unknown product: ${id}`);
  return product;
}
