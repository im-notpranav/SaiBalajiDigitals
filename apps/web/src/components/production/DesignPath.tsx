import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, FolderOpen, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { setDesignPath } from "@/api/orders";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/copy-text";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Where an order's design files are on the office network, with a button that copies it. A web
 * page cannot open a network folder itself, so the operator pastes it into File Explorer.
 * Shows nothing when no location is set: the Designer's part is optional.
 */
export function DesignPath({ path, className }: { path?: string | null; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!path) return null;

  const copy = async () => {
    if (!(await copyText(path))) {
      toast.error("Couldn't copy", { description: "Select the location and press Ctrl+C." });
      return;
    }
    setCopied(true);
    toast.success("Location copied", { description: "Paste it in File Explorer's address bar." });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      data-no-row-link
      className={cn("flex min-w-0 max-w-xl items-center gap-2 rounded-lg border border-info/30 bg-info/5 py-1 pl-2.5 pr-1", className)}
    >
      <FolderOpen className="h-4 w-4 shrink-0 text-info" aria-hidden />
      <span className="min-w-0 flex-1 select-all truncate font-mono text-xs" title={path}>
        {path}
      </span>
      <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" onClick={copy} aria-label="Copy the design files' location">
        {copied ? <Check className="mr-1 h-3.5 w-3.5 text-success" aria-hidden /> : <Copy className="mr-1 h-3.5 w-3.5" aria-hidden />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/** The Designer's side: type or paste the one location for the order, change it, or clear it. */
export function DesignPathEditor({
  order,
  className,
}: {
  order: { id: number; order_no: string; status?: string; design_path?: string | null };
  className?: string;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const save = useMutation({
    mutationFn: (path: string | null) => setDesignPath(order.id, path),
    onSuccess: (_res, path) => {
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["order", String(order.id)] });
      qc.invalidateQueries({ queryKey: ["designer-dashboard"] });
      setEditing(false);
      toast.success(path ? `Location saved for ${order.order_no}` : `Location removed from ${order.order_no}`);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const closed = order.status === "Completed" || order.status === "PaymentReceived";
  const open = () => {
    setValue(order.design_path ?? "");
    setEditing(true);
  };

  if (!editing) {
    if (!order.design_path)
      return closed ? (
        <span className={cn("text-sm text-muted-foreground", className)}>None</span>
      ) : (
        <Button type="button" size="sm" variant="outline" className={className} onClick={open}>
          <FolderOpen className="mr-1.5 h-4 w-4" aria-hidden /> Add location
        </Button>
      );
    return (
      <div className={cn("flex min-w-0 items-center gap-1", className)} data-no-row-link>
        <DesignPath path={order.design_path} className="flex-1" />
        {!closed && (
          <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={open} aria-label={`Change the location of ${order.order_no}`}>
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </Button>
        )}
      </div>
    );
  }
  return (
    <form
      data-no-row-link
      className={cn("flex max-w-xl flex-wrap items-center gap-2", className)}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(value.trim() || null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setEditing(false);
        }
      }}
    >
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={510}
        placeholder="\\SERVER\Designs\folder"
        aria-label={`Design files' location for ${order.order_no}`}
        className="h-9 min-w-[14rem] flex-1 font-mono text-xs"
      />
      <Button type="submit" size="sm" disabled={save.isPending || (!value.trim() && !order.design_path)}>
        {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
        {!value.trim() && order.design_path ? "Remove" : "Save"}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>
        Cancel
      </Button>
    </form>
  );
}
