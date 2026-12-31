import { useRef, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { nameAsTyped, properName } from "@/lib/proper-name";

/** The box for a client, line item or location name: it puts the capitals in as the name is typed (owner, 2026-12-30). */
export function NameInput({ value, onValue, ...rest }: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "onBlur"> & { value: string; onValue: (name: string) => void }) {
  // Only a name typed here is corrected on leaving the box; a saved one just looked at stays as it is.
  const typed = useRef(false);
  return (
    <Input
      autoCapitalize="words"
      {...rest}
      value={value}
      onChange={(e) => {
        typed.current = true;
        const next = e.target.value;
        // In the middle of the name the caret would jump, so that waits until the box is left.
        onValue(e.target.selectionStart === next.length ? nameAsTyped(next, value) : next);
      }}
      onBlur={() => {
        if (typed.current) onValue(properName(value));
        typed.current = false;
      }}
    />
  );
}
