import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { STATES } from "@/lib/states";

/** The states of India: the three SBD works in, then the others A to Z. Typing the first letters jumps to one. */
export function StateSelect({ value, onChange, className, ...trigger }: { value: string; onChange: (state: string) => void; id?: string; className?: string; "aria-invalid"?: boolean }) {
  // One typed before the list, such as "TS", stays until another is picked.
  const all = value && !STATES.includes(value) ? [value, ...STATES] : STATES;
  return (
    <Select value={value} onValueChange={(v) => v && onChange(v)}>
      <SelectTrigger aria-label="State" {...trigger} className={className}><SelectValue placeholder="Pick the state" /></SelectTrigger>
      <SelectContent className="max-h-72">
        {all.map((s) => <SelectItem key={s} value={s}><span className="as-typed">{s}</span></SelectItem>)}
      </SelectContent>
    </Select>
  );
}
