/**
 * Sums typed in a rate box, such as 12*1.18, (40+25)/2 or 100+18% (owner, 2026-12-29).
 * Worked out by hand here, never run as code.
 */

/** What a rate box may hold while it is typed: figures, brackets and the signs of a sum. */
export const sumText = (raw: string) => raw.replace(/[×xX]/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-").replace(/[^\d.+\-*/()% ]/g, "");

/** Whether it holds a sum, not a plain figure. */
export const isSum = (text: string) => /[+\-*/()%]/.test(text);

/** Only digits and one decimal point, with two places: every rate is kept in paise. */
export function plainFigure(raw: string): string {
  const [whole = "", ...rest] = raw.replace(/[^\d.]/g, "").split(".");
  return rest.length ? `${whole}.${rest.join("").slice(0, 2)}` : whole;
}

/** The answer, or null while the sum is unfinished, wrong or below zero. */
export function sumOf(text: string): number | null {
  const parts = text.match(/\d+\.?\d*|\.\d+|[+\-*/()%]|\S/g) ?? [];
  let at = 0;
  let bad = false;
  const fail = () => {
    bad = true;
    return 0;
  };
  /** A figure or a bracket. `percent` says it ended in %. */
  const value = (): { n: number; percent: boolean } => {
    const p = parts[at++];
    let n: number;
    if (p === "(") {
      n = total();
      if (parts[at++] !== ")") fail();
    } else n = p && /\d/.test(p) ? Number(p) : fail();
    if (parts[at] !== "%") return { n, percent: false };
    at++;
    return { n: n / 100, percent: true };
  };
  const product = () => {
    let { n, percent } = value();
    while (parts[at] === "*" || parts[at] === "/") {
      const times = parts[at++] === "*";
      const by = value().n;
      n = times ? n * by : n / by;
      percent = false;
    }
    return { n, percent };
  };
  /** 100+18% adds 18% of the 100, as on a calculator. */
  const total = (): number => {
    let n = product().n;
    while (parts[at] === "+" || parts[at] === "-") {
      const sign = parts[at++] === "+" ? 1 : -1;
      const next = product();
      n += sign * (next.percent ? n * next.n : next.n);
    }
    return n;
  };
  const n = total();
  if (bad || at !== parts.length || !Number.isFinite(n) || n < 0) return null;
  // Through 9 places first, so 1.005 and the like do not round down.
  return Math.round(Number((n * 100).toFixed(7))) / 100;
}
