import { useAddLink, useLinkParam } from "@/hooks/useLinkParam";
import { useTableTools } from "@/components/common/TableTools";
import { todayIST } from "@/api/allocation";
import { useState } from "react";
import { UserPlus, Search, Loader2 } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { NewPasswordFields, passwordsReady } from "@/components/ui/password-input";
import {
  DeletePermanentlyDialog,
  KEEP_PHOTO,
  PhotoField,
  QuickPhoto,
  USERNAME_PREFIX,
  UsernameField,
  applyPhotoDraft,
  csmCodeOk,
  usernameOk,
  type PhotoDraft,
} from "@/components/users/UserBits";
import { BankDetailsSection, NO_BANK, applyBankDraft, bankProblem, type BankDraft } from "@/components/users/BankDetails";
import { UserSheetButtons } from "@/components/users/UserSheetButtons";
import { apiErrorMessage } from "@/api/allocation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  fetchUsers,
  createUser,
  deleteUser,
  toggleUserStatus,
  updateUser,
  resetUserPassword,
  photoSrc,
  uploadUserPhoto,
  removeUserPhoto,
  type UserRow,
} from "@/api/users";
import { branchesQuery, mayHaveBranch, useOpenBranches, worksInBranch } from "@/api/branches";
import { toast } from "sonner";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { rowOpen } from "@/hooks/useRowLink";
import { ROLES, roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";

const isHead = (u: { role: string }) => mayHaveBranch(u.role);
/** Null for a Petty Cash or Inventory Executive of every branch; left out for the other head office roles. */
const branchToSave = (u: { role: string; branch_id?: number | null }) => (worksInBranch(u.role) ? (u.branch_id ?? undefined) : isHead(u) ? (u.branch_id ?? null) : undefined);

const blankUser = {
  name: "",
  username: USERNAME_PREFIX,
  phone: "",
  email: "",
  password: "",
  confirm: "",
  role: "HELPER" as any,
  extra_roles: [] as string[],
  csm_code: "",
  branch_id: undefined as number | null | undefined,
  shift_in: "",
  shift_out: "",
  shift_from: "",
};

/** Both times of a person's own timing, or none. */
const ownTimingOk = (u: { shift_in?: string | null; shift_out?: string | null }) => !u.shift_in === !u.shift_out;
/** The timing as it is sent: only when it was changed, as a save replaces a change planned for later. */
const ownTimingToSave = (u: { shift_in?: string | null; shift_out?: string | null; shift_from?: string }, was?: { shift_in?: string | null; shift_out?: string | null }) =>
  (u.shift_in || null) === (was?.shift_in || null) && (u.shift_out || null) === (was?.shift_out || null) ? {} : { shift_in: u.shift_in || null, shift_out: u.shift_out || null, shift_from: u.shift_from || todayIST() };
/** The person's own office timing, whatever the role, and the day a change counts from (owner, 2027-01-02). The roles' timing is in Settings. */
function OwnTimingField({ value, was, onChange }: { value: { shift_in?: string | null; shift_out?: string | null; shift_from?: string }; /** As it was before this edit. */ was?: { shift_in?: string | null; shift_out?: string | null }; onChange: (v: { shift_in?: string; shift_out?: string; shift_from?: string }) => void }) {
  const [from, to] = [value.shift_in ?? "", value.shift_out ?? ""];
  const changed = Object.keys(ownTimingToSave(value, was)).length > 0;
  return (
    <div className="grid gap-2">
      <Label>Own attendance timing</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="time" aria-label="Own timing: day begins" className="w-32" value={from} onChange={(e) => onChange({ shift_in: e.target.value, shift_out: to })} />
        <span className="text-sm text-muted-foreground">to</span>
        <Input type="time" aria-label="Own timing: day ends" className="w-32" value={to} onChange={(e) => onChange({ shift_in: from, shift_out: e.target.value })} />
        {(from || to) && <Button type="button" size="sm" variant="ghost" onClick={() => onChange({ shift_in: "", shift_out: "" })}>Clear</Button>}
      </div>
      {changed && <label className="grid gap-1 text-xs font-medium">Counts from<Input type="date" required min="2027-01-02" className="w-44" value={value.shift_from || todayIST()} onChange={(e) => onChange({ shift_from: e.target.value })} /></label>}
      <p className={ownTimingOk(value) ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{!ownTimingOk(value) ? "Give both times, or clear them." : changed ? "Days before this date keep the timing they had. A change planned for later is replaced." : "Optional. Empty: the timing of their role in Settings."}</p>
    </div>
  );
}

/**
 * Combined roles (D16): the person's other roles, ticked in any combination. The main role is
 * where they land at sign-in; the header menu switches to the others.
 */
function ExtraRolesPicker({ main, value, onChange }: { main: string; value: string[]; onChange: (v: string[]) => void }) {
  const others = ROLES.filter((r) => r.value !== main);
  return (
    <div className="grid gap-2">
      <Label>Also works as</Label>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-md border p-2.5">
        {others.map((r) => (
          <label key={r.value} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={value.includes(r.value)}
              onCheckedChange={(on) => onChange(on ? [...value, r.value] : value.filter((v) => v !== r.value))}
            />
            {r.label}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Optional. They switch between roles from the menu under their name.</p>
    </div>
  );
}

/**
 * Where someone in a branch role works. Only open branches are offered, and the one they are in now.
 * A Petty Cash or Inventory Executive works for every branch, or for one.
 */
function BranchField({ value, onChange, head, movingFrom }: { value?: number | null; onChange: (id: number | null) => void; head: boolean; /** The branch a CSM is in now. */ movingFrom?: number }) {
  const { data } = useQuery(branchesQuery);
  const branches = data?.branches ?? [];
  const chosen = value ?? (head ? "all" : branches.find((b) => b.is_default)?.id);
  return (
    <div className="grid gap-2">
      <Label>Branch</Label>
      <Select value={chosen ? String(chosen) : ""} onValueChange={(v) => v && onChange(v === "all" ? null : Number(v))}>
        <SelectTrigger aria-label="Branch"><SelectValue placeholder="Pick a branch" /></SelectTrigger>
        <SelectContent>
          {head && <SelectItem value="all">All branches</SelectItem>}
          {branches.filter((b) => b.is_active || b.id === value).map((b) => (
            <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {movingFrom && value && value !== movingFrom ? <p className="text-xs text-muted-foreground">All the orders this CSM made move to the new branch too.</p> : null}
    </div>
  );
}

/** True when the main role or an extra one is CSM, so the CSM code box shows. */
const isCsmUser = (u: { role: string; extra_roles?: string[] }) => u.role === "CSM" || !!u.extra_roles?.includes("CSM");

/** The edit form: the row, plus the CSM code box and the code it started with. */
type EditDraft = UserRow & { csm_code: string; original_csm_code: string; original_timing: Pick<UserRow, "shift_in" | "shift_out">; shift_from?: string; branch_id?: number | null };

export function UsersPage() {
  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [newUser, setNewUser] = useState(blankUser);
  const [newPhoto, setNewPhoto] = useState<PhotoDraft>(KEEP_PHOTO);
  const [newBank, setNewBank] = useState<BankDraft>(NO_BANK);
  const [editBank, setEditBank] = useState<BankDraft>(NO_BANK);
  const [editUser, setEditUser] = useState<EditDraft | null>(null);
  const [editPhoto, setEditPhoto] = useState<PhotoDraft>(KEEP_PHOTO);
  const [isPwDialogOpen, setIsPwDialogOpen] = useState(false);
  const [pwUser, setPwUser] = useState<any>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);

  const { user: currentUser } = useAuth();

  useLinkParam("find", setQ);
  useAddLink("user", !!currentUser?.is_super_admin, () => setIsDialogOpen(true));

  const queryClient = useQueryClient();
  const { data: usersData, isLoading, error, refetch } = useQuery({ queryKey: ["users"], queryFn: fetchUsers });

  /** A picture change on your own account shows in the top bar too. */
  const refreshUsers = (changedId?: number) => {
    queryClient.invalidateQueries({ queryKey: ["users"] });
    // Field staff made or changed here must show in the job form's people pickers at once.
    queryClient.invalidateQueries({ queryKey: ["field-staff"] });
    if (changedId && changedId === currentUser?.id) queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  };

  const openCreate = (open: boolean) => {
    setIsDialogOpen(open);
    if (!open) {
      setNewPhoto(KEEP_PHOTO);
      setNewBank(NO_BANK);
    }
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      const isCsm = isCsmUser(newUser);
      const { user } = await createUser({
        name: newUser.name.trim(),
        username: newUser.username.trim().toUpperCase(),
        password: newUser.password,
        role: newUser.role,
        extra_roles: newUser.extra_roles.filter((r) => r !== newUser.role),
        phone: newUser.phone.trim(),
        email: newUser.email.trim(),
        csm_code: isCsm ? newUser.csm_code.trim().toUpperCase() : null,
        branch_id: branchToSave(newUser),
        ...ownTimingToSave(newUser),
      });
      // The account exists first; the picture follows, so a failed upload never loses the account.
      const photoError = await applyPhotoDraft(newPhoto, (p) => uploadUserPhoto(user.id, p), () => removeUserPhoto(user.id));
      return { photoError, bankError: await applyBankDraft(user.id, newBank, queryClient) };
    },
    onSuccess: ({ photoError, bankError }) => {
      if (bankError) toast.warning("User created, but the bank details didn't save. Add them from Edit.", { description: bankError });
      if (photoError) toast.warning(`User created, but the picture didn't save: ${photoError}`);
      else if (!bankError) toast.success("User created");
      openCreate(false);
      setNewUser(blankUser);
      refreshUsers();
    },
    onError: (err: any) => toast.error(apiErrorMessage(err, "Failed to create user")),
  });

  const updateMutation = useMutation({
    mutationFn: async (data: EditDraft) => {
      const code = data.csm_code.trim().toUpperCase();
      const codeChanged = isCsmUser(data) && !!code && code !== data.original_csm_code;
      // The box emptied on a CSM who had a code: remove that code.
      const codeRemoved = isCsmUser(data) && !code && !!data.original_csm_code;
      await updateUser(data.id, {
        name: data.name,
        username: data.username.trim().toUpperCase(),
        role: data.role,
        can_manage_client_logins: !!data.can_manage_client_logins,
        extra_roles: (data.extra_roles ?? []).filter((r) => r !== data.role),
        phone: (data.phone ?? "").trim(),
        email: (data.email ?? "").trim(),
        whatsapp_opt_out: !!data.whatsapp_opt_out,
        branch_id: branchToSave(data),
        ...ownTimingToSave(data, data.original_timing),
        ...(codeChanged ? { csm_code: code, replace_csm_code: data.original_csm_code || null } : {}),
        ...(codeRemoved ? { csm_code: null, replace_csm_code: data.original_csm_code } : {}),
      });
      const photoError = await applyPhotoDraft(editPhoto, (p) => uploadUserPhoto(data.id, p), () => removeUserPhoto(data.id));
      return { photoError, bankError: await applyBankDraft(data.id, editBank, queryClient) };
    },
    onSuccess: ({ photoError, bankError }, data) => {
      if (bankError) toast.warning("Saved, but the bank details didn't save.", { description: bankError });
      if (photoError) toast.warning(`Saved, but the picture didn't save: ${photoError}`);
      else if (!bankError) toast.success("User updated successfully");
      setIsEditDialogOpen(false);
      setEditUser(null);
      setEditPhoto(KEEP_PHOTO);
      setEditBank(NO_BANK);
      refreshUsers(data.id);
    },
    onError: (err: any) => toast.error(apiErrorMessage(err, "Failed to update user")),
  });

  const resetPwMutation = useMutation({
    mutationFn: () => resetUserPassword(pwUser.id, newPassword),
    onSuccess: () => {
      toast.success(`Password reset for ${pwUser?.username}`);
      setIsPwDialogOpen(false);
      setPwUser(null);
      setNewPassword("");
      setConfirmPassword("");
    },
    onError: (err: any) => toast.error(friendlyError(err, "Failed to reset password")),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, is_active }: { id: number; is_active: boolean }) => toggleUserStatus(id, is_active),
    onSuccess: ({ user }) => {
      if (user.warning) toast.warning(`${user.name} deactivated`, { description: user.warning, duration: 10000 });
      else toast.success("User status updated");
      queryClient.invalidateQueries({ queryKey: ["users"] });
      queryClient.invalidateQueries({ queryKey: ["field-staff"] });
    },
    onError: (err: any) => {
      toast.error(friendlyError(err, "Failed to update user status"));
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (u: UserRow) => deleteUser(u.id),
    onSuccess: (res, u) => {
      toast.success(res.message);
      setDeleteTarget(null);
      // Off the list at once; the refetch confirms it.
      queryClient.setQueryData<{ users: UserRow[] }>(["users"], (old) => old && { users: old.users.filter((x) => x.id !== u.id) });
      queryClient.invalidateQueries({ queryKey: ["users"] });
      queryClient.invalidateQueries({ queryKey: ["field-staff"] });
    },
    // Open work and the last-admin rule come back as a message saying what to do first.
    onError: (err: any) => toast.error(apiErrorMessage(err, "Could not delete this user")),
  });

  const severalOpen = useOpenBranches().length > 1;
  const users = usersData?.users || [];
  if (isOverseer(currentUser?.role)) return <>
    <PageHeader title="Staff roles" description="Names and assigned roles" />
    {isLoading ? <p>Loading staff…</p> : error ? <button onClick={()=>refetch()}>Retry</button> :
    <div className="surface-panel divide-y">{users.map(u=><div className="flex justify-between gap-3 p-3" key={u.id}>
      <span>{u.name}</span><span>{[u.role,...(u.extra_roles??[])].map(r=>roleLabel(r as UserRow["role"])).join(", ")}</span>
    </div>)}</div>}
  </>;
  const missingDetails = (u: any) => u.is_active && (!u.phone || !u.email);
  const missingCount = users.filter(missingDetails).length;
  const needle = q.trim().toLowerCase();
  // Search by name, username, role, mobile, email or CSM code; narrow by role; always A to Z by name.
  const filtered = users
    .filter(
      (u: UserRow) =>
        (roleFilter === "ALL" || u.role === roleFilter || !!u.extra_roles?.includes(roleFilter)) &&
        (!onlyMissing || missingDetails(u)) &&
        (!needle ||
          `${u.name} ${u.username} ${roleLabel(u.role)} ${u.phone ?? ""} ${u.email ?? ""} ${(u.csmCodes ?? []).map((c) => c.code).join(" ")}`
            .toLowerCase()
            .includes(needle)),
    )
    .sort(
      (a: UserRow, b: UserRow) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) ||
        a.username.localeCompare(b.username, undefined, { sensitivity: "base", numeric: true }),
    );
  const t = useTableTools<UserRow>(filtered, {
    User: (u) => u.name,
    Role: (u) => [u.role, ...(u.extra_roles ?? [])].map((r) => roleLabel(r as UserRow["role"])),
    Status: (u) => (u.is_active ? "Active" : "Inactive"),
    Created: { date: (u) => u.created_at },
  });
  const openEdit = (u: UserRow) => {
    const first = u.csmCodes?.[0]?.code ?? "";
    setEditUser({ ...u, csm_code: first, original_csm_code: first, original_timing: { shift_in: u.shift_in, shift_out: u.shift_out }, branch_id: u.branch?.id });
    setEditPhoto(KEEP_PHOTO);
    setEditBank(NO_BANK);
    setIsEditDialogOpen(true);
  };
  const filtering = !!needle || roleFilter !== "ALL" || onlyMissing;

  const newIsCsm = isCsmUser(newUser);
  const canCreate =
    !!newUser.name.trim() &&
    usernameOk(newUser.username) &&
    !!newUser.phone.trim() &&
    !!newUser.email.trim() &&
    passwordsReady(newUser.password, newUser.confirm) &&
    (!newIsCsm || csmCodeOk(newUser.csm_code)) &&
    ownTimingOk(newUser) &&
    !bankProblem(newBank);

  const editCodes = editUser?.csmCodes ?? [];
  const editCodeOk = !editUser || !isCsmUser(editUser) || !editUser.csm_code.trim() || csmCodeOk(editUser.csm_code);

  return (
    <>
      <PageHeader
        title="User Management"
        description="Deactivate to pause an account. Deleting keeps their history."
        crumbs={[{ label: "Setup" }, { label: "Users" }]}
        actions={
          currentUser?.is_super_admin ? (
            <div className="flex flex-wrap items-center gap-2">
            <UserSheetButtons />
            <Dialog open={isDialogOpen} onOpenChange={openCreate}>
              <DialogTrigger asChild>
                <Button className="rounded-xl">
                  <UserPlus className="mr-2 h-4 w-4" /> New user
                </Button>
              </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create New User</DialogTitle>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <PhotoField name={newUser.name} draft={newPhoto} onChange={setNewPhoto} disabled={createMutation.isPending} />
                <div className="grid gap-2">
                  <Label htmlFor="nu-name">Name</Label>
                  <Input id="nu-name" autoFocus value={newUser.name} onChange={(e) => setNewUser({ ...newUser, name: e.target.value })} />
                </div>
                <UsernameField id="nu-username" value={newUser.username} onChange={(v) => setNewUser({ ...newUser, username: v })} />
                <div className="grid gap-2">
                  <Label>Role</Label>
                  <Select value={newUser.role} onValueChange={(val) => setNewUser({ ...newUser, role: val })}>
                    <SelectTrigger aria-label="Role"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {(worksInBranch(newUser.role) || (isHead(newUser) && severalOpen)) && (
                  <BranchField head={isHead(newUser)} value={newUser.branch_id} onChange={(branch_id) => setNewUser({ ...newUser, branch_id })} />
                )}
                <ExtraRolesPicker
                  main={newUser.role}
                  value={newUser.extra_roles ?? []}
                  onChange={(extra_roles) => setNewUser({ ...newUser, extra_roles })}
                />
                <OwnTimingField value={newUser} onChange={(v) => setNewUser({ ...newUser, ...v })} />
                {newIsCsm && (
                  <div className="grid gap-2">
                    <Label htmlFor="nu-csm-code">CSM code</Label>
                    <Input
                      id="nu-csm-code"
                      value={newUser.csm_code}
                      onChange={(e) => setNewUser({ ...newUser, csm_code: e.target.value.toUpperCase() })}
                      placeholder="e.g. 300"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      maxLength={20}
                    />
                    <p className="text-xs text-muted-foreground">Not the employee code. Letters and numbers only.</p>
                  </div>
                )}
                <div className="grid gap-2">
                  <Label htmlFor="nu-phone">Mobile number</Label>
                  <Input id="nu-phone" type="tel" inputMode="tel" value={newUser.phone} onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })} placeholder="10-digit mobile, e.g. 98765 43210" />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="nu-email">Email</Label>
                  <Input id="nu-email" type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} />
                </div>
                <NewPasswordFields
                  idPrefix="nu"
                  password={newUser.password}
                  confirm={newUser.confirm}
                  onPasswordChange={(v) => setNewUser({ ...newUser, password: v })}
                  onConfirmChange={(v) => setNewUser({ ...newUser, confirm: v })}
                />
                <BankDetailsSection name={newUser.name} draft={newBank} onChange={setNewBank} disabled={createMutation.isPending} />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => openCreate(false)}>Cancel</Button>
                <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending || !canCreate}>
                  {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Create
                </Button>
              </DialogFooter>
              </DialogContent>
            </Dialog>
            </div>
          ) : null
        }
      />

      <Dialog
        open={isEditDialogOpen}
        onOpenChange={(open) => {
          setIsEditDialogOpen(open);
          if (!open) setEditPhoto(KEEP_PHOTO);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
          </DialogHeader>
          {editUser && (
            <div className="grid gap-4 py-4">
              <PhotoField
                name={editUser.name}
                currentSrc={photoSrc(editUser.photo_url)}
                draft={editPhoto}
                onChange={setEditPhoto}
                disabled={updateMutation.isPending}
              />
              <div className="grid gap-2">
                <Label htmlFor="eu-name">Name</Label>
                <Input id="eu-name" value={editUser.name} onChange={(e) => setEditUser({ ...editUser, name: e.target.value })} />
              </div>
              <UsernameField id="eu-username" value={editUser.username} onChange={(v) => setEditUser({ ...editUser, username: v })} />
              <div className="grid gap-2">
                <Label>Role</Label>
                <Select
                  value={editUser.role}
                  onValueChange={(val) => setEditUser({ ...editUser, role: val as EditDraft["role"] })}
                  // Your own role is locked, so you can't move yourself out of the admin portal.
                  disabled={editUser.id === currentUser?.id}
                >
                  <SelectTrigger aria-label="Role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLES.map((r) => (
                      <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
                {(worksInBranch(editUser.role) || (isHead(editUser) && (severalOpen || !!editUser.branch_id))) && (
                  <BranchField head={isHead(editUser)} movingFrom={isCsmUser(editUser) ? editUser.branch?.id : undefined} value={editUser.branch_id} onChange={(branch_id) => setEditUser({ ...editUser, branch_id })} />
                )}
                <ExtraRolesPicker
                  main={editUser.role}
                  value={editUser.extra_roles ?? []}
                  onChange={(extra_roles) => setEditUser({ ...editUser, extra_roles })}
                />
                <OwnTimingField value={editUser} was={editUser.original_timing} onChange={(v) => setEditUser({ ...editUser, ...v })} />
              {(editUser.role === "ADMIN" || editUser.extra_roles?.includes("ADMIN")) && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!editUser.can_manage_client_logins}
                    onChange={e=>setEditUser({...editUser,can_manage_client_logins:e.target.checked})}/>
                  Allow client password resets and client account imports
                </label>
              )}
              {isCsmUser(editUser) && (
                <div className="grid gap-2">
                  <Label htmlFor="eu-csm-code">CSM code</Label>
                  <Input
                    id="eu-csm-code"
                    value={editUser.csm_code}
                    onChange={(e) => setEditUser({ ...editUser, csm_code: e.target.value.toUpperCase() })}
                    placeholder={editCodes.length ? undefined : "Optional, e.g. 300"}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={20}
                    aria-invalid={!editCodeOk || undefined}
                  />
                  <p className={editCodeOk ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
                    {!editCodeOk
                      ? "Letters and numbers only."
                      : editCodes.length > 1
                        ? `Also holds ${editCodes.slice(1).map((c) => c.code).join(", ")}. Change this one, or empty the box to remove it.`
                        : editCodes.length === 1
                          ? editUser.csm_code.trim()
                            ? "Change it, or empty the box to remove it."
                            : `Saving removes code ${editUser.original_csm_code}.`
                          : "No CSM code yet."}
                  </p>
                </div>
              )}
              <div className="grid gap-2">
                <Label htmlFor="eu-phone">Mobile number</Label>
                <Input
                  id="eu-phone"
                  type="tel"
                  inputMode="tel"
                  value={editUser.phone ?? ""}
                  onChange={(e) => setEditUser({ ...editUser, phone: e.target.value })}
                  placeholder="10-digit mobile, e.g. 98765 43210"
                />
                <p className="text-xs text-muted-foreground">Used for WhatsApp notifications.</p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="eu-email">Email</Label>
                <Input id="eu-email" type="email" value={editUser.email ?? ""} onChange={(e) => setEditUser({ ...editUser, email: e.target.value })} />
              </div>
              <BankDetailsSection key={editUser.id} name={editUser.name} userId={editUser.id} draft={editBank} onChange={setEditBank} disabled={updateMutation.isPending} />
              <div className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2">
                <div>
                  <div className="text-sm font-medium">WhatsApp messages</div>
                  <div className="text-xs text-muted-foreground">In-app notifications arrive either way.</div>
                </div>
                <Switch
                  checked={!editUser.whatsapp_opt_out}
                  onCheckedChange={(on) => setEditUser({ ...editUser, whatsapp_opt_out: !on })}
                  aria-label="WhatsApp messages"
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setIsEditDialogOpen(false); setEditPhoto(KEEP_PHOTO); }}>Cancel</Button>
            <Button
              onClick={() => editUser && updateMutation.mutate(editUser)}
              disabled={updateMutation.isPending || !editUser?.name || !editUser || !usernameOk(editUser.username) || !editUser?.phone?.trim() || !editUser?.email?.trim() || !editCodeOk || !ownTimingOk(editUser) || !!bankProblem(editBank)}
            >
              {updateMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isPwDialogOpen} onOpenChange={setIsPwDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset password{pwUser ? ` — ${pwUser.name}` : ""}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <p className="text-sm text-muted-foreground">
              Sets a new password for <strong>@{pwUser?.username}</strong> immediately. They are not asked for
              their old password, so share the new one with them directly.
            </p>
            <NewPasswordFields
              idPrefix="reset"
              password={newPassword}
              confirm={confirmPassword}
              onPasswordChange={setNewPassword}
              onConfirmChange={setConfirmPassword}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsPwDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => resetPwMutation.mutate()} disabled={resetPwMutation.isPending || !passwordsReady(newPassword, confirmPassword)}>
              {resetPwMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reset password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeletePermanentlyDialog
        target={deleteTarget}
        pending={deleteMutation.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
      />

      <div className="surface-panel mb-4 flex flex-wrap items-center gap-3 p-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" placeholder="Search name, username, mobile, email" className="pl-9" />
        </div>
        <Select value={roleFilter} onValueChange={setRoleFilter}>
          <SelectTrigger aria-label="Filter by role" className="w-full sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All roles</SelectItem>
            {ROLES.map((r) => (
              <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(missingCount > 0 || onlyMissing) && (
          <Button variant={onlyMissing ? "secondary" : "outline"} size="sm" onClick={() => setOnlyMissing((v) => !v)}>
            {missingCount} missing mobile or email
          </Button>
        )}
      </div>

      <div className="surface-panel overflow-hidden">
        {isLoading ? (
          <LoadingState bare label="Loading users…" />
        ) : error && !usersData ? (
          <ErrorState bare title="Couldn't load users" error={error} onRetry={() => refetch()} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>User{t.filter("User")}</TableHead>
                <TableHead>Role{t.filter("Role")}</TableHead>
                <TableHead>Status{t.filter("Status")}</TableHead>
                <TableHead>Created{t.filter("Created")}</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.map((u) => (
                <TableRow key={u.id} {...rowOpen(currentUser?.is_super_admin && (() => openEdit(u)))}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {/* The super admin changes anyone's picture, his own included, with one click. */}
                      <QuickPhoto
                        name={u.name}
                        src={photoSrc(u.photo_url)}
                        editable={!!currentUser?.is_super_admin}
                        onSave={async (picture) => {
                          await uploadUserPhoto(u.id, picture);
                          refreshUsers(u.id);
                        }}
                      />
                      <div>
                        <div className="font-semibold">{u.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {u.username}
                          {u.csmCodes?.length ? ` · CSM ${u.csmCodes.map((c) => c.code).join(", ")}` : ""}
                          {" · "}
                          {u.phone ? u.phone : <span className="text-warning">no phone</span>}
                          {" · "}
                          {u.email ? <span className="as-typed">{u.email}</span> : <span className="text-warning">no email</span>}
                          {u.whatsapp_opt_out && " · WhatsApp off"}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{roleLabel(u.role)}</Badge>
                      {u.branch && severalOpen && <span className="text-xs text-muted-foreground">{u.branch.name}</span>}
                      {(u.extra_roles ?? []).map((r) => (
                        <Badge key={r} variant="outline" className="border-dashed text-muted-foreground" title="Also works as">+ {roleLabel(r)}</Badge>
                      ))}
                      {u.is_super_admin && (
                        <Badge className="bg-rose-500/10 text-rose-500 hover:bg-rose-500/20 capitalize border-rose-500/20">
                          Super Admin
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {u.is_active ? (
                      <Badge className="bg-success/15 text-success hover:bg-success/20">Active</Badge>
                    ) : (
                      <Badge variant="secondary">Inactive</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {u.created_at ? new Date(u.created_at).toLocaleDateString() : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    {currentUser?.is_super_admin && (
                      <Button variant="ghost" size="sm" onClick={() => openEdit(u)}>Edit</Button>
                    )}
                    {currentUser?.is_super_admin && (
                      <Button variant="ghost" size="sm" onClick={() => {
                        setPwUser(u);
                        setNewPassword("");
                        setConfirmPassword("");
                        setIsPwDialogOpen(true);
                      }}>Password</Button>
                    )}
                    {/* Switching accounts off is the super admin's, like creating them (D-01). */}
                    {currentUser?.is_super_admin && !u.is_super_admin && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className={u.is_active ? "text-destructive" : "text-success"}
                        onClick={() => toggleMutation.mutate({ id: u.id, is_active: !u.is_active })}
                        disabled={toggleMutation.isPending}
                      >
                        {u.is_active ? "Deactivate" : "Reactivate"}
                      </Button>
                    )}
                    {/* So is deleting for good (D-01); never yourself or the super admin. */}
                    {currentUser?.is_super_admin && !u.is_super_admin && u.id !== currentUser.id && (
                      <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDeleteTarget(u)}>
                        Delete
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {t.rows.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                    {filtering ? "No users match these filters." : "No users yet."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </div>
    </>
  );
}
