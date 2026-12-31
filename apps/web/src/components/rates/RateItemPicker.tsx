import { NameText } from "@/components/common/NameText";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, ExternalLink, Loader2, Plus } from "lucide-react";
import { fetchRateLineItems } from "@/api/rateCards";
import { RequestNameDialog } from "@/components/orders/AutocompleteComboboxes";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * The line item of a new rate (owner, 2026-12-29): first what this client bought before, then what
 * all orders use most, then the rest A to Z. A search looks through every one of them;
 * a name that is not there is asked for from the end of the list.
 */
export function RateItemPicker({
  id,
  client,
  value,
  onChange,
}: {
  id: string;
  client: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const isAdmin = useAuth().user?.role === "ADMIN";
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  /** Set as the request dialog opens, so the closing list does not pull the focus back. */
  const askingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["rate-line-items", client],
    queryFn: () => fetchRateLineItems(client),
    enabled: !!client,
    staleTime: 60_000,
  });
  const typed = search.trim();
  // Every word typed must be in the name; the groups keep their order.
  const words = typed.toLowerCase().split(/\s+/);
  const matches = (names: string[]) =>
    names.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
  const groups = data
    ? [
        { heading: "Bought by this client before", names: matches(data.bought) },
        { heading: "Used most on all orders", names: matches(data.most) },
        { heading: "All other line items, A to Z", names: matches(data.rest) },
      ].filter((g) => g.names.length)
    : [];
  const plain = (n: string) => n.toLowerCase().split(/\s+/).join(" ");
  const canAsk =
    !!data &&
    !!typed &&
    ![...data.bought, ...data.most, ...data.rest].some((n) => plain(n) === plain(typed));

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch("");
  };
  const askForIt = () => {
    if (isAdmin) {
      // A new tab, so the rate half filled in is not lost.
      window.open("/admin/master-library?tab=media", "_blank", "noopener");
    } else {
      askingRef.current = true;
      setAsking(typed);
    }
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
            disabled={!client}
            onKeyDown={(e) => {
              // Typing on the closed box opens it with that letter, as the other pick-lists do.
              if (open || e.ctrlKey || e.metaKey || e.altKey) return;
              const letter = e.key.length === 1 && e.key !== " ";
              if (!letter && e.key !== "ArrowDown") return;
              e.preventDefault();
              if (letter) setSearch(e.key);
              setOpen(true);
            }}
            className="h-auto min-h-9 w-full justify-between whitespace-normal px-3 py-1.5 font-normal"
          >
            <span
              className={cn(
                "min-w-0 flex-1 break-words text-left",
                !value && "text-muted-foreground",
              )}
            >
              {value || (client ? "Pick the line item" : "Pick the client first")}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0"
          align="start"
          onOpenAutoFocus={(e) => {
            // Focus the search with the caret after any letter already typed.
            e.preventDefault();
            const input = inputRef.current;
            input?.focus();
            input?.setSelectionRange(input.value.length, input.value.length);
          }}
          onCloseAutoFocus={(e) => {
            // The request dialog takes the focus instead.
            if (askingRef.current) e.preventDefault();
          }}
        >
          <Command shouldFilter={false}>
            <CommandInput
              ref={inputRef}
              placeholder="Search every line item"
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              {isLoading ? (
                <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
              ) : error ? (
                <p className="px-3 py-4 text-center text-sm text-destructive">
                  {friendlyError(error)}
                </p>
              ) : groups.length === 0 ? (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                  {typed ? `No line item matches "${typed}".` : "The list is empty."}
                </p>
              ) : null}
              {groups.map((g) => (
                <CommandGroup key={g.heading} heading={g.heading}>
                  {g.names.map((name) => (
                    <CommandItem
                      key={name}
                      value={name}
                      onSelect={() => {
                        onChange(name);
                        changeOpen(false);
                      }}
                    >
                      <Check
                        className={cn(
                          "mr-2 h-4 w-4 shrink-0",
                          value === name ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="min-w-0 flex-1 break-words"><NameText>{name}</NameText></span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
              {canAsk && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem value="__ask-admin__" onSelect={askForIt} className="text-primary">
                      {isAdmin ? (
                        <ExternalLink className="mr-2 h-4 w-4 shrink-0" />
                      ) : (
                        <Plus className="mr-2 h-4 w-4 shrink-0" />
                      )}
                      {isAdmin
                        ? "Not in list? Add it in Master Library"
                        : "Not in list? Request it"}
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <RequestNameDialog
        kind="MEDIA"
        open={asking !== null}
        initialName={asking ?? ""}
        onOpenChange={(o) => {
          if (o) return;
          askingRef.current = false;
          setAsking(null);
          requestAnimationFrame(() => triggerRef.current?.focus());
        }}
        onUseExisting={onChange}
      />
    </>
  );
}
