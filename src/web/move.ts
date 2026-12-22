type Placed = { id: string; position: { x: number; y: number } };

/** Arrow keys go to the nearest card in that direction. */
export function nearest(nodes: Placed[], here: Placed, key: string): string | undefined {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!way) return;
  return nodes.map((n) => {
    const dx = n.position.x - here.position.x, dy = n.position.y - here.position.y;
    const forward = dx * way[0] + dy * way[1], side = Math.abs(dx * way[1]) + Math.abs(dy * way[0]);
    return { id: n.id, forward, cost: forward + side * 2 };
  }).filter((n) => n.forward > 0).sort((a, b) => a.cost - b.cost)[0]?.id;
}

type Box = { x: number; y: number; width: number; height: number };
/** The first place in rows of three, from `top` down and `left` on, where a card covers none of the others. */
export function freePlace(taken: Box[], top: number, { width, height }: { width: number; height: number }, left = 0) {
  for (let n = 0; ; n++) {
    const x = left + (n % 3) * 380, y = top + Math.floor(n / 3) * 170;
    if (!taken.some((t) => x < t.x + t.width && t.x < x + width && y < t.y + t.height && t.y < y + height)) return { x, y };
  }
}
