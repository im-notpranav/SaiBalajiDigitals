import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { searchChat } from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shortWhen } from "./parts";

/** Finds words in one chat's last 15 days; a result scrolls to its message. */
export function SearchPanel({
  room,
  me,
  onClose,
  onPick,
}: {
  room: number;
  me?: number;
  onClose: () => void;
  onPick: (message: number) => void;
}) {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  const ready = q.length >= 2;
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ["chat", "search", room, q],
    queryFn: () => searchChat(room, q),
    enabled: ready,
    gcTime: 0,
  });
  return (
    <div
      role="search"
      className="absolute inset-0 z-20 flex flex-col bg-card"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="flex shrink-0 items-center gap-2 border-b p-2 sm:px-3">
        <Input
          ref={input}
          type="search"
          value={typed}
          maxLength={100}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="Search in this chat"
          aria-label="Search in this chat"
        />
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full"
          aria-label="Close search"
          onClick={onClose}
        >
          <X className="h-4.5 w-4.5" aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-live="polite">
        {!ready ? (
          <p className="p-8 text-center text-sm text-muted-foreground">Write at least 2 letters.</p>
        ) : data ? (
          data.length ? (
            <ul>
              {data.map((m) => (
                <li key={m.id} className="border-b last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onPick(m.id)}
                    className="block w-full px-4 py-2.5 text-left hover:bg-muted/60"
                  >
                    <span className="flex items-baseline gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate font-semibold text-primary">
                        {m.sender_id === me ? "You" : (m.sender_name ?? "Deleted user")}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {shortWhen(m.created_at)}
                      </span>
                    </span>
                    <span className="as-typed line-clamp-2 text-sm [overflow-wrap:anywhere]">
                      <Found text={m.body} q={q} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">
              Nothing found for &ldquo;<span className="as-typed">{q}</span>&rdquo;.
            </p>
          )
        ) : isFetching ? (
          <LoadingState bare label="Searching…" />
        ) : (
          <ErrorState bare error={error} onRetry={() => refetch()} />
        )}
      </div>
    </div>
  );
}

function Found({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  // A long message starts near the word, so the word is in sight.
  const from = i > 60 ? i - 40 : 0;
  return (
    <>
      {from > 0 && "…"}
      {text.slice(from, i)}
      <mark className="rounded bg-warning/40 text-foreground">{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}
