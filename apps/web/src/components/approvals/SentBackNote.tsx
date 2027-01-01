import { Undo2 } from "lucide-react";
import type { SentBack } from "@/api/sentBack";

/** What to correct, above the form it is corrected in. `asked` also says what was asked for. */
export function SentBackNote({ back, asked = false }: { back: Pick<SentBack, "note" | "returned_by" | "asked">; asked?: boolean }) {
  return (
    <div className="grid gap-1 rounded-lg border-l-4 border-orange-500 bg-orange-500/10 px-3 py-2 text-sm">
      <p className="flex items-center gap-1.5 font-semibold"><Undo2 className="h-4 w-4 shrink-0 text-orange-600 dark:text-orange-400" aria-hidden /> To correct{back.returned_by && `, from ${back.returned_by}`}</p>
      <p className="as-typed whitespace-pre-wrap break-words">{back.note}</p>
      {asked && back.asked && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">You asked: {back.asked}</p>}
    </div>
  );
}
