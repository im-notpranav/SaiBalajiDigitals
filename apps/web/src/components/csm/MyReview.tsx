import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadRegister, fetchRegister, type Book, type RegisterQuery } from "@/api/registers";
import { MonthPicker } from "@/components/attendance/Attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { BookView } from "@/components/reports/BookView";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";

/** The Excel file of a report that a CSM may download: the API leaves in their own rows only. */
export function DownloadBook({ name, query }: { name: "targets" | "review"; query: RegisterQuery }) {
  const run = useMutation({ mutationFn: () => downloadRegister(name, query), onError: (e) => toast.error("Couldn't build the Excel file", { description: friendlyError(e) }) });
  return <Button variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Download Excel</Button>;
}

/** A CSM's own row of the meeting sheet, and the same by client. */
export function MyReview({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const [view, setView] = useState<"simple" | "detailed">("simple");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["register", "review", { month, view }], queryFn: () => fetchRegister<Book>("review", { month, view }) });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={onMonth} />
        <ViewTabs label="Monthly review" views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]} value={view} onChange={setView} />
        <DownloadBook name="review" query={{ month }} />
      </div>
      {isLoading ? <LoadingState label="Loading the review…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : <BookView key={view} name="review" simple={view === "simple"} data={data} isSuper={false} />}
    </div>
  );
}
