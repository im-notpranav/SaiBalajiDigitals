import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Camera, ChevronDown, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { addJobPhoto, fetchJobPhotos, jobPhotoUrl, removeJobPhoto, type JobPhotos as Photos, type PhotoKind } from "@/api/orderClient";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { KIND_LABEL, KINDS, MAX_PHOTOS, PickPhotos, sendPhotos, Thumb } from "./PhotoBits";

const key = (jobId: number) => ["my", "job-photos", jobId];

/** The stores of a job that still lack a before or an after photo. */
export const lacking = (p: Photos | undefined) =>
  (p?.stores ?? []).flatMap((s) => {
    const kinds = KINDS.filter((k) => !s.photos.some((x) => x.kind === k && x.state !== "RETAKE"));
    return kinds.length ? [`${s.store_name} (${kinds.map((k) => KIND_LABEL[k].toLowerCase()).join(", ")})`] : [];
  });
export const useJobPhotos = (jobId: number, enabled = true) => useQuery({ queryKey: key(jobId), queryFn: () => fetchJobPhotos(jobId), enabled });

/**
 * The team's photos on a job they have started: one before and one after for each store. The CSM
 * checks them before the client sees them, and may ask for a new one with the reason.
 */
export function JobPhotos({ jobId, startOpen = false }: { jobId: number; startOpen?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  const { data, error } = useJobPhotos(jobId);
  const saved = (p: Photos | null) => {
    if (p) qc.setQueryData(key(jobId), p);
    qc.invalidateQueries({ queryKey: ["my", "work-jobs"] });
  };
  const add = useMutation({
    mutationFn: (v: { store: number; kind: PhotoKind; files: File[] }) => sendPhotos(v.files, (jpeg) => addJobPhoto(jobId, v.store, v.kind, jpeg)),
    onSuccess: (p, v) => {
      saved(p);
      toast.success(v.files.length === 1 ? "Photo saved" : `${v.files.length} photos saved`);
    },
    onError: (e) => {
      // Some of them may have gone through.
      qc.invalidateQueries({ queryKey: key(jobId) });
      toast.error("Couldn't save the photo", { description: friendlyError(e) });
    },
  });
  const remove = useMutation({
    mutationFn: (photo: number) => removeJobPhoto(jobId, photo),
    onSuccess: saved,
    onError: (e) => toast.error("Couldn't remove the photo", { description: friendlyError(e) }),
  });
  if (error) return <p className="text-xs text-destructive">The photos could not be loaded.</p>;
  if (!data) return null;
  const missing = lacking(data).length;
  const again = data.stores.flatMap((s) => s.photos).filter((p) => p.state === "RETAKE").length;
  return (
    <div className="rounded-xl border">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm">
        <Camera className="h-4 w-4 shrink-0 text-brand-orange" aria-hidden />
        <span className="min-w-0 flex-1 font-medium">Before and after photos</span>
        <span className={cn("shrink-0 text-xs font-medium", again || missing ? "text-orange-600" : "text-success")}>
          {again ? `${again} to take again` : missing ? `${missing} of ${data.stores.length} ${data.stores.length === 1 ? "store" : "stores"} left` : "All added"}
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div className="grid gap-4 border-t p-3">
          {data.stores.map((s) => (
            <div key={s.id}>
              <p className="text-sm font-medium">
                {s.s_no}. {s.store_name} <span className="font-normal text-muted-foreground">· {s.location}</span>
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {KINDS.map((kind) => {
                  const photos = s.photos.filter((p) => p.kind === kind);
                  const busy = add.isPending && add.variables.store === s.id && add.variables.kind === kind;
                  return (
                    <div key={kind}>
                      <p className="mb-1 text-xs font-medium text-muted-foreground">{KIND_LABEL[kind]}</p>
                      {photos.length > 0 && (
                        <ul className="mb-2 flex flex-wrap gap-2">
                          {photos.map((p) => (
                            <Thumb key={p.id} src={jobPhotoUrl(jobId, p.id)} alt={`${KIND_LABEL[kind]}, ${s.store_name}`} faded={p.state === "RETAKE"}>
                              {p.state === "RETAKE" && <p className="mt-1 break-words text-xs text-orange-600">Take again: {p.retake_reason}</p>}
                              {p.can_remove && (
                                <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(p.id)} className="mt-1 inline-flex min-h-8 items-center gap-1 text-xs text-muted-foreground hover:text-destructive">
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove
                                </button>
                              )}
                            </Thumb>
                          ))}
                        </ul>
                      )}
                      {data.can_add && (
                        <PickPhotos
                          label={`Add ${KIND_LABEL[kind].toLowerCase()} photo`}
                          className="h-10 w-full"
                          left={MAX_PHOTOS - photos.filter((p) => p.state !== "RETAKE").length}
                          busy={busy || (add.isPending && !busy)}
                          onPick={(files) => add.mutate({ store: s.id, kind, files })}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
