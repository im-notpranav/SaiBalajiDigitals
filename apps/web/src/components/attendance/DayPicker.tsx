import { ChevronLeft, ChevronRight } from "lucide-react";
import { addDays, todayIST } from "@/api/allocation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** One day up to today, with a step back and forward. */
export function DayPicker({ day, onChange }: { day: string; onChange: (day: string) => void }) {
  const today = todayIST();
  return (
    <div className="flex items-center gap-1">
      <Button type="button" size="icon" variant="outline" className="h-10 w-10" onClick={() => onChange(addDays(day, -1))} aria-label="Previous day">
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <Input type="date" aria-label="Day" className="h-10 w-40" max={today} value={day} onChange={(e) => e.target.value && e.target.value <= today && onChange(e.target.value)} />
      <Button type="button" size="icon" variant="outline" className="h-10 w-10" disabled={day >= today} onClick={() => onChange(addDays(day, 1))} aria-label="Next day">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}
