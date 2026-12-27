import * as React from "react";
import { defaultFilter } from "cmdk";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** The "Use what you typed" row's value: kept apart from the real options' values. */
const TYPED = "__typed__:";

/**
 * cmdk's own matching, except the "Use ..." row always ranks last, so a real option that matches
 * stays first (and is what Enter picks) instead of the typed text winning as the exact match.
 */
const filter = (value: string, search: string, keywords?: string[]) =>
  value.startsWith(TYPED) ? 0.000001 : defaultFilter(value, search, keywords);

interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  placeholder?: string;
  emptyText?: string;
  className?: string;
  onSearch?: (search: string) => void;
  isLoading?: boolean;
  id?: string;
  /** What an option reads as, when that is not its value. Search finds it by either. */
  labelOf?: (option: string) => string;
  /** Only the options can be picked: the typed text is not offered as a value. */
  listOnly?: boolean;
}

export function Combobox({
  value,
  onChange,
  options,
  placeholder = "Select...",
  emptyText = "No results found.",
  className,
  onSearch,
  isLoading,
  id,
  labelOf = (option) => option,
  listOnly = false,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");

  React.useEffect(() => {
    if (onSearch) {
      onSearch(search);
    }
  }, [search, onSearch]);

  const handleSelect = (currentValue: string) => {
    onChange(currentValue);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // Each opening starts with an empty search, not the text typed last time.
        if (next) setSearch("");
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("w-full justify-between font-normal", className)}
        >
          <span className="truncate block flex-1 text-left">{value ? labelOf(value) : placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-[200px] p-0" align="start">
        <Command shouldFilter={!onSearch} filter={filter}>
          <CommandInput placeholder="Search..." value={search} onValueChange={setSearch} />
          <CommandList>
            {isLoading && <CommandEmpty>Loading...</CommandEmpty>}
            {!isLoading && (
              <CommandEmpty>{search && !listOnly ? `Press enter to use "${search}"` : emptyText}</CommandEmpty>
            )}
            <CommandGroup>
              {options.map((option) => (
                <CommandItem key={option} value={option} keywords={[labelOf(option)]} onSelect={() => handleSelect(option)}>
                  <Check
                    className={cn("mr-2 h-4 w-4", value === option ? "opacity-100" : "opacity-0")}
                  />
                  {labelOf(option)}
                </CommandItem>
              ))}
              {search && !listOnly && !options.includes(search) && (
                <CommandItem value={TYPED + search} onSelect={() => handleSelect(search)}>
                  <Check className="mr-2 h-4 w-4 opacity-0" />
                  Use "{search}"
                </CommandItem>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
