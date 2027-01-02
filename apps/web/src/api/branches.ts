import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth-store";
import { apiFetch } from "./client";

/** A branch of the company (owner, 2026-12-29). */
export interface Branch {
  id: number;
  name: string;
  /** Short tag beside its orders: HYD, VJA, BLR. */
  code: string;
  address: string | null;
  phone: string | null;
  /** Where the office is; a CSM's login farther away than this is marked. */
  office_lat: number | null;
  office_lng: number | null;
  office_radius_m: number;
  is_active: boolean;
  is_default: boolean;
  /** People, machines and vehicles in use there. */
  staff: number;
  machines: number;
  vehicles: number;
  /** What an open branch still has to be given before it can take work. */
  needs?: string[];
}

export const branchesQuery = {
  queryKey: ["branches"],
  queryFn: () => apiFetch<{ branches: Branch[] }>("/branches"),
};

/** The branches in use, for a head office form to offer; nobody but the admin may read them. */
export function useOpenBranches(): Branch[] {
  const isAdmin = useAuth().user?.role === "ADMIN";
  const { data } = useQuery({ ...branchesQuery, enabled: isAdmin, staleTime: 60_000 });
  return (data?.branches ?? []).filter((b) => b.is_active);
}

/** Opens a branch, or closes one with no staff and no open orders. The super admin's alone. */
export const setBranchOpen = (id: number, open: boolean) => apiFetch<{ branch: Branch }>(`/branches/${id}/${open ? "open" : "close"}`, { method: "POST" });

export const saveBranch = (id: number, data: Partial<Pick<Branch, "name" | "address" | "phone" | "office_lat" | "office_lng" | "office_radius_m">>) =>
  apiFetch<{ branch: Branch }>(`/branches/${id}`, { method: "PATCH", data });

/** People in these roles work in a branch; everyone else is head office. The API's copy is in utils/branches.ts. */
const BRANCH_ROLES = ["CSM", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "PRODUCTION", "DESIGNER", "PASTER", "HELPER", "DRIVER", "BRANCH_MANAGER"];
/** Head office roles that may be put in one branch; without one they work for every branch. */
export const mayHaveBranch = (role: string) => role === "PETTY_CASH_EXECUTIVE" || role === "INVENTORY_EXECUTIVE";
export const worksInBranch = (role: string) => BRANCH_ROLES.includes(role);
