import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronDown, Eye, EyeOff, Loader2, RotateCcw, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import {
  addOrderPhoto,
  addOrderUpdate,
  fetchOrderClientSide,
  orderPhotoUrl,
  removeOrderPhoto,
  removeOrderUpdate,
  replyToFeedback,
  retakeOrderPhoto,
  showOrderPhotos,
  showReccePhotos,
  type OrderClientSide,
  type OrderPhoto,
} from "@/api/orderClient";
import { Stars } from "@/components/client-portal/Rating";
import { StepDialog } from "@/components/leads/LeadDetailPage";
import { KIND_LABEL, KINDS, MAX_PHOTOS, PickPhotos, sendPhotos, Thumb } from "@/components/photos/PhotoBits";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * What the client sees of this order (owner, 2026-12-30): photos to check, news written for them,
 * and their rating with our reply. Folded until something waits, so the order page stays short.
 */
export function OrderClientPanel({ orderId }: { orderId: number }) {
  const qc = useQueryClient();
  const key = ["order-client", orderId];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => fetchOrderClientSide(orderId) });
  const [opened, setOpened] = useState<boolean | null>(null);
  const [news, setNews] = useState("");
  const [reply, setReply] = useState("");
  const [retake, setRetake] = useState<OrderPhoto | null>(null);
  const [reason, setReason] = useState("");

  // One mutation for every step: each answers with the whole panel.
  const step = useMutation({
    mutationFn: (v: { run: () => Promise<OrderClientSide | null>; done?: string; after?: () => void }) => v.run(),
    onSuccess: (side, v) => {
      if (side) qc.setQueryData(key, side);
      qc.invalidateQueries({ queryKey: ["pending-tasks"] });
      if (v.done) toast.success(v.done);
      v.after?.();
    },
    onError: (e) => {
      qc.invalidateQueries({ queryKey: key });
      toast.error("That didn't save", { description: friendlyError(e) });
    },
  });

  if (error) return <p className="mt-4 text-sm text-destructive">What the client sees could not be loaded.</p>;
  if (!data) return null;
  const photos = data.stores.flatMap((s) => s.photos);
  const waiting = photos.filter((p) => p.state === "WAITING");
  const unanswered = !!data.feedback && !data.feedback.reply;
  const open = opened ?? (data.can_edit && (waiting.length > 0 || unanswered));
  const edit = data.can_edit;
  const summary = [
    waiting.length ? `${waiting.length} ${waiting.length === 1 ? "photo" : "photos"} to check` : photos.length ? `${photos.length} ${photos.length === 1 ? "photo" : "photos"}` : "",
    data.updates.length ? `${data.updates.length} ${data.updates.length === 1 ? "update" : "updates"}` : "",
    data.feedback ? `Rated ${data.feedback.rating} of 5` : "",
  ].filter(Boolean);

  return (
    <section className="surface-panel mt-4">
      <button type="button" aria-expanded={open} onClick={() => setOpened(!open)} className="flex w-full items-center gap-2 p-4 text-left">
        <UserRound className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="flex-1 text-sm font-semibold">For the client</span>
        <span className={cn("text-xs", waiting.length || unanswered ? "font-medium text-orange-600" : "text-muted-foreground")}>{summary.join(" · ") || "Nothing shared yet"}</span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div className="grid gap-6 border-t p-4">
          {!data.has_login && <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">This client has no login yet. What is shared here shows once the Admin gives them one.</p>}

          {data.feedback && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Client's rating</h3>
              <Stars value={data.feedback.rating} />
              {data.feedback.comment && <p className="as-typed mt-1 whitespace-pre-line break-words text-sm">{data.feedback.comment}</p>}
              <p className="text-xs text-muted-foreground">
                {data.feedback.given_name} · {when(data.feedback.updated_at)}
              </p>
              {data.feedback.reply ? (
                <div className="mt-2 border-l-2 border-primary/30 pl-3 text-sm">
                  <p className="as-typed whitespace-pre-line break-words">{data.feedback.reply}</p>
                  <p className="text-xs text-muted-foreground">
                    Reply by {data.feedback.reply_name} · {when(data.feedback.replied_at!)}
                  </p>
                </div>
              ) : (
                edit && (
                  <form
                    className="mt-2 grid gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      step.mutate({ run: () => replyToFeedback(orderId, reply.trim()), done: "Reply sent to the client", after: () => setReply("") });
                    }}
                  >
                    <Textarea aria-label="Reply to the client" placeholder="Reply to the client" rows={2} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} />
                    <Button type="submit" size="sm" className="justify-self-start" disabled={step.isPending || reply.trim().length < 3}>
                      Send reply
                    </Button>
                  </form>
                )
              )}
            </div>
          )}

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Before and after photos</h3>
              {edit && waiting.length > 1 && (
                <Button size="sm" disabled={step.isPending} onClick={() => step.mutate({ run: () => showOrderPhotos(orderId, waiting.map((p) => p.id)), done: "The client can see the photos now" })}>
                  {step.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Eye className="mr-1.5 h-4 w-4" aria-hidden />} Show all {waiting.length} to client
                </Button>
              )}
            </div>
            <div className="grid gap-4">
              {data.stores.map((s) => (
                <div key={s.id}>
                  <p className="text-sm font-medium">
                    {s.s_no}. {s.store_name} <span className="font-normal text-muted-foreground">· {s.location}</span>
                  </p>
                  <div className="mt-1.5 grid gap-3 sm:grid-cols-2">
                    {KINDS.map((kind) => {
                      const list = s.photos.filter((p) => p.kind === kind);
                      return (
                        <div key={kind}>
                          <p className="mb-1 text-xs text-muted-foreground">
                            {KIND_LABEL[kind]}
                            {!list.length && ": none yet"}
                          </p>
                          <ul className="flex flex-wrap gap-3">
                            {list.map((p) => (
                              <Thumb key={p.id} src={orderPhotoUrl(orderId, p.id)} alt={`${KIND_LABEL[kind]}, ${s.store_name}`} faded={p.state === "RETAKE"}>
                                <p className={cn("mt-1 text-xs font-medium", p.state === "SHOWN" ? "text-success" : "text-orange-600")}>{p.state === "SHOWN" ? "Client sees it" : p.state === "RETAKE" ? "New one asked" : "To check"}</p>
                                <p className="break-words text-xs text-muted-foreground">{p.state === "RETAKE" ? p.retake_reason : p.taken_name}</p>
                                {edit && p.state !== "RETAKE" && (
                                  <div className="mt-1 grid gap-1">
                                    {p.state === "WAITING" && (
                                      <Button size="sm" className="h-8 px-2 text-xs" disabled={step.isPending} onClick={() => step.mutate({ run: () => showOrderPhotos(orderId, [p.id]), done: "The client can see the photo now" })}>
                                        Show
                                      </Button>
                                    )}
                                    {p.by_office ? (
                                      <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" disabled={step.isPending} onClick={() => step.mutate({ run: () => removeOrderPhoto(orderId, p.id) })}>
                                        <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden /> Remove
                                      </Button>
                                    ) : (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-8 px-2 text-xs"
                                        disabled={step.isPending}
                                        onClick={() => {
                                          setReason("");
                                          setRetake(p);
                                        }}
                                      >
                                        <RotateCcw className="mr-1 h-3.5 w-3.5" aria-hidden /> Ask again
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </Thumb>
                            ))}
                          </ul>
                          {edit && (
                            <PickPhotos
                              label="Add"
                              className="mt-2 h-8 text-xs"
                              left={MAX_PHOTOS - list.filter((p) => p.state !== "RETAKE").length}
                              busy={step.isPending}
                              onPick={(files) => step.mutate({ run: () => sendPhotos(files, (jpeg) => addOrderPhoto(orderId, s.id, kind, jpeg)), done: "Added. The client can see it now" })}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {data.recces.map((r) => (
                <div key={`r${r.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">Recce {r.recce_no}</span> · {r.store_name}
                    <span className="block text-xs text-muted-foreground">
                      {r.photos.length} {r.photos.length === 1 ? "photo" : "photos"} · {r.shown ? "Client sees them" : "Not shown to the client"}
                    </span>
                  </span>
                  {edit && (
                    <Button size="sm" variant="outline" disabled={step.isPending} onClick={() => step.mutate({ run: () => showReccePhotos(orderId, r.id, !r.shown), done: r.shown ? "Hidden from the client" : "The client can see the Recce photos now" })}>
                      {r.shown ? <EyeOff className="mr-1.5 h-4 w-4" aria-hidden /> : <Eye className="mr-1.5 h-4 w-4" aria-hidden />} {r.shown ? "Hide" : "Show to client"}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Updates for the client</h3>
            {edit && (
              <form
                className="mb-3 grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  step.mutate({ run: () => addOrderUpdate(orderId, news.trim()), done: data.has_login ? "The client has been told" : "Saved", after: () => setNews("") });
                }}
              >
                <Textarea aria-label="Update for the client" placeholder="What should the client know about this order?" rows={2} maxLength={1000} value={news} onChange={(e) => setNews(e.target.value)} />
                <Button type="submit" size="sm" className="justify-self-start" disabled={step.isPending || news.trim().length < 3}>
                  Send to client
                </Button>
              </form>
            )}
            {data.updates.length === 0 ? (
              <p className="text-xs text-muted-foreground">No update sent yet.</p>
            ) : (
              <ul className="grid gap-2 border-l-2 border-primary/30 pl-3 text-sm">
                {data.updates.map((u) => (
                  <li key={u.id} className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="as-typed whitespace-pre-line break-words">{u.body}</p>
                      <p className="text-xs text-muted-foreground">
                        {u.author_name} · {when(u.created_at)}
                      </p>
                    </div>
                    {edit && (
                      <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Remove this update" disabled={step.isPending} onClick={() => step.mutate({ run: () => removeOrderUpdate(orderId, u.id), done: "Update removed" })}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {retake && (
        <StepDialog
          title="Ask for a new photo?"
          description="The field team is told, with your reason. The client does not see this photo."
          action="Ask the team"
          ready={reason.trim().length >= 3}
          step={{ mutate: () => step.mutate({ run: () => retakeOrderPhoto(orderId, retake.id, reason.trim()), done: "The team has been asked", after: () => setRetake(null) }), isPending: step.isPending }}
          onClose={() => setRetake(null)}
        >
          <Textarea aria-label="What is wrong with the photo" placeholder="What is wrong with it? e.g. Blurred, board not fully seen" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </StepDialog>
      )}
    </section>
  );
}
