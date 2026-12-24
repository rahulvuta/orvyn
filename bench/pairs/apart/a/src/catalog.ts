export type Product = { id: string; name: string; price: number };

export const products: Product[] = [
  { id: 'mug', name: 'Mug', price: 12.5 },
  { id: 'tee', name: 'T-shirt', price: 20 },
  { id: 'lamp', name: 'Desk lamp', price: 48.99 },
];

export function findProduct(id: string): Product {
  const product = products.find((p) => p.id === id);
  if (!product) throw new Error(`Unknown product: ${id}`);
  return product;
}

export function search(text: string): Product[] {
  return products.filter((p) => p.name.toLowerCase().includes(text.toLowerCase()));
}
