import { searchClientNames as orderClients } from "@/api/nameRequests";
import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, ExternalLink, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-store";
import { useShortClient } from "@/components/common/ClientName";
import { useDebounce } from "@/hooks/use-debounce";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiErrorMessage } from "@/api/allocation";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DetailFields, EMPTY_DETAILS, clientDetailsOk, clientMissing, locationMissing, mobileBad, detailsBody, emailBad, mediaProblem, type Details } from "@/components/master-library/DetailFields";
import {
  MASTER_KIND_LABELS,
  REQUEST_SENT,
  requestMasterName,
  searchNames,
  type MasterKind,
  type PickOption,
} from "@/api/nameRequests";

/**
 * Pick-lists for client, media and store location. Only the admin adds these names (Master
 * Library), so a CSM can pick a name but never type a new one; a missing name is asked for
 * from the end of the list. The list is searched on the server and runs A to Z.
 */

interface PickProps {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  id?: string;
  standard?: boolean;
  disabled?: boolean;
  /** Keep a name just asked for in the box, for a form that can be saved as a draft. */
  keepAsked?: boolean;
}

const pickKey = (kind: MasterKind, search: string) => ["master-pick", kind, search.trim().toLowerCase()] as const;

function MasterCombobox({ keepAsked, standard, kind, value, onChange, className, id, disabled, placeholder }: PickProps & { kind: MasterKind; placeholder: string }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const short = useShortClient();
  /** Clients read by short name in every list; the value picked is still the full name. */
  const label = (name: string) => (kind === "CLIENT" ? short(name) : name);
  /** Media names are long and often differ only at the end, so they wrap instead of being cut. */
  const wraps = kind === "MEDIA";
  const isAdmin = user?.role === "ADMIN";
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  /** Set as the request dialog opens, so the closing list does not pull the focus back. */
  const askingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounced = useDebounce(search, 250);

  const { data: options = [], isFetching } = useQuery({
    queryKey: [...pickKey(kind, debounced), !!standard],
    queryFn: () => standard ? orderClients(debounced,true) : searchNames[kind](debounced),
    // Fetched when the list opens, not for every line of a long order at once.
    enabled: open,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  // The last results narrowed by what is typed now, so the list follows each key press
  // while the server catches up.
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? options.filter((o) => o.name.toLowerCase().includes(needle) || !!o.alias?.toLowerCase().includes(needle))
    : options;
  const waiting = isFetching && shown.length === 0;

  /** Warms the list on focus or touch, so it is there when it opens. */
  const prefetch = () =>
    void qc.prefetchQuery({ queryKey: [...pickKey(kind, ""), !!standard], queryFn: () => standard ? orderClients("",true) : searchNames[kind](""), staleTime: 60_000 });

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch("");
  };

  const pick = (name: string) => {
    onChange(name);
    changeOpen(false);
  };

  const askForIt = () => {
    if (isAdmin) {
      // A new tab, so an order half filled in is not lost.
      window.open("/admin/master-library", "_blank", "noopener");
      changeOpen(false);
      return;
    }
    askingRef.current = true;
    setAsking(search.trim());
    changeOpen(false);
  };

  return (
    <>
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            disabled={disabled}
            onFocus={prefetch}
            onPointerDown={prefetch}
            onKeyDown={(e) => {
              // Typing on the closed box opens it with that letter, so the keyboard never stops.
              if (open || e.ctrlKey || e.metaKey || e.altKey) return;
              if (e.key.length === 1 && e.key !== " ") {
                e.preventDefault();
                setSearch(e.key);
                setOpen(true);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
              }
            }}
            className={cn("w-full justify-between px-3 font-normal", className, wraps && value && "h-auto min-h-9 whitespace-normal py-1.5")}
          >
            <span className={cn("block min-w-0 flex-1 text-left", wraps && value ? "break-words" : "truncate", !value && "text-muted-foreground")}>{value ? label(value) : placeholder}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className={cn("w-[var(--radix-popover-trigger-width)] p-0", wraps ? "min-w-[min(24rem,calc(100vw-2rem))]" : "min-w-[240px]")}
          align="start"
          onOpenAutoFocus={(e) => {
            // Focus the search with the caret after any letter already typed.
            e.preventDefault();
            const input = inputRef.current;
            if (input) {
              input.focus();
              input.setSelectionRange(input.value.length, input.value.length);
            }
          }}
          onCloseAutoFocus={(e) => {
            // The request dialog takes the focus instead.
            if (askingRef.current) e.preventDefault();
          }}
        >
          <Command shouldFilter={false}>
            <CommandInput ref={inputRef} placeholder={`Search ${MASTER_KIND_LABELS[kind].toLowerCase()}`} value={search} onValueChange={setSearch} />
            <CommandList>
              {/* Not cmdk's Empty: the request row below is always there, so that would never show. */}
              {waiting ? (
                <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Searching…
                </div>
              ) : shown.length === 0 ? (
                <div className="px-3 py-4 text-center text-sm text-muted-foreground">
                  {needle ? `No ${MASTER_KIND_LABELS[kind].toLowerCase()} matches "${search.trim()}".` : "The list is empty."}
                </div>
              ) : null}
              {shown.length > 0 && (
                <CommandGroup>
                  {shown.map((o: PickOption) => (
                    <CommandItem key={o.name} value={o.name} onSelect={() => pick(o.name)}>
                      <Check className={cn("mr-2 h-4 w-4 shrink-0", value === o.name ? "opacity-100" : "opacity-0")} />
                      <span className={cn("min-w-0 flex-1", wraps ? "break-words" : "truncate")} title={kind === "CLIENT" ? undefined : o.name}>{kind === "CLIENT" ? (o.alias ?? o.name) : o.name}</span>
                      {o.archived && <span className="ml-2 shrink-0 rounded-full bg-orange-500/10 px-2 py-0.5 text-[11px] font-medium text-orange-700 dark:text-orange-400">Archived</span>}
                      {o.hint && kind !== "CLIENT" && <span className="ml-2 shrink-0 text-xs text-muted-foreground">{o.hint}</span>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              <CommandSeparator />
              <CommandGroup forceMount>
                <CommandItem value="__ask-admin__" forceMount onSelect={askForIt} className="text-primary">
                  {isAdmin ? <ExternalLink className="mr-2 h-4 w-4 shrink-0" /> : <Plus className="mr-2 h-4 w-4 shrink-0" />}
                  {isAdmin ? "Not in list? Add it in Master Library" : "Not in list? Request it"}
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <RequestNameDialog
        kind={kind}
        open={asking !== null}
        initialName={asking ?? ""}
        onOpenChange={(o) => {
          if (!o) {
            askingRef.current = false;
            setAsking(null);
            requestAnimationFrame(() => triggerRef.current?.focus());
          }
        }}
        onUseExisting={onChange}
        onSent={keepAsked ? onChange : undefined}
      />
    </>
  );
}

export function ClientCombobox(props: PickProps) {
  return <MasterCombobox kind="CLIENT" placeholder="Pick the client" {...props} />;
}

export function MediaCombobox(props: PickProps) {
  return <MasterCombobox kind="MEDIA" placeholder="Pick the media" {...props} />;
}

export function LocationCombobox(props: PickProps) {
  return <MasterCombobox kind="LOCATION" placeholder="Pick the location" {...props} />;
}

/**
 * Asks the admin to add a missing name, with an optional note. If the name is already in the
 * list (the server says how it is spelt there), offers to use that one instead.
 */
export function RequestNameDialog({
  kind,
  open,
  initialName,
  onOpenChange,
  onUseExisting,
  onSent,
}: {
  kind: MasterKind;
  open: boolean;
  initialName: string;
  onOpenChange: (open: boolean) => void;
  /** Without it, an existing name is only mentioned. */
  onUseExisting?: (name: string) => void;
  onSent?: (name: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(initialName);
  const [note, setNote] = useState("");
  const [details, setDetails] = useState<Details>(EMPTY_DETAILS);
  const [locality, setLocality] = useState<"LOCAL" | "NON_LOCAL" | "">("");
  const [district, setDistrict] = useState("");
  const [refusal, setRefusal] = useState<{ message: string; existing?: string; canCompare?: boolean } | null>(null);
  const label = MASTER_KIND_LABELS[kind];
  const isCsm = useAuth().user?.role === "CSM";

  useEffect(() => {
    if (open) {
      setName(initialName);
      setNote("");
      setDetails(EMPTY_DETAILS);
      setLocality("");
      setDistrict("");
      setRefusal(null);
    }
  }, [open, initialName]);

  const send = useMutation({
    /** `compare`: the client is in the list, and the admin is asked to compare the details. */
    mutationFn: (compare: boolean) => {
      const extra: Record<string, unknown> = Object.fromEntries(Object.entries(detailsBody(kind, details)).filter(([, v]) => v != null));
      if (kind === "LOCATION") {
        if (locality) extra.locality = locality;
        if (district.trim()) extra.district = district.trim();
      }
      return requestMasterName({ kind, name: name.trim(), note: note.trim() || undefined, details: extra, ...(compare ? { compare } : {}) });
    },
    onSuccess: (res) => {
      if (res.status === "created") {
        // In the list now, so the form that asked takes it like any other name.
        toast.success(`"${res.name}" is added. You can use it now.`);
        for (const key of [["master-pick"], ["client-owners"], ["rate-card-clients"]]) void qc.invalidateQueries({ queryKey: key });
        (onUseExisting ?? onSent)?.(res.name);
        onOpenChange(false);
      } else if (res.status === "sent") {
        toast.success(res.waitsFor ? `"${res.name}" is added by itself once the admin approves the area "${res.waitsFor}". You'll be told.` : REQUEST_SENT);
        // The order form fills the store from a cash customer's area before the admin has added it.
        if (kind === "CLIENT" && details.is_cash) qc.setQueryData(["client-owners", res.name], { name: res.name, csm: null, backup: null, cash_area: details.address.trim() });
        onSent?.(res.name);
        onOpenChange(false);
      } else {
        setRefusal({ message: res.message, existing: res.existing, canCompare: res.canCompare });
      }
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not send the request. Please try again.")),
  });

  // A new client or location needs every detail: the admin then only checks and approves.
  const missing = kind === "CLIENT" ? clientMissing(details) : kind === "LOCATION" ? locationMissing(locality, district, details) : [];
  /** A CSM's cash customer needs no approval (owner, 2026-12-29). */
  const madeAtOnce = kind === "CLIENT" && details.is_cash && isCsm;
  const canSend =
    name.trim().length > 0 && !emailBad(details) && (kind !== "MEDIA" || !mediaProblem(details)) && missing.length === 0 && (kind !== "CLIENT" || clientDetailsOk(details, true)) && !(madeAtOnce && mobileBad(details)) && !send.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Request a {label.toLowerCase()}</DialogTitle>
          <DialogDescription>{kind === "MEDIA" ? "Fill in what you know." : "Fill in every detail."} {madeAtOnce ? "The customer is added at once and is yours. If its area is new, the admin approves the area first." : "The admin checks it and adds it to Master Library; you'll be told when it's added."}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            // Opened from another form (an order, or a cash customer's area): that one is not sent too.
            e.stopPropagation();
            if (canSend) send.mutate(false);
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor={`ask-${kind}-name`}>{kind === "CLIENT" && details.is_cash ? "Company" : label} name</Label>
            <Input
              id={`ask-${kind}-name`}
              value={name}
              maxLength={100}
              autoComplete="off"
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
                setRefusal(null);
              }}
            />
          </div>
          {kind === "LOCATION" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>Base City / Out of Base City <span className="text-destructive">*</span></Label>
                <Select value={locality} onValueChange={(v) => setLocality(v as "LOCAL" | "NON_LOCAL")}>
                  <SelectTrigger aria-label="Base City or Out of Base City"><SelectValue placeholder="Pick one" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LOCAL">Base City</SelectItem>
                    <SelectItem value="NON_LOCAL">Out of Base City</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`ask-${kind}-district`}>District <span className="text-destructive">*</span></Label>
                <Input id={`ask-${kind}-district`} value={district} maxLength={100} onChange={(e) => setDistrict(e.target.value)} />
              </div>
            </div>
          )}
          <DetailFields kind={kind} value={details} onChange={setDetails} idPrefix={`ask-${kind}`} required={kind !== "MEDIA"} />
          {madeAtOnce && mobileBad(details) && <p className="text-xs text-warning">Type a 10-digit Indian mobile number.</p>}
          {missing.length > 0 && (
            <p className="text-xs text-muted-foreground">Still needed: {missing.join(", ")}.</p>
          )}
          <div className="grid gap-2">
            <Label htmlFor={`ask-${kind}-note`}>Note for the admin</Label>
            <Textarea
              id={`ask-${kind}-note`}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional, e.g. the full name or the area"
              className="min-h-[64px]"
            />
          </div>
          {refusal && (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span>{refusal.message}</span>
              {refusal.existing && onUseExisting && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => {
                    onUseExisting(refusal.existing!);
                    onOpenChange(false);
                  }}
                >
                  Use "{refusal.existing}"
                </Button>
              )}
              {refusal.canCompare && (
                <Button type="button" size="sm" className="shrink-0" disabled={!canSend} title="The admin compares your details with the client's, and changes what is wrong" onClick={() => send.mutate(true)}>
                  Ask to update its details
                </Button>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSend}>
              {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {madeAtOnce ? "Add customer" : "Send request"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
