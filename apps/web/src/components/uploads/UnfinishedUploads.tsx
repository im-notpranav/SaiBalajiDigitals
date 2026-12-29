import { askConfirm } from "@/lib/title-case";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { format } from "date-fns";
import { AlertTriangle, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { deleteUploadFix, fetchUploadFixes, FIX_LABELS, type FixKind, type UploadFix } from "@/api/uploadFixes";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";

/** The person's uploads with rows still to correct, in red, each opening where it was uploaded. */
export function UnfinishedUploads({ kind }: { kind?: FixKind }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, error } = useQuery({ queryKey: ["upload-fixes"], queryFn: fetchUploadFixes });
  const remove = useMutation({
    mutationFn: (f: UploadFix) => deleteUploadFix(f.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["upload-fixes"], exact: true }),
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
  });
  if (error) return <p className="mb-4 text-sm text-destructive">{friendlyError(error, "Could not load the uploads to fix.")}</p>;
  const fixes = (data?.fixes ?? []).filter((f) => !kind || f.kind === kind);
  if (!fixes.length) return null;
  return (
    <section aria-label="Uploads to fix" className="mb-4 overflow-hidden rounded-xl border-2 border-destructive bg-destructive/5">
      <h2 className="flex items-center gap-2 bg-destructive/10 px-4 py-3 font-semibold text-destructive">
        <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden /> Fix this: {fixes.length} upload{fixes.length === 1 ? "" : "s"} not submitted
      </h2>
      <ul className="divide-y divide-destructive/20">
        {fixes.map((f) => (
          <li key={f.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm">
              <p className="truncate font-medium">{FIX_LABELS[f.kind]}{f.file_name && <span className="as-typed"> · {f.file_name}</span>}</p>
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-destructive">{f.wrong_count ? `${f.wrong_count} row${f.wrong_count === 1 ? "" : "s"} to fix` : "Fixed, not submitted yet"}</span>
                {" · "}{format(new Date(f.updated_at), "dd MMM yyyy, h:mm a")}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="destructive" onClick={() => void navigate({ to: f.path, hash: `fix=${f.id}` } as never)}>
                <Wrench className="mr-1.5 h-4 w-4" aria-hidden /> {f.wrong_count ? "Fix this" : "Open"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={remove.isPending}
                aria-label={`Delete ${f.file_name ?? FIX_LABELS[f.kind]}`}
                onClick={() => askConfirm("Delete this upload? Nothing from it that is not submitted yet is kept.") && remove.mutate(f)}
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
