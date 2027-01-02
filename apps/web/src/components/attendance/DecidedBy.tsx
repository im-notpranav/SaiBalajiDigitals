/** Who approved or rejected something, and what they wrote with it (owner, 2027-01-02). */
export function DecidedBy({ of: r }: { of: { status: string; sent_back?: boolean; decider?: { name: string } | null; decision_note?: string | null } }) {
  const how = r.sent_back ? "Sent back" : r.status === "APPROVED" ? "Approved" : r.status === "REJECTED" ? "Rejected" : null;
  if (!how || !r.decider) return r.decision_note ? <span className="as-typed block text-xs">{r.decision_note}</span> : null;
  return (
    <span className="block text-xs">
      {how} by <strong>{r.decider.name}</strong>
      {r.decision_note && <>: <span className="as-typed">{r.decision_note}</span></>}
    </span>
  );
}
