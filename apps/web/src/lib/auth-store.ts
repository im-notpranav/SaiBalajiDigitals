import { useQuery } from "@tanstack/react-query";
import { authApi } from "../api/auth";
import { queryClient } from "./query-client";
import { forgetPushOnSignOut } from "./push";
import { forgetUnsent } from "./chat-unsent";
import { forgetPickedFy } from "./fy";
import { forgetPickedBranch } from "./branch";

export type UserRole = "CSM" | "PRODUCTION" | "ACCOUNTS" | "ADMIN" | "OPERATION_MANAGER" | "PRODUCTION_MANAGER" | "COST_CONTROL_MANAGER" | "OPERATIONS_HEAD" | "PASTER" | "HELPER" | "DRIVER" | "CLIENT" | "DESIGNER" | "TELECALLER" | "BRANCH_MANAGER" | "PETTY_CASH_EXECUTIVE" | "INVENTORY_EXECUTIVE";

/** Pasters, Helpers and Drivers share one mobile-first portal. */
export const FIELD_ROLES: UserRole[] = ["PASTER", "HELPER", "DRIVER"];
/** They see every admin page and change nothing: the whole company, or one branch (owner, 2027-01-02). */
export const isOverseer = (role?: string | null) => role === "OPERATIONS_HEAD" || role === "BRANCH_MANAGER";

/** Operation Manager sees everything an admin sees but may not change orders or billing.
 *  The work-allocation pages (field staff, masters) are the exception: they write there. */
export const isReadOnlyRole = (role?: UserRole | string) => role === "OPERATION_MANAGER" || role === "OPERATIONS_HEAD";

/**
 * The Operations Head (change list 2026-12-12 C): sees every admin page and all the money, but
 * changes and approves nothing. The API refuses their writes; the pages hide the buttons.
 */
export const isViewOnly = (role?: UserRole | string) => role === "OPERATIONS_HEAD";

/** Sees what the Admin sees: the Admin, and the Operations Head (view only). */
export const seesAsAdmin = (role?: UserRole | string) => role === "ADMIN" || role === "OPERATIONS_HEAD";

export interface AuthUser {
  id: number;
  name: string;
  username: string;
  /** The role the session acts in now: the main role, or one picked in the switcher (D16). */
  role: UserRole;
  /** Where the person lands at sign-in. */
  main_role?: UserRole;
  /** Every role the person holds, main role first. More than one shows the role switcher. */
  roles?: UserRole[];
  email?: string | null;
  phone?: string | null;
  /** Turned off WhatsApp messages (in-app notifications still arrive). */
  whatsapp_opt_out?: boolean;
  photo_url?: string | null;
  is_super_admin?: boolean;
  /** The branch this person is held to in this role; sent once a second branch is open. */
  branch?: BranchRef;
  /** For head office: the open branches, to look at one at a time. Sent only when there are several. */
  branches?: BranchRef[];
}

export interface BranchRef {
  id: number;
  name: string;
  code: string;
}

const AUTH_KEY = ["auth", "me"];

/**
 * Who is signed in lives in one place, the /auth/me query. On a change of account everything cached
 * goes too, so nobody sees the last person's orders. A check still on its way is cancelled first,
 * or its out-of-date answer would land on top of the new one.
 */
async function setSignedInUser(user: AuthUser | null) {
  await queryClient.cancelQueries({ queryKey: AUTH_KEY });
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== AUTH_KEY[0] });
  // Nobody finds, or sends, what the last person wrote in chat here.
  if (queryClient.getQueryData<AuthUser | null>(AUTH_KEY)?.id !== user?.id) forgetUnsent();
  queryClient.setQueryData(AUTH_KEY, user);
}

const login = async (username: string, password: string): Promise<AuthUser> => {
  const user: AuthUser = await authApi.login(username, password);
  // Everyone starts in the current financial year (B1).
  forgetPickedFy();
  forgetPickedBranch();
  await setSignedInUser(user);
  return user;
};

const logout = async () => {
  // While still signed in: the server stops sending this person's alerts to this phone.
  await forgetPushOnSignOut();
  await authApi.logout();
  forgetPickedFy();
  forgetPickedBranch();
  await setSignedInUser(null);
};

/** Moves the session to another of the person's roles. Everything cached goes, as on a new sign-in. */
const switchRole = async (role: UserRole): Promise<AuthUser> => {
  const user: AuthUser = await authApi.switchRole(role);
  forgetPickedBranch();
  await setSignedInUser(user);
  return user;
};

export const roleHome: Record<UserRole, string> = {
  CSM: "/employee/dashboard",
  PRODUCTION: "/production/dashboard",
  ACCOUNTS: "/accountant/dashboard",
  ADMIN: "/admin/dashboard",
  // The Production Manager shares the admin portal; its dashboard shows them their own (2026-12-26).
  OPERATION_MANAGER: "/admin/dashboard",
  PRODUCTION_MANAGER: "/prod-manager/dashboard",
  COST_CONTROL_MANAGER: "/cost-control/dashboard",
  DESIGNER: "/designer/dashboard",
  TELECALLER: "/telecaller/dashboard",
  BRANCH_MANAGER: "/admin/overview",
  PETTY_CASH_EXECUTIVE: "/petty/dashboard",
  INVENTORY_EXECUTIVE: "/inventory/dashboard",
  // View only (change list 2026-12-12 C): starts on their own overview.
  OPERATIONS_HEAD: "/admin/overview",
  PASTER: "/field/dashboard",
  HELPER: "/field/dashboard",
  DRIVER: "/field/dashboard",
  CLIENT: "/client/dashboard",
};

const HOME_KEY = "sb-home";
/** The home page of whoever was signed in here last. Only a hint for loading its code early. */
export const lastHome = () => {
  try {
    const to = localStorage.getItem(HOME_KEY);
    return to && Object.values(roleHome).includes(to) ? to : null;
  } catch {
    return null;
  }
};
const rememberHome = (user: AuthUser | null) => {
  try {
    if (user) localStorage.setItem(HOME_KEY, roleHome[user.role]);
  } catch {
    /* only a hint */
  }
  return user;
};

export const useAuth = () => {
  const { data, isLoading } = useQuery<AuthUser | null>({
    queryKey: AUTH_KEY,
    queryFn: () => authApi.getMe().then(rememberHome),
    // A refused check means nobody is signed in. A check that never got an answer means nothing:
    // giving up on it would send a signed-in person on a weak signal to the login page.
    // The same goes for the server being restarted (502, 503).
    retry: (failures, err) => ((err as { response?: { status?: number } }).response?.status ?? 599) >= 500 && failures < 3,
    // Used by nearly every component, so it must not ask the API each time one appears.
    staleTime: 5 * 60_000,
  });

  return { user: data ?? null, login, logout, switchRole, isLoading };
};

/** Where to send a user after sign-in: the page they were sent away from, if it is a
 *  same-site path, otherwise their role's home. The portal guard still bounces a path
 *  that belongs to another role. */
export const postLoginPath = (user: AuthUser, redirect?: string) =>
  redirect && redirect.startsWith("/") && !redirect.startsWith("//") && !redirect.startsWith("/login")
    ? redirect
    : roleHome[user.role];
