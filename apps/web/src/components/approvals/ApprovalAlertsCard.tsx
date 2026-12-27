import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { fetchApprovalAlerts, saveApprovalAlerts } from "@/api/approvals";
import { friendlyError } from "@/lib/friendly-error";

const KEY = ["approval-alerts"] as const;

/** Settings: whether the Admins are also told of requests the Operations Head can decide. */
export function ApprovalAlertsCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: fetchApprovalAlerts });
  const save = useMutation({
    mutationFn: saveApprovalAlerts,
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      toast.success(r.admin_approval_alerts ? "Admin alerts turned on" : "Admin alerts turned off");
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <div className="surface-panel p-4 lg:col-span-2">
      <h3 className="mb-4 text-sm font-semibold">Approval alerts</h3>
      <div className="flex items-center justify-between gap-4 rounded-lg border bg-background p-3">
        <div>
          <div className="text-sm font-semibold">Alert Admins about approval requests</div>
          <div className="text-xs text-muted-foreground">
            Off: for the main approvals, only the Operations Head and people given permission are alerted. Admins can
            still open and decide every request. The other approvals always alert Admins, and so does a request nobody
            else can decide.
          </div>
          {error && <div className="mt-1 text-xs text-destructive">{friendlyError(error)}</div>}
        </div>
        <Switch
          checked={data?.admin_approval_alerts ?? true}
          onCheckedChange={(on) => save.mutate(on)}
          disabled={!data || save.isPending}
          aria-label="Alert Admins about approval requests"
        />
      </div>
    </div>
  );
}
