import { apiFetch } from "./client";
import type { AreaLocality, JobStore, WorkJob } from "./allocation";

/**
 * Route Plan (D19): one date, one team, several orders in visit order. Each stop is saved as an
 * ordinary job; the first stop holds the team's calendar and the later ones share the day.
 */

export interface RouteStopInput {
  order_id: number;
  /** The stores this stop covers; none means the whole order. */
  store_ids?: number[];
  /** Left out, the API takes the area from the store location when it is a listed area. */
  area_name?: string | null;
  locality?: AreaLocality | null;
  work_details?: string | null;
  instructions?: string | null;
  /** The grid tag (e.g. CN). */
  extra_tag?: string | null;
  /** Left out, the API uses the order's creator when they are a CSM. */
  csm_user_id?: number | null;
}

export interface RoutePlanInput {
  /** YYYY-MM-DD. */
  date: string;
  member_ids: number[];
  member_roles?: Record<number, import("./allocation").FieldRole>;
  sub_vendor_name?: string | null;
  sub_vendor_phone?: string | null;
  /** Two to fifteen stops, in the order the team visits them. */
  stops: RouteStopInput[];
  /** Book the team even if they already have other work that day. */
  allow_double_booking?: boolean;
}

/** A saved stop: an ordinary job with its plan and its place in the visit order. */
export type RouteJob = WorkJob & { route_plan_id: number | null; route_seq: number | null };

export interface RoutePlanResult {
  route_plan_id: number;
  jobs: RouteJob[];
}

export interface RouteSuggestion {
  id: number;
  order_no: string;
  client_name: string;
  csm_name: string | null;
  /** "area" when a store sits in the first stop's area, "district" when only in its district. */
  match: "area" | "district";
  /** Production is done on every assigned item. */
  ready: boolean;
  /** The order's stores not installed yet. */
  stores: JobStore[];
}

export interface RouteSuggestions {
  /** The first stop's area, or null when none of its stores is at a listed area. */
  area: string | null;
  district: string | null;
  orders: RouteSuggestion[];
}

export const createRoutePlan = (data: RoutePlanInput) =>
  apiFetch<RoutePlanResult>("/work-jobs/route-plan", { method: "POST", data });

/** Other open orders near the first stop's order, leaving out the orders already on the plan. */
export const fetchRouteSuggestions = (orderId: number, exclude: number[] = []) => {
  const params = new URLSearchParams({ order_id: String(orderId) });
  if (exclude.length) params.set("exclude", exclude.join(","));
  return apiFetch<RouteSuggestions>(`/work-jobs/route-suggestions?${params.toString()}`);
};
