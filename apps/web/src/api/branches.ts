import { apiFetch } from "./client";

/** A branch of the company (owner, 2026-12-29). */
export interface Branch {
  id: number;
  name: string;
  /** Short tag beside its orders: HYD, VJA, BLR. */
  code: string;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  is_default: boolean;
  /** People, machines and vehicles in use there. */
  staff: number;
  machines: number;
  vehicles: number;
}

export const branchesQuery = {
  queryKey: ["branches"],
  queryFn: () => apiFetch<{ branches: Branch[] }>("/branches"),
};

export const saveBranch = (id: number, data: { name: string; address: string; phone: string }) =>
  apiFetch<{ branch: Branch }>(`/branches/${id}`, { method: "PATCH", data });

/** People in these roles work in a branch; everyone else is head office. The API's copy is in utils/branches.ts. */
const BRANCH_ROLES = ["CSM", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "PRODUCTION", "DESIGNER", "PASTER", "HELPER", "DRIVER"];
export const worksInBranch = (role: string) => BRANCH_ROLES.includes(role);
