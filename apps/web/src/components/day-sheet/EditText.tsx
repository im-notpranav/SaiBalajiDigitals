import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Textarea } from "@/components/ui/textarea";
import { isTouch } from "@/hooks/useKeyboardNav";
import { friendlyError } from "@/lib/friendly-error";

/** Text that opens for typing on a click. Enter or leaving it saves; Escape puts it back. */
export function EditText({ value, label, editable, max = 2000, onSave }: { value: string; label: string; editable: boolean; max?: number; onSave: (v: string) => Promise<void> }) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const editing = text !== null;
  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);
  const save = async () => {
    if (cancelled.current || text === null || saving) return;
    if (text.trim() === value.trim()) return setText(null);
    setSaving(true);
    try {
      await onSave(text.trim());
      setText(null);
    } catch (err) {
      toast.error(friendlyError(err, "Could not save it"));
    } finally {
      setSaving(false);
    }
  };
  if (editing)
    return (
      <Textarea
        ref={box}
        value={text}
        rows={2}
        maxLength={max}
        aria-label={label}
        disabled={saving}
        className="min-h-[52px] text-sm"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          // Elsewhere Enter leaves the box (hooks/useKeyboardNav.ts), and leaving it saves.
          if (e.key === "Enter" && !e.shiftKey && isTouch()) {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            cancelled.current = true;
            setText(null);
          }
        }}
      />
    );
  if (!editable) return <span className="as-typed whitespace-pre-wrap break-words">{value || "–"}</span>;
  return (
    <button
      type="button"
      onClick={() => {
        cancelled.current = false;
        setText(value);
      }}
      aria-label={`${value ? "Edit" : "Add"} ${label.toLowerCase()}`}
      className="-mx-1 w-full rounded px-1 py-0.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {value ? <span className="as-typed whitespace-pre-wrap break-words">{value}</span> : <span className="text-xs text-primary">Add {label.toLowerCase()}</span>}
    </button>
  );
}
