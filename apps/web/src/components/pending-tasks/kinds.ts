import {
  AlarmClock,
  Ban,
  Banknote,
  Building2,
  CalendarDays,
  Camera,
  ClipboardCheck,
  ClipboardList,
  Clock,
  FilePenLine,
  FileText,
  Hammer,
  IndianRupee,
  KeyRound,
  Landmark,
  LogOut,
  MapPin,
  MessageSquareText,
  MessagesSquare,
  Palette,
  PhoneCall,
  Printer,
  ReceiptIndianRupee,
  RefreshCw,
  ScrollText,
  Tag,
  Truck,
  Undo2,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { PendingGroup } from "@/api/pendingTasks";
import type { IndexGroup } from "@/components/common/PageIndex";

/** The headings of Pending Tasks, in their order. */
const HEADINGS = [
  "To correct",
  "My work",
  "Orders",
  "Approvals",
  "Payments",
  "Clients",
  "Staff",
  "Names and rates",
  "Other tasks",
] as const;
type Heading = (typeof HEADINGS)[number];

/**
 * Which heading each kind goes under, and its picture (owner, 2027-01-01). The server makes the kinds
 * (apps/api/src/services/pending-tasks.ts); one that is not here still shows, under the last heading.
 */
const KINDS: Record<string, [Heading, LucideIcon]> = {
  sent_back: ["To correct", Undo2],
  payments_back: ["To correct", MessageSquareText],
  leave_refused: ["To correct", CalendarDays],

  my_lines: ["My work", Printer],
  jobs: ["My work", Truck],
  installs: ["My work", Hammer],
  designs: ["My work", Palette],

  changes: ["Orders", FilePenLine],
  amounts: ["Orders", IndianRupee],
  remarks: ["Orders", MessageSquareText],
  redos: ["Orders", RefreshCw],
  lump_sums: ["Orders", ClipboardList],
  close_short: ["Orders", Ban],
  recces: ["Orders", MapPin],
  photos: ["Orders", Camera],
  to_assign: ["Orders", Printer],
  ready_stores: ["Orders", Truck],

  payments: ["Payments", Wallet],
  general_expenses: ["Payments", Wallet],
  to_approve: ["Payments", ClipboardCheck],
  to_pay: ["Payments", IndianRupee],
  to_close: ["Payments", ClipboardCheck],
  to_collect: ["Payments", IndianRupee],
  payment_claims: ["Payments", Banknote],
  bills: ["Payments", ReceiptIndianRupee],
  bill_to_ask: ["Payments", ReceiptIndianRupee],
  bill_requests: ["Payments", ReceiptIndianRupee],
  bills_overdue: ["Payments", AlarmClock],
  credit_notes: ["Payments", FileText],
  banks: ["Payments", Landmark],
  salary_advances: ["Payments", Banknote],
  payroll: ["Payments", Banknote],
  pay_questions: ["Payments", MessageSquareText],

  leads: ["Clients", PhoneCall],
  client_requests: ["Clients", MessageSquareText],
  client_access: ["Clients", KeyRound],
  holds: ["Clients", Ban],

  leave: ["Staff", CalendarDays],
  leave_cover: ["Staff", Users],
  overtime: ["Staff", Clock],
  custom_jobs: ["Staff", Hammer],
  missed_logouts: ["Staff", LogOut],
  csm_days: ["Staff", CalendarDays],
  csm_leave: ["Staff", CalendarDays],
  attendance_requests: ["Staff", Clock],
  attendance_gaps: ["Staff", CalendarDays],
  chat_groups: ["Staff", MessagesSquare],

  names: ["Names and rates", Building2],
  locations: ["Names and rates", MapPin],
  rate_cards: ["Names and rates", ScrollText],
  low_rates: ["Names and rates", Tag],
  missing_standard: ["Names and rates", Tag],
  missing_production: ["Names and rates", Tag],
};

function placeOf(g: PendingGroup): [Heading, LucideIcon] {
  // Someone in the field finishes their own recce; a CSM makes the order from one.
  if (g.key === "recces" && g.to.startsWith("/field")) return ["My work", MapPin];
  return (
    KINDS[g.key] ?? [g.key.startsWith("approve_") ? "Approvals" : "Other tasks", ClipboardCheck]
  );
}

/** The kinds under their headings, for the first screen and for the dropdown. Those with no tasks are left out. */
export function taskIndex(groups: PendingGroup[]): IndexGroup<string>[] {
  const placed = groups.filter((g) => g.count > 0).map((g) => ({ g, place: placeOf(g) }));
  return HEADINGS.map((label) => ({
    label,
    items: placed
      .filter((p) => p.place[0] === label)
      // What was sent back comes before everything else.
      .sort((a, b) => Number(b.g.key === "sent_back") - Number(a.g.key === "sent_back"))
      .map(({ g, place }) => ({
        key: g.key,
        label: g.label,
        about: g.todo,
        icon: place[1],
        count: g.count,
      })),
  })).filter((h) => h.items.length > 0);
}
