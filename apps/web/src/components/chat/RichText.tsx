import { useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { findChatOrder } from "@/api/chat";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { orderPage } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

const LINK = String.raw`https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]}']`;
const ORDER = String.raw`ORD\d{6}(?![\p{L}\p{N}])`;
const WORD = /[\p{L}\p{N}]/u;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NONE: string[] = [];

/** A message's text: web links, order numbers that open the order, and tags in bold. */
export function RichText({
  text,
  tags = NONE,
  mine,
}: {
  text: string;
  tags?: string[];
  mine: boolean;
}) {
  const role = useAuth().user?.role;
  // Field staff have no order page: the number stays plain text for them.
  const orders = !!role && !!orderPage(role, "1");
  const parts = useMemo(() => {
    const longest = [...tags].sort((a, b) => b.length - a.length).map(escapeRe);
    const re = new RegExp(
      `(${LINK})|(${longest.length ? longest.join("|") : "(?!)"})|(${orders ? ORDER : "(?!)"})`,
      "giu",
    );
    const out: ReactNode[] = [];
    let from = 0;
    for (const m of text.matchAll(re)) {
      // The end of a longer word. (A look-behind would stop older iPhones from opening the page.)
      if (m[3] && WORD.test(text[m.index - 1] ?? "")) continue;
      if (m.index > from) out.push(text.slice(from, m.index));
      from = m.index + m[0].length;
      if (m[1])
        out.push(
          <a
            key={m.index}
            href={m[0]}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            {m[0]}
          </a>,
        );
      else if (m[2])
        out.push(
          <strong key={m.index} className={cn("font-semibold", !mine && "text-primary")}>
            {m[0]}
          </strong>,
        );
      else out.push(<OrderLink key={m.index} no={m[0]} />);
    }
    if (from < text.length) out.push(text.slice(from));
    return out;
  }, [text, tags, mine, orders]);
  return <span className="as-typed whitespace-pre-wrap [overflow-wrap:anywhere]">{parts}</span>;
}

function OrderLink({ no }: { no: string }) {
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  const open = async () => {
    try {
      const { id } = await findChatOrder(no);
      const href = role && orderPage(role, String(id));
      if (href) void navigate({ href });
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };
  return (
    <button
      type="button"
      onClick={() => void open()}
      className="font-semibold underline underline-offset-2"
      aria-label={`Open order ${no}`}
    >
      {no}
    </button>
  );
}
