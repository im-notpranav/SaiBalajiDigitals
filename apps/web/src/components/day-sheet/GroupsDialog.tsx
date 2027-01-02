import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { fetchGroups, saveGroup } from "@/api/daySheets";
import { TableSearch } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { roleLabel, ROLES } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { isGroupLink } from "@/lib/share-picture";
import { askConfirm } from "@/lib/title-case";
import { Chip } from "./Chip";

/**
 * Which WhatsApp group each person sends the day sheet to (owner, 2027-01-02). The Admin ticks people,
 * or a whole role at once, and gives all of them one group. Someone with none still shares, and
 * picks the group in WhatsApp.
 */
export function GroupsDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["day-sheets", "groups"], queryFn: fetchGroups });
  const [picked, setPicked] = useState<number[]>([]);
  const [show, setShow] = useState<"all" | "none">("all");
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [link, setLink] = useState("");

  const people = data?.people ?? [];
  const without = people.filter((p) => !p.link);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (show === "none" ? without : people).filter((p) => words.every((w) => `${p.name} ${roleLabel(p.role)} ${p.group ?? ""}`.toLowerCase().includes(w)));
  const roles = ROLES.map((r) => ({ ...r, ids: people.filter((p) => p.roles.includes(r.value)).map((p) => p.id) })).filter((r) => r.ids.length);
  const has = (ids: number[]) => ids.every((id) => picked.includes(id));
  const toggle = (ids: number[]) => setPicked((c) => (ids.every((id) => c.includes(id)) ? c.filter((id) => !ids.includes(id)) : [...new Set([...c, ...ids])]));
  const shownIds = shown.map((p) => p.id);

  // Copied from some phones, the link comes without its first part.
  const full = /^chat\.whatsapp\.com\//i.test(link.trim()) ? `https://${link.trim()}` : link.trim();
  const wrong = !!full && !isGroupLink(full);
  const many = `${picked.length} ${picked.length === 1 ? "person" : "people"}`;

  const save = useMutation({
    mutationFn: (take: boolean) => saveGroup({ user_ids: picked, name: take ? null : name.trim(), link: take ? null : full }),
    onSuccess: ({ people: n }, take) => {
      toast.success(`${take ? "Group removed from" : "Group saved for"} ${n} ${n === 1 ? "person" : "people"}`);
      setPicked([]);
      setName("");
      setLink("");
      return qc.invalidateQueries({ queryKey: ["day-sheets"] });
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save it")),
  });
  const ready = picked.length > 0 && !!name.trim() && isGroupLink(full) && !save.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) save.mutate(false);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>WhatsApp Groups</DialogTitle>
          <DialogDescription>Tick people or a whole role, give the group, and save it for all of them. Their day sheet then opens that group when it is shared.</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : (
          <form onSubmit={submit} className="grid min-w-0 gap-3">
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Everyone who is</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Roles">
                {roles.map((r) => <Chip key={r.value} on={has(r.ids)} onClick={() => toggle(r.ids)}>{r.label} ({r.ids.length})</Chip>)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ViewTabs label="People shown" views={[{ key: "all", label: "Everyone" }, { key: "none", label: "No Group" }]} value={show} counts={{ all: people.length, none: without.length }} onChange={setShow} />
              <TableSearch value={query} onChange={setQuery} placeholder="Search name, role or group" className="min-w-0 flex-1 basis-48" />
            </div>
            <div className="overflow-hidden rounded-lg border">
              <label className="flex min-h-10 cursor-pointer items-center gap-2.5 border-b bg-primary/10 px-3 text-sm font-semibold text-primary">
                <Checkbox checked={shownIds.length > 0 && has(shownIds)} disabled={!shownIds.length} onCheckedChange={() => toggle(shownIds)} />
                All In This List <span className="ml-auto text-xs font-normal">{many} ticked</span>
              </label>
              <ul className="max-h-56 divide-y overflow-y-auto">
                {shown.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">{show === "none" && !words.length ? "Everyone has a group." : "Nothing matches."}</li>}
                {shown.map((p) => (
                  <li key={p.id} className="flex items-center gap-2 px-3 text-sm hover:bg-muted/50">
                    <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                      <Checkbox checked={picked.includes(p.id)} onCheckedChange={() => toggle([p.id])} />
                      <span className="min-w-0 truncate font-medium">{p.name}</span>
                      <span className="hidden truncate text-xs text-muted-foreground sm:inline">{roleLabel(p.role)}</span>
                    </label>
                    {p.link ? (
                      // Fills the boxes below, to give others the same group or to correct it.
                      <button type="button" className="as-typed max-w-[45%] shrink-0 truncate rounded px-1 py-1.5 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Use the group ${p.group} below`} onClick={() => { setName(p.group ?? ""); setLink(p.link ?? ""); }}>
                        {p.group}
                      </button>
                    ) : (
                      <span className="shrink-0 rounded-full bg-brand-orange/15 px-2 py-0.5 text-[11px] font-medium text-brand-orange">No Group</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-1.5"><Label htmlFor="wg-name">Group Name *</Label><Input id="wg-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></div>
              <div className="grid content-start gap-1.5">
                <Label htmlFor="wg-link">Invite Link *</Label>
                <Input id="wg-link" value={link} onChange={(e) => setLink(e.target.value)} maxLength={200} inputMode="url" autoCapitalize="none" placeholder="https://chat.whatsapp.com/…" className="as-typed" aria-invalid={wrong} aria-describedby="wg-help" />
              </div>
            </div>
            <p id="wg-help" className={wrong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {wrong ? "That is not a WhatsApp group link. " : ""}In WhatsApp, open the group, then Invite To Group Via Link, then Copy Link. Press a group&rsquo;s name in the list to use it again.
            </p>
            <DialogFooter className="gap-2 sm:space-x-0">
              <Button type="button" variant="outline" onClick={onClose}>Close</Button>
              <Button type="button" variant="outline" className="text-destructive" disabled={!people.some((p) => p.link && picked.includes(p.id)) || save.isPending} onClick={() => { if (askConfirm(`Take the group away from ${many}?`)) save.mutate(true); }}>Remove Group</Button>
              <Button type="submit" disabled={!ready}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} {picked.length ? `Save For ${many}` : "Save"}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
