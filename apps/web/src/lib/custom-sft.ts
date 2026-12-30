/**
 * Custom SFT (owner, 2026-12-30): the SFT of the whole line is typed, and the width and height
 * follow it in the same shape. Only the size is saved, so the server's rule stays the one rule.
 */

/** SFT of a line to two decimals: the same rule as the server's utils/line-money.ts. */
export const lineSft = (width: number, height: number, qty: number) => Number((((width * height) / 144) * qty).toFixed(2));

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The size, in inches to two decimals, whose SFT comes to `total`. Keeps the shape of `from`; with
 * no size to start from it is a square. A two-decimal size often misses the figure by a
 * hundredth, so sizes up to 1% either side are tried and the closest one that is exact is taken.
 * Null when there is nothing to work from.
 */
export function sizeForSft(total: number, qty: number, from: { width: number; height: number }): { width: number; height: number } | null {
  if (!(total > 0) || !(qty > 0)) return null;
  const area = (total * 144) / qty;
  const shape = from.width > 0 && from.height > 0 ? from.width / from.height : 1;
  const ideal = r2(Math.sqrt(area * shape));
  const steps = Math.max(10, Math.round(ideal));
  let best: { width: number; height: number } | null = null;
  let bestMiss = Infinity;
  for (let i = 0; i <= steps * 2; i++) {
    // 0, +1, -1, +2, -2 hundredths of an inch: the nearest shape first.
    const width = r2(ideal + (i % 2 ? (i + 1) / 2 : -i / 2) / 100);
    if (width <= 0) continue;
    const height = r2(area / width);
    if (height <= 0) continue;
    const miss = Math.abs(lineSft(width, height, qty) - total);
    if (miss < bestMiss) {
      best = { width, height };
      bestMiss = miss;
    }
    if (miss < 0.001) break;
  }
  return best;
}
