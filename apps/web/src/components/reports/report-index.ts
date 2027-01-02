import type { ReportTab } from "@/api/reports";
import { Activity, Banknote, CalendarCheck2, ClipboardCheck, ClipboardList, Coins, FileCheck2, FileClock, FileText, Gauge, Gift, HandCoins, HardHat, History, Library, Percent, Printer, ReceiptText, Recycle, Target, Timer, TrendingUp, Users, WalletCards } from "lucide-react";
import type { IndexGroup, IndexItem } from "@/components/common/PageIndex";
import type { RegisterTab } from "./search";

type Info = Omit<IndexItem<string>, "key" | "count">;

/** The reports by name, each with what it answers in one line (owner, 2026-12-31). */
export const REGISTER_INDEX: Record<RegisterTab, Info> = {
  orders: { label: "Order Register", about: "Every order, with its status today.", icon: ClipboardList },
  unbilled: { label: "Pending Orders", about: "Orders whose bill is not made yet, or not in full.", icon: ReceiptText },
  closed: { label: "Closed Orders", about: "Orders that are finished, and how each one closed.", icon: FileCheck2 },
  loss: { label: "Loss Orders", about: "Work nobody paid for: free, reprint, warranty, sample.", icon: Gift },
  receivables: { label: "Outstanding", about: "Bills clients have not fully paid, and how old they are.", icon: Banknote },
  taxinvoices: { label: "Tax Invoice", about: "Every bill made, with its payment, 2nd invoice, PO and GRN.", icon: FileText },
  papers: { label: "Pending 2nd Invoice & GRN", about: "Signed copies and goods receipt notes still to come, by CSM and age.", icon: FileClock },
  expenses: { label: "Expenses", about: "Money paid out on payment requests, and what is audited.", icon: WalletCards },
  profit: { label: "Profit & Loss", about: "What you earned on closed orders after every cost.", icon: TrendingUp, onlyYou: true },
  costs: { label: "Production Costs", about: "What each item costs to make, and the monthly costs.", icon: Coins, onlyYou: true },
  printing: { label: "Printing", about: "What was printed, on which machine and by whom.", icon: Printer },
  targets: { label: "CSM Targets", about: "Each CSM's billing against the target, and the incentive.", icon: Target },
  review: { label: "CSM Monthly Review", about: "One month of each CSM, ready for the review meeting.", icon: ClipboardCheck },
  attendance: { label: "Attendance Register", about: "The field team's attendance, month by month.", icon: CalendarCheck2 },
};

export const REGISTER_GROUPS: { label: string; keys: RegisterTab[] }[] = [
  { label: "Orders", keys: ["orders", "unbilled", "closed", "loss"] },
  { label: "Money", keys: ["receivables", "taxinvoices", "papers", "expenses", "profit", "costs"] },
  { label: "Production and people", keys: ["printing", "attendance", "targets", "review"] },
];

export const registerGroups = (sees: (k: RegisterTab) => boolean): IndexGroup<RegisterTab>[] =>
  REGISTER_GROUPS.map((g) => ({ label: g.label, items: g.keys.filter(sees).map((key) => ({ key, ...REGISTER_INDEX[key] })) }));

/** The reports from before 2026-12-28. Three of them have a newer one and say so by name. */
export const TAB_INDEX: Record<ReportTab, Info> = {
  orders: { label: "Orders Summary", about: "Orders made and closed, by stage.", icon: ClipboardList },
  delay: { label: "Delay", about: "How many days orders spent in each stage.", icon: Timer },
  money: { label: "Billing And Collection", about: "Billed, received and still to bill.", icon: HandCoins },
  turnover: { label: "Turnover", about: "Orders, bills and payments, side by side.", icon: Percent },
  payments: { label: "Payment Requests", about: "Requests raised, paid and still open.", icon: WalletCards },
  production: { label: "Production Work", about: "Items given out, finished and on hold.", icon: Gauge },
  wastage: { label: "Printing Wastage", about: "Lines marked Reprint or Sample.", icon: Recycle },
  allocation: { label: "Field Work", about: "Field jobs, leave and overtime.", icon: HardHat },
  csm: { label: "Orders By CSM", about: "What each person created.", icon: Users },
  masters: { label: "Master Library Usage", about: "How often each stored name is used.", icon: Library },
  system: { label: "System", about: "WhatsApp messages, changes and logins.", icon: Activity },
  pending: { label: "Pending Orders (Older)", about: "The earlier layout of Pending Orders.", icon: History },
  outstanding: { label: "Outstanding (Older)", about: "The earlier layout of Outstanding.", icon: History },
  printing: { label: "Printing Line By Line", about: "Every line printed, for everyone or one operator.", icon: Printer },
  loss: { label: "Loss (Older)", about: "The earlier layout of Loss Orders.", icon: History },
};

const TAB_GROUPS: { label: string; keys: ReportTab[] }[] = [
  { label: "Orders and money", keys: ["orders", "delay", "money", "turnover", "payments"] },
  { label: "Production and people", keys: ["production", "printing", "wastage", "allocation", "csm"] },
  { label: "App", keys: ["masters", "system"] },
  { label: "Older layouts", keys: ["pending", "outstanding", "loss"] },
];

export const tabGroups = (tabs: readonly ReportTab[]): IndexGroup<ReportTab>[] =>
  TAB_GROUPS.map((g) => ({ label: g.label, items: g.keys.filter((k) => tabs.includes(k)).map((key) => ({ key, ...TAB_INDEX[key] })) }));
