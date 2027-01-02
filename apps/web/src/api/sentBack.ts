import { useQuery, type QueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { BankInput } from "./banks";
import type { LineEditPayload, ReprintItem } from "./changeRequests";
import type { CreditKind } from "./creditNotes";
import type { MasterKind } from "./masterLibrary";

/**
 * What an approver sent back to the signed-in person (owner, 2027-01-01): what to correct, and what
 * they had asked for, so its own form opens filled in.
 */

/** What each form takes, by where the request lives. */
export interface SentBackAsk {
  change: { kind: string; order_id: number; reason: string; payload: LineEditPayload | null; other_order: { id: number; order_no: string } | null };
  adjustment: { order_id: number; type: "ExtraAmount" | "LessAmount"; amount: number; reason: string; order_store_id: number };
  line_remark: { order_id: number; item_id: number; type: string; reason: string; urgent: boolean; reprint_item: ReprintItem | null };
  low_rate: { order_id: number; reason: string; lines: { id: number; s_no: number; media: string; store: string; asked: number; rate: number }[] };
  rate_card: { client_id: number; client_name: string; note: string; rates: { media: string; rate: number; effective_from: string }[] };
  name: { kind: MasterKind; name: string; note: string; details: Record<string, unknown>; same_as_id: number | null };
  client_access: { client_id: number; client_name: string; reason: string };
  order_block: { client_name: string; reason: string };
  close_short: { order_id: number; reason: string };
  lump_sum: { client_name: string; csm_user_id: number | null; store_name: string; location: string; description: string; amount: number; po_number: string };
  credit_note: { invoice_id: number; invoice_no: string; order_id: number; kind: CreditKind; amount: number; reason: string; can_rebill: boolean; lines: { order_item_id: number; amount: number }[]; /** How many were attached: they go along. */ files: number; note_no: string; issued_on: string; tax_amount: number };
  payment_claim: { claim_id: number; order_id: number };
  csm_day: { kind: "VISIT" | "NO_UNIFORM"; day: string; reason: string; client_name: string; area: string };
  csm_leave: { from: string; to: string; reason: string; urgent: boolean; cover_id: number | null };
  leave: { from: string; to: string; reason: string };
  /** `name`, with `user_id` or `number`, when it was asked for someone else. */
  attendance: { kind: "TIMES" | "FULL_DAY" | "LEAVE" | "LATE" | "EARLY"; day: string; to_day: string; in_time: string; out_time: string; reason: string; name: string | null; user_id: number | null; number: string | null };
  overtime: { start_time: string; end_time: string; remarks: string };
  custom_job: { name: string; area_name: string; work_details: string; work_date: string };
  chat_group: { name: string; members: { id: number; name: string }[]; auto_roles: string[] };
  bank: BankInput;
}
export type SentBackSource = keyof SentBackAsk;

interface Common {
  id: number;
  label: string;
  title: string;
  client: string | null;
  order: { id: number; order_no: string } | null;
  note: string;
  returned_by: string | null;
  returned_at: string;
  asked: string;
}
/** One that can be sent again. */
export type Again<S extends SentBackSource = SentBackSource> = { [K in S]: Common & { source: K; ask: SentBackAsk[K] } }[S];
/** Without `ask`, what it was about has changed since, so it can only be dropped. */
export type SentBack = Again | (Common & { source: SentBackSource; ask: null });

const BASE = "/my-requests/returns";
export const sentBackKey = ["my-requests", "sent-back"] as const;
export const useSentBack = (enabled = true) => useQuery({ enabled, queryKey: sentBackKey, queryFn: () => apiFetch<{ returns: SentBack[] }>(BASE), refetchInterval: 60_000 });
export const dropSentBack = (id: number) => apiFetch<{ ok: true }>(`${BASE}/${id}/drop`, { method: "POST" });

/** Sends one again when its own ask has no place for it. Every other kind carries `return_id` in its ask. */
type AgainBody = {
  adjustment: { order_store_id: number; type: string; amount: number; reason: string };
  line_remark: { type: string; reason: string; urgent?: boolean; reprint_item?: ReprintItem };
  close_short: { reason: string };
  low_rate: { reason: string; rates: { id: number; rate: number }[] };
  rate_card: { note: string | null; rates: { media: string; rate: number; effective_from?: string }[] };
  overtime: { remarks: string };
};
export const sendAgain = <S extends keyof AgainBody>(back: Again<S>, data: AgainBody[S]) => apiFetch<unknown>(`${BASE}/${back.id}/again`, { method: "POST", data });

/** After one is sent again or dropped: the list, the log and the counts. */
export const refreshSentBack = (qc: QueryClient) => {
  for (const key of ["my-requests", "approvals", "pending-tasks", "notifications"]) void qc.invalidateQueries({ queryKey: [key] });
};
