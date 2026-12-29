import { useState } from "react";
import { toast } from "sonner";
import { Clock, Download, FileText, Link2, Loader2, Presentation, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/friendly-error";
import { fetchRecceFile, recceShareLink, type ReportKind } from "@/api/recces";

/**
 * The PDF and PPT of one recce, without leaving the page (owner, 2026-12-12, round 2): tap Make,
 * then Download or Share (the phone's share sheet: WhatsApp, Gmail, Drive ...). The file is made
 * on the server on the first tap of the day and kept there until midnight; the photos stay 60
 * days after submit, so it can be made again until then.
 */

/** Saves a file through the browser, staying on this page. */
export function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Opens the phone's share sheet with the file; downloads it where file sharing is not offered.
 * False when the paster closed the share sheet without sharing.
 */
export async function shareFile(file: File, title: string): Promise<boolean> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title });
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") throw err;
      return false;
    }
    return true;
  }
  saveFile(file);
  toast.info(
    "This device cannot share files from the browser, so the file was downloaded. Share it from your downloads.",
  );
  return true;
}

/**
 * Shares a download link through the phone's share sheet (text and links share everywhere), or
 * copies it where there is no share sheet. False when the share sheet was closed.
 */
export async function shareLinkText(url: string, title: string, what: string): Promise<boolean> {
  const text = `${title}\n${what}: ${url}`;
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return true;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return false;
      /* fall through to copying */
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Link copied. Paste it into WhatsApp or an email.");
    return true;
  } catch {
    toast.info(url, { className: "as-typed", duration: 30_000, description: "Copy This Link And Send It." });
    return true;
  }
}

const KINDS: { kind: ReportKind; label: string; icon: typeof FileText }[] = [
  { kind: "pdf", label: "PDF", icon: FileText },
  { kind: "pptx", label: "PPT", icon: Presentation },
];

const sizeText = (n: number) =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

export function RecceFiles({
  recce,
  className,
  onShared,
  onFailed,
}: {
  /** Called once a file is shared or downloaded. */
  onShared?: (kind: ReportKind) => void;
  /** Called when a file could not be made. */
  onFailed?: () => void;
  recce: {
    id: number;
    recce_no: string | null;
    store_name: string;
    can_make: boolean;
    purged_at: string | null;
    clears_at: string | null;
  };
  className?: string;
}) {
  const [files, setFiles] = useState<Partial<Record<ReportKind, File>>>({});
  const [busy, setBusy] = useState<ReportKind | null>(null);
  const [linking, setLinking] = useState(false);

  if (!recce.can_make) {
    return (
      <div
        className={cn(
          "flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground",
          className,
        )}
      >
        <Clock className="mt-0.5 h-4 w-4 shrink-0" />
        {recce.purged_at
          ? "The photos of this Recce were cleared 60 days after it was submitted, so its PDF and PPT can no longer be made. Its details are still here and in Excel."
          : "The PDF and PPT can be made once the Recce is submitted."}
      </div>
    );
  }

  const get = async (kind: ReportKind): Promise<File | null> => {
    if (files[kind]) return files[kind]!;
    setBusy(kind);
    try {
      const f = await fetchRecceFile(recce.id, kind);
      setFiles((p) => ({ ...p, [kind]: f }));
      return f;
    } catch (e) {
      toast.error(friendlyError(e));
      onFailed?.();
      return null;
    } finally {
      setBusy(null);
    }
  };
  const title = `Recce ${recce.recce_no ?? ""} · ${recce.store_name}`;
  /** The PPT goes out as a link: phones will not share a .pptx file (owner, 2026-12-14). */
  const sharePptLink = async () => {
    setLinking(true);
    try {
      const { url } = await recceShareLink(recce.id, "pptx");
      if (await shareLinkText(url, title, "PPT (download)")) onShared?.("pptx");
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setLinking(false);
    }
  };

  return (
    <div className={cn("space-y-2", className)}>
      {KINDS.map(({ kind, label, icon: Icon }) => {
        const f = files[kind];
        const making = busy === kind;
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2.5"
          >
            <div className="flex min-w-[11rem] flex-1 items-center gap-2.5">
              <span
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-md",
                  kind === "pdf"
                    ? "bg-red-50 text-red-600 dark:bg-red-950/40"
                    : "bg-orange-50 text-orange-600 dark:bg-orange-950/40",
                )}
              >
                <Icon className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold">{label}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {making
                    ? "Making the file, a few seconds…"
                    : f
                      ? `${f.name} · ${sizeText(f.size)}`
                      : "Made when you tap"}
                </div>
              </div>
            </div>
            {kind === "pptx" && (
              <Button
                type="button"
                className="h-10 w-full sm:w-auto"
                onClick={() => void sharePptLink()}
                disabled={linking}
              >
                {linking ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="mr-1.5 h-4 w-4" />
                )}
                Share PPT link
              </Button>
            )}
            {f ? (
              <div className="flex w-full gap-2 sm:w-auto">
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 flex-1 sm:flex-none"
                  onClick={() => {
                    saveFile(f);
                    onShared?.(kind);
                  }}
                >
                  <Download className="mr-1.5 h-4 w-4" /> Download
                </Button>
                {kind === "pdf" && (
                  <Button
                    type="button"
                    className="h-10 flex-1 sm:flex-none"
                    onClick={() =>
                      shareFile(f, title)
                        .then((ok) => ok && onShared?.(kind))
                        .catch((e) => toast.error(friendlyError(e)))
                    }
                  >
                    <Share2 className="mr-1.5 h-4 w-4" /> Share
                  </Button>
                )}
              </div>
            ) : (
              <Button
                type="button"
                variant={kind === "pptx" ? "outline" : "default"}
                className="h-10"
                onClick={() => void get(kind)}
                disabled={!!busy}
              >
                {making ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Icon className="mr-1.5 h-4 w-4" />
                )}
                {making ? "Making…" : `Make ${label}`}
              </Button>
            )}
          </div>
        );
      })}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock className="h-3.5 w-3.5" />
        {recce.clears_at
          ? `Photos are deleted from the server on ${new Date(recce.clears_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}. Download or share before then.`
          : "Photos are deleted from the server 60 days after submit."}
      </p>
    </div>
  );
}
