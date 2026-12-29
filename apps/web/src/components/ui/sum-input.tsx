import { useState, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { isSum, plainFigure, sumOf, sumText } from "@/lib/sum";

/**
 * A rate box that also takes a sum, such as 12*1.18 or 100+18%. The form gets the answer while the
 * sum is typed; the box shows the answer once it is left. An unfinished sum gives the form nothing.
 */
export function SumInput({ value, onValue, onBlur, ...props }: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "type"> & { value: string; onValue: (value: string) => void }) {
  const [typed, setTyped] = useState<{ text: string; answer: string } | null>(null);
  // Once the form puts in another rate, the old sum is gone.
  const sum = typed && typed.answer === value ? typed : null;
  const [left, setLeft] = useState(false);
  return (
    <Input
      title="You can type a sum, such as 12*1.18"
      autoComplete="off"
      {...props}
      // Phone number pads have no + - * / keys.
      inputMode="text"
      value={sum ? sum.text : value}
      aria-invalid={sum && left && !sum.answer ? true : props["aria-invalid"]}
      onChange={(e) => {
        const text = sumText(e.target.value);
        setLeft(false);
        if (!isSum(text)) {
          setTyped(null);
          return onValue(plainFigure(text));
        }
        const n = sumOf(text);
        const answer = n == null ? "" : String(n);
        setTyped({ text, answer });
        onValue(answer);
      }}
      onBlur={(e) => {
        setLeft(true);
        if (sum?.answer) setTyped(null);
        else if (!sum) {
          const tidy = value === "." ? "" : value.replace(/\.$/, "").replace(/^\./, "0.");
          if (tidy !== value) onValue(tidy);
        }
        onBlur?.(e);
      }}
    />
  );
}
