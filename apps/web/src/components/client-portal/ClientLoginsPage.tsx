import { shownName } from "@/lib/proper-name";
import { NameText } from "@/components/common/NameText";
import { askConfirm } from "@/lib/title-case";
import { useAddLink } from "@/hooks/useLinkParam";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { apiFetch, apiDownload } from "@/api/client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchClientLogins, saveClientLogin, type ClientLogin } from "@/api/clientPortal";
import { fetchQuotationOptions } from "@/api/quotations";
import { friendlyError } from "@/lib/friendly-error";
import { FixThis, type RowProblem } from "@/components/uploads/FixThis";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { useAuth } from "@/lib/auth-store";

/**
 * Client logins (owner, 2026-12-16). Each login belongs to one client and opens only the client
 * portal: that client's orders, where each line is, and its own bills. No rates or order value.
 */
export function ClientLoginsPage() {
  const { user } = useAuth();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["client-logins"],
    queryFn: fetchClientLogins,
  });
  const [editing, setEditing] = useState<ClientLogin | "new" | null>(null);
  const canEdit = user?.role === "ADMIN";
  useAddLink("client-login", canEdit, () => setEditing("new"));

  return (
    <>
      <PageHeader
        title="Client Logins"
        description="Logins for your clients. Each one sees only its own company's orders, their progress and its own bills, without rates or order value."
        crumbs={[{ label: "Client Logins" }]}
        actions={
          canEdit && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus className="mr-1.5 h-4 w-4" />
              New login
            </Button>
          )
        }
      />
      {canEdit && <AccountTools privileged={!!data?.privileged} refresh={()=>void refetch()} />}
      {isLoading ? (
        <LoadingState />
      ) : isError && !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data?.logins.length ? (
        <EmptyState
          icon={KeyRound}
          title="No client logins yet"
          description="Make one so a client can follow their orders."
        />
      ) : (
        <div className="surface-panel divide-y">
          {data.logins.map((l) => (
            <div key={l.id} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {l.client?.name ? <NameText>{l.client?.name}</NameText> : "No client"}{" "}
                  {!l.is_active && <span className="text-xs text-destructive">· Off</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {l.name} · {l.username}
                  {l.client?.code && l.client.code !== l.username ? ` · client ${l.client.code}` : ""}
                  {l.phone ? ` · ${l.phone}` : ""}
                  {l.last_login_at
                    ? ` · last in ${new Date(l.last_login_at).toLocaleDateString("en-IN")}`
                    : " · never signed in"}
                </p>
              </div>
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => setEditing(l)}>
                  <Pencil className="mr-1.5 h-4 w-4" />
                  Edit
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && (
        <LoginDialog privileged={!!data?.privileged} login={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function LoginDialog({ privileged, login, onClose }: { privileged:boolean; login: ClientLogin | null; onClose: () => void }) {
  const short = useShortClient();
  const qc = useQueryClient();
  const { data: opts } = useQuery({
    queryKey: ["quotation-options"],
    queryFn: fetchQuotationOptions,
  });
  const [clientId, setClientId] = useState(login?.client?.id ?? 0);
  const code = login?.client?.code ?? opts?.clients.find((c) => c.id === clientId)?.code ?? null;
  const [name, setName] = useState(login?.name ?? "");
  const [username, setUsername] = useState(login?.username ?? "");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState(login?.phone ?? "");
  const [email, setEmail] = useState(login?.email ?? "");
  const [active, setActive] = useState(login?.is_active ?? true);
  const save = useMutation({
    mutationFn: () =>
      saveClientLogin(login?.id ?? null, {
        client_id: clientId,
        name,
        username,
        ...(password ? { password } : {}),
        phone: phone || null,
        email: email || null,
        is_active: active,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client-logins"] });
      toast.success(
        login ? "Login saved." : "Login made. Share the username and password with the client.",
      );
      onClose();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{login ? "Edit client login" : "New client login"}</DialogTitle>
          <DialogDescription>The login sees only this client's orders and bills.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="cl-client">Client</Label>
            <select
              id="cl-client" disabled={!!login}
              className="h-10 rounded-md border bg-background px-3 text-sm"
              value={clientId}
              onChange={(e) => setClientId(Number(e.target.value))}
              required
            >
              <option value={0} disabled>
                Pick the client
              </option>
              {opts?.clients.map((c) => (
                <option key={c.id} value={c.id} className="as-typed">
                  {shownName(short(c.name))}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cl-name">Person's name</Label>
            <Input id="cl-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cl-user">Username</Label>
            <Input
              id="cl-user"
              value={username}
              placeholder={code ?? undefined}
              aria-describedby={code ? "cl-user-hint" : undefined}
              onChange={(e) => setUsername(e.target.value.toUpperCase())}
              required
            />
            {code && (
              <p id="cl-user-hint" className="text-xs text-muted-foreground">
                Client number {code}
                {username !== code && (
                  <button type="button" className="ml-2 font-medium text-primary hover:underline" onClick={() => setUsername(code)}>
                    Use it
                  </button>
                )}
              </p>
            )}
          </div>
          {login && <p className="text-sm text-muted-foreground">Changing company? Switch off this login and create a new one.</p>}
          {(!login || privileged) && <div className="grid gap-1.5">
            <Label htmlFor="cl-pass">
              {login ? "New password (leave empty to keep)" : "Password"}
            </Label>
            <PasswordInput
              id="cl-pass"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              required={!login}
              autoComplete="new-password"
            />
          </div>}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cl-phone">Phone</Label>
              <Input id="cl-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cl-email">Email</Label>
              <Input
                id="cl-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>
          {login && (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={active} onCheckedChange={setActive} />
              Login on
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!clientId || save.isPending}>
              {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}


interface LoginCheck {count:number;errors:RowProblem[];wrong_rows:number}

function AccountTools({privileged,refresh}:{privileged:boolean;refresh:()=>void}) {
  const [open,setOpen]=useState(false);
  const {data,refetch,isError}=useQuery({
    queryKey:["client-logins","unlinked"],
    queryFn:()=>apiFetch<{orders:{id:number;client_name:string;order_no:string}[]}>("/client-portal/unlinked")
  });
  const {data:opts}=useQuery({queryKey:["quotation-options"],queryFn:fetchQuotationOptions,enabled:open});
  const fix=useSheetFix("CLIENT_LOGINS",{text:true});
  const savedFix=useSavedFix("CLIENT_LOGINS");
  const [checked,setChecked]=useState<LoginCheck|null>(null);
  // Checked first and created on a second press, so a wrong row is corrected here (2026-12-25).
  const bulk=useMutation({
    mutationFn:async({from,preview}:{from:File|FullUploadFix|null;preview:boolean})=>{
      if(!from && fix.isEmpty(1)) return null;
      const file=!from?await fix.toFile():from instanceof File?await fix.open(from,all=>all.slice(0,1)):await fix.resume(from);
      return {preview,...await apiFetch<LoginCheck>("/client-portal/import"+(preview?"?preview=1":""),{method:"POST",data:file,headers:{"Content-Type":"application/octet-stream"}})};
    },
    onSuccess:r=>{
      if(r?.preview){setChecked(r); fix.checked(r.wrong_rows); return}
      if(r){toast.success(r.count+" logins created."); refresh()}
      void fix.finish(); setChecked(null);
    },
    onError:(e,v)=>{
      if(v.from instanceof File){void fix.finish(); setChecked(null)}
      toast.error(friendlyError(e));
    },
  });
  const resumed=useRef(0);
  useEffect(()=>{
    if(!privileged||!savedFix||resumed.current===savedFix.id) return;
    resumed.current=savedFix.id;
    bulk.mutate({from:savedFix,preview:true});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[privileged,savedFix]);
  const link=useMutation({
    mutationFn:({id,client_id,client_name}:{id:number;client_id:number;client_name:string})=>apiFetch("/client-portal/unlinked/"+id,{method:"POST",data:{client_id,client_name}}),
    onSuccess:()=>{toast.success("Company confirmed.");void refetch()},
    onError:e=>toast.error(friendlyError(e)),
  });
  return <section className="surface-panel mb-4 space-y-3 p-4 text-sm">
    <div className="flex flex-wrap gap-3">
      <Button variant="outline" size="sm" onClick={()=>apiDownload("/client-portal/export").catch(e=>toast.error(friendlyError(e)))}>Export client logins</Button>
      {!!data?.orders.length && <Button size="sm" variant="outline" onClick={()=>setOpen(!open)}>{open?"Hide review":"Review unlinked orders"}</Button>}
      {isError && <Button size="sm" onClick={()=>refetch()}>Retry unlinked orders</Button>}
    </div>
    {privileged && <label className="block space-y-2">
      <span>To create up to 500 logins, export the workbook, replace all data rows with new logins and enter initial passwords. Existing usernames will be refused.</span>
      <Input type="file" accept=".xlsx" disabled={bulk.isPending} onChange={e=>{
        const file=e.target.files?.[0]; e.target.value="";
        if(file) bulk.mutate({from:file,preview:true});
      }}/>
      {bulk.isPending && <span>Working…</span>}
    </label>}
    {privileged && checked && <div className="space-y-3">
      <FixThis fix={fix} problems={checked.errors} wrongRows={checked.wrong_rows} checking={bulk.isPending}
        onCheck={()=>bulk.mutate({from:null,preview:true})} blocks="No login is created until every row here is right."/>
      <div className="flex flex-wrap items-center gap-2">
        <span><span className="as-typed">{fix.fileName}</span>: {checked.count} login{checked.count===1?"":"s"} ready</span>
        <Button size="sm" disabled={bulk.isPending||checked.wrong_rows>0||!checked.count} onClick={()=>bulk.mutate({from:null,preview:false})}>Create {checked.count} login{checked.count===1?"":"s"}</Button>
        <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={()=>{fix.close(); setChecked(null)}}>Cancel</Button>
      </div>
    </div>}
    {open && <div>
      <p>Orders without a confirmed company stay hidden from clients. Review up to 50 at a time.</p>
      {data?.orders.map(o=><form key={o.id} className="flex flex-wrap items-center gap-2 border-t py-2" onSubmit={e=>{
        e.preventDefault();
        const select=e.currentTarget.elements.namedItem("company") as HTMLSelectElement;
        if(askConfirm("Show "+o.order_no+" to "+select.selectedOptions[0].text+"?")) link.mutate({id:o.id,client_id:Number(select.value),client_name:o.client_name});
      }}>
        <span>{o.order_no} · <ClientName name={o.client_name} /></span>
        <select required name="company" aria-label={"Company for "+o.order_no} className="max-w-full rounded border bg-background p-2">
          <option value="">Confirm company</option>
          {opts?.clients.map(c=><option key={c.id} value={c.id}>{c.name} (#{c.id})</option>)}
        </select>
        <Button size="sm" disabled={link.isPending}>Link order</Button>
      </form>)}
    </div>}
  </section>
}
