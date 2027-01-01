import { useState, type ComponentProps, type ReactNode } from "react";
import { Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

/** Refused for good, or sent back for whoever asked to correct and send again (owner, 2027-01-01). */
export type Answer = "reject" | "back";

/** How a row sent back shows in the lists of each kind, where its own table says rejected. */
export const SENT_BACK = { label: "Sent back", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" };

/** Says what was done, in the toast after either answer. */
export const answered = (how: Answer, who?: string | null) =>
  how === "back" ? `Sent back. ${who || "They"} can correct it and send it again.` : `Rejected. ${who || "They"} can see why.`;

/** Send Back, beside Reject on every approval. */
export const SendBackButton = ({ children = "Send back", ...props }: ComponentProps<typeof Button>) => (
  <Button type="button" variant="outline" {...props}>
    <Undo2 className="mr-1.5 h-4 w-4 text-orange-600 dark:text-orange-400" aria-hidden /> {children}
  </Button>
);

/** The words that go with a reject or a send back. Mount it only while it is open. */
export function AnswerDialog({ how, what, who, children, busy, onSend, onClose }: {
  how: Answer;
  /** What is answered, as in "this leave request". */
  what: ReactNode;
  /** Who asked. */
  who?: string | null;
  /** Anything more they should know before answering. */
  children?: ReactNode;
  busy: boolean;
  onSend: (note: string) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const back = how === "back";
  const ok = note.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{back ? "Send back" : "Reject"} {what}?</DialogTitle>
          <DialogDescription>
            {back ? `${who || "Whoever asked"} sees your note, corrects it and sends it again.` : `${who || "Whoever asked"} is told, with this reason.`}
          </DialogDescription>
        </DialogHeader>
        {children}
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && !busy) onSend(note.trim());
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            {back ? "What to correct" : "Reason"}
            <Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="as-typed font-normal" autoFocus />
          </label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={back ? "default" : "destructive"} disabled={!ok || busy}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} {back ? "Send back" : "Reject"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
