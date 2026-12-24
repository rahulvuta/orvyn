import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changeWorktrees, runChecked } from '../src/server/worktrees.ts';
import type { CheckResult } from '../src/shared/types.ts';

/** Two tasks for two agents at the same time. `clash`: each is right alone, and together they are wrong although Git merges them. */
export type Pair = { id: string; clash: boolean; a: string; b: string };
export const pairs: Pair[] = [
  { id: 'cents', clash: true, a: 'Make cartTotal() return whole cents instead of dollars. checkout() then charges in cents too. Invoices still print dollars.',
    b: 'Add shippingCost(lines) in a new file src/shipping.ts. Shipping costs $5, and is free if the cart comes to $50 or more. Use cartTotal().' },
  { id: 'unknown', clash: true, a: 'Products get removed from the catalog while they are still in carts. Make findProduct() return undefined for an unknown id instead of throwing, and let cartTotal() and invoice() leave out such lines.',
    b: 'Add wishlist(ids) in a new file src/wishlist.ts. It returns the names of these products and uses findProduct(). If an id is unknown it must throw an error whose message holds that id.' },
  { id: 'rename', clash: true, a: 'Rename the field productId of a cart line to sku everywhere. Nothing should use the old name any more.',
    b: "Add giftNote(lines) in a new file src/gift.ts. It returns one line of text that lists what is in the cart, like '2 x Mug, 1 x T-shirt'." },
  { id: 'prices', clash: true, a: 'Keep the prices in the catalog as whole cents, so 1250 instead of 12.5. Everything else keeps returning and printing dollars as it does now.',
    b: 'Add affordable(dollars) in a new file src/budget.ts. It returns the names of the products that cost at most that much, in the order of the catalog.' },
  { id: 'async', clash: true, a: 'Prices will soon come from a server. Make findProduct() async, and with it cartTotal(), checkout() and invoice(). They all return promises then.',
    b: 'Add savings(before, after) in a new file src/savings.ts. It takes two carts and says how many dollars cheaper the second one is, using cartTotal().' },
  { id: 'receipt', clash: true, a: "We will sell in other currencies. In the receipt from checkout(), make charged an object { amount, currency } instead of a number. The currency is 'USD' for now.",
    b: 'Add points(receipt) in a new file src/points.ts. It takes the receipt from checkout() and returns one loyalty point for each whole dollar charged.' },
  { id: 'quantity', clash: false, a: 'Make cartTotal() throw an error if a quantity is not a whole number of at least 1.',
    b: 'Add averagePrice(lines) in a new file src/average.ts. It returns the average price per item in the cart, counting quantities, and 0 for an empty cart. Use cartTotal().' },
  { id: 'apart', clash: false, a: 'Add search(text) to src/catalog.ts. It returns the products whose name contains the text, ignoring upper and lower case.',
    b: "Let invoice() end with one more line that says 'Thank you!'." },
];

const FILES = join(import.meta.dirname, 'pairs');
export const CHECK = 'npm test';
/** A fresh shop in a folder of its own. The agents get no more than this and their task. */
export function prepare() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-pair-'))), repo = join(root, 'shop');
  execFileSync(join(import.meta.dirname, '../demo/new-shop.sh'), [repo], { stdio: 'pipe' });
  return { root, repo };
}

/** Puts our own solution of one side into a folder, or with `both` what the two need to work together. */
export function solve(id: string, side: 'a' | 'b' | 'both', place: string) {
  if (existsSync(join(FILES, id, side))) cpSync(join(FILES, id, side), place, { recursive: true });
}

/** Runs commands on a clean copy of a commit, as a test server does. */
export async function runOn(repo: string, commit: string, prepare: (place: string) => string[]) {
  const place = join(mkdtempSync(join(tmpdir(), 'orvyn-judge-')), 'shop'), never = new AbortController().signal;
  await changeWorktrees(repo, ['add', '-q', '--detach', place, commit]);
  try {
    const results: CheckResult[] = [];
    for (const command of prepare(place)) results.push(await runChecked(place, '', command, never));
    return results;
  } finally { await changeWorktrees(repo, ['remove', '--force', place]); rmSync(dirname(place), { recursive: true, force: true }); }
}

/** Whether the tests that the code has itself pass. */
export const ownTests = async (repo: string, commit: string) => (await runOn(repo, commit, () => [CHECK]))[0].code === 0;

/** Whether the tests for these sides pass, which the agents never saw. */
export async function hiddenTests(repo: string, commit: string, id: string, sides: ('a' | 'b')[]) {
  // `both.test.ts` stands in for the test of b if its code has to be called in another way next to a.
  const changed = join(FILES, id, 'both.test.ts');
  const [result] = await runOn(repo, commit, (place) => {
    const files = sides.map((s, i) => { copyFileSync(s === 'b' && sides.length === 2 && existsSync(changed) ? changed : join(FILES, id, `${s}.test.ts`), join(place, `test/hidden${i}.test.ts`)); return `test/hidden${i}.test.ts`; });
    return [`node --test ${files.join(' ')}`];
  });
  return result.code === 0;
}
