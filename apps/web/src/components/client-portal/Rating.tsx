import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Loader2, Star } from "lucide-react";
import { toast } from "sonner";
import { rateOrder, type ClientOrder } from "@/api/clientPortal";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

const WORDS = ["", "Poor", "Below average", "Good", "Very good", "Excellent"];
const starCls = (on: boolean) => cn("h-5 w-5", on ? "fill-brand-orange text-brand-orange" : "text-muted-foreground/40");

export function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${value} of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={starCls(n <= value)} aria-hidden />
      ))}
    </span>
  );
}

/** The client's stars and comment on finished work, and our reply. They may change it until we answer. */
export function OrderRating({ order: o }: { order: ClientOrder }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [stars, setStars] = useState(o.feedback?.rating ?? 0);
  const [comment, setComment] = useState(o.feedback?.comment ?? "");
  const save = useMutation({
    mutationFn: () => rateOrder(o.id, stars, comment.trim() || null),
    onSuccess: () => {
      setEditing(false);
      qc.invalidateQueries({ queryKey: ["client-portal"] });
      toast.success("Thank you for your rating");
    },
    onError: (e) => toast.error("Couldn't save your rating", { description: friendlyError(e) }),
  });
  if (!o.feedback && !o.can_rate) return null;

  if (o.feedback && !editing)
    return (
      <div className="rounded-md border bg-background p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Your rating</span>
          <Stars value={o.feedback.rating} />
          {o.can_rate && (
            <Button size="sm" variant="ghost" className="ml-auto h-8" onClick={() => setEditing(true)}>
              Change
            </Button>
          )}
        </div>
        {o.feedback.comment && <p className="as-typed mt-1 whitespace-pre-line break-words">{o.feedback.comment}</p>}
        {o.feedback.reply && (
          <div className="mt-2 border-l-2 border-primary/40 pl-3">
            <p className="text-xs font-medium text-primary">Reply from Sai Balaji Digitals</p>
            <p className="as-typed whitespace-pre-line break-words">{o.feedback.reply}</p>
          </div>
        )}
      </div>
    );

  return (
    <form
      className="grid gap-2 rounded-md border border-brand-orange/40 bg-background p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (stars) save.mutate();
      }}
    >
      <p className="font-medium">How was our work on this order?</p>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Rating" className="flex">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} of 5, ${WORDS[n]}`} onClick={() => setStars(n)} className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-muted">
              <Star className={cn(starCls(n <= stars), "h-7 w-7")} aria-hidden />
            </button>
          ))}
        </div>
        {stars > 0 && <span className="text-sm font-medium text-orange-600">{WORDS[stars]}</span>}
      </div>
      <Textarea aria-label="Comment" placeholder="Tell us more (optional)" rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!stars || save.isPending}>
          {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Send rating
        </Button>
        {editing && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Back
          </Button>
        )}
      </div>
    </form>
  );
}
