import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";

// On its own, away from parts.tsx: the chart library is large, and the small pieces there are on
// nearly every page, so they would bring it into the first download.

const tooltipStyle = {
  background: "var(--color-card)",
  border: "1px solid var(--color-border)",
  borderRadius: 12,
  fontSize: 12,
};

const shortInr = (v: number) =>
  Math.abs(v) >= 1e7
    ? `₹${(v / 1e7).toFixed(1)}Cr`
    : Math.abs(v) >= 1e5
      ? `₹${(v / 1e5).toFixed(1)}L`
      : Math.abs(v) >= 1e3
        ? `₹${(v / 1e3).toFixed(0)}k`
        : `₹${v}`;

/** Grouped bars over months (or days), one colour per series. */
export function TrendChart({
  data,
  series,
  money = false,
  xKey = "label",
  onPick,
}: {
  data: Record<string, any>[];
  series: { key: string; label: string; color: string }[];
  money?: boolean;
  xKey?: string;
  /** A bar was clicked: its series and its row of `data`. */
  onPick?: (series: string, row: Record<string, any>) => void;
}) {
  return (
    <div>
    <div className="h-64 sm:h-72">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
          <XAxis dataKey={xKey} stroke="var(--color-muted-foreground)" fontSize={11} tickLine={false} />
          <YAxis
            stroke="var(--color-muted-foreground)"
            fontSize={11}
            tickLine={false}
            width={money ? 56 : 36}
            allowDecimals={false}
            tickFormatter={money ? shortInr : undefined}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={{ fill: "var(--color-muted)", opacity: 0.4 }}
            formatter={(v: number, name: string) => [money ? inr(v) : Number(v).toLocaleString("en-IN"), name]}
          />
          {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[6, 6, 0, 0]} isAnimationActive={false} cursor={onPick ? "pointer" : undefined} onClick={onPick && ((bar: { payload?: Record<string, any> }) => bar.payload && onPick(s.key, bar.payload))} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
    {/* The bars as buttons, shown only while the keyboard is on them. */}
    {onPick && (
      <div role="group" aria-label="Bars of the chart" className="sr-only focus-within:not-sr-only focus-within:mt-2 focus-within:flex focus-within:flex-wrap focus-within:gap-1.5">
        {data.flatMap((row) =>
          series.map((s) => (
            <Button key={`${row[xKey]}-${s.key}`} type="button" size="sm" variant="outline" onClick={() => onPick(s.key, row)}>
              {row[xKey]} · {s.label}
            </Button>
          )),
        )}
      </div>
    )}
    </div>
  );
}
