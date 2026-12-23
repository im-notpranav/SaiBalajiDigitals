import { useState } from "react";
import { useAuth } from "./auth-store";

export type OrderView = "simple" | "detailed";

/**
 * How an order's lines are shown (owner, 2026-12-23): Simple is every line in one table with its
 * store number, Detailed is store by store. Operators start on Simple, everyone else on Detailed;
 * the choice is remembered for this person on this device.
 */
export function useOrderView(role?: string): [OrderView, (v: OrderView) => void] {
  const { user } = useAuth();
  const key = `sb-order-view:${user?.id ?? "anyone"}`;
  const [view, setView] = useState<OrderView>(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(key);
    } catch {
      /* storage may be off; the role's own view is used */
    }
    return saved === "simple" || saved === "detailed" ? saved : role === "PRODUCTION" ? "simple" : "detailed";
  });
  return [
    view,
    (v) => {
      setView(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* it still changes for now */
      }
    },
  ];
}
