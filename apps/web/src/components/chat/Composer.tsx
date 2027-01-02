import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Pencil, Reply, SendHorizontal, Smile, Users, X } from "lucide-react";
import type { ChatMessage, ChatPerson, ChatQuote } from "@/api/chat";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { draftOf, keepDraft } from "@/lib/chat-unsent";
import { useHoldPage } from "@/lib/keep-page";
import { cn } from "@/lib/utils";
import { ChatAvatar, whoIs } from "./parts";
import { canRecord, MicButton, RecordingBar, useVoiceRecorder, type VoiceClip } from "./Voice";

const EMOJIS =
  "👍 👌 🙏 👏 💪 🤝 ✅ ❌ 😀 😄 😂 😊 😍 😎 🤔 😅 😢 😡 😴 🥳 ❤️ 🔥 ⭐ 🎉 💯 ⚠️ ⏰ 📍 📞 📷 📦 🖨️ 🎨 🧾 💰 🚚 🚗 ⛽ 🛠️ 🏪 ☀️ 🌧️ ☕ 🍽️ 🏠 🏁 👀 🙌".split(
    " ",
  );

/** The "@ra" being typed right before the cursor. */
const TAG = /(?:^|[\s(])@([^\s@]*(?: [^\s@]+){0,3})$/;

interface Choice {
  id: number | null;
  name: string;
  person?: ChatPerson;
}

export function Composer({
  id,
  quiet,
  members,
  reply,
  onDropReply,
  editing,
  onDropEdit,
  onSend,
  onEdit,
}: {
  id: number;
  /** Do not take the cursor when it opens. */
  quiet?: boolean;
  /** The others in a group, who can be tagged. Empty in a personal chat. */
  members: ChatPerson[];
  reply: ChatQuote | null;
  onDropReply: () => void;
  editing: ChatMessage | null;
  onDropEdit: () => void;
  onSend: (body: string, over: { voice?: VoiceClip; mentions?: number[] }) => void;
  onEdit: (body: string, mentions: number[]) => void;
}) {
  const recorder = useVoiceRecorder((voice) => onSend("Voice message", { voice }));
  const [text, setText] = useState(() => draftOf(id));
  // A draft holds the page by itself, also from another page; a message being changed does here.
  useHoldPage(!!editing && text !== editing.body);
  const [emojis, setEmojis] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  /** Chosen from the list, which settles two people with the same name. */
  const picked = useRef(new Set<number>());

  const change = (v: string) => {
    setText(v);
    if (editing) return;
    keepDraft(id, v);
  };
  /** A frame later: the message menu lets go of the focus, and new words are in the box. */
  const toBox = () =>
    requestAnimationFrame(() => {
      const el = area.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
  // Editing borrows the box; what was being typed comes back afterwards.
  const editText = editing?.body;
  const editId = editing?.id;
  useEffect(() => {
    picked.current.clear();
    setText(editText ?? draftOf(id));
    if (editId) toBox();
    // Only when another message is edited, not when the one being edited gets a reaction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId, id]);
  const replyId = reply?.id;
  useEffect(() => {
    if (replyId) toBox();
  }, [replyId]);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 140)}px`;
  }, [text]);
  // On a phone this would open the keyboard over the messages.
  useEffect(() => {
    if (!touch && !quiet) area.current?.focus();
    // Only as it opens: `quiet` ending later must not move the cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touch]);

  /* The list of people to tag. */
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** Where a tag starts that was settled or closed: the list stays away from it. */
  const [settled, setSettled] = useState(-1);
  const typed = members.length ? TAG.exec(text.slice(0, caret))?.[1] : undefined;
  const start = typed === undefined ? -1 : caret - typed.length - 1;
  const choices = useMemo<Choice[]>(() => {
    if (typed === undefined || start === settled) return [];
    const q = typed.toLowerCase();
    const all: Choice[] = [
      { id: null, name: "everyone" },
      ...members.map((person) => ({ id: person.id, name: person.name, person })),
    ];
    return all.filter(
      (c) => c.name.toLowerCase().startsWith(q) || c.name.toLowerCase().includes(` ${q}`),
    );
  }, [typed, start, settled, members]);
  const at = Math.min(active, choices.length - 1);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const follow = () => {
    setCaret(area.current?.selectionStart ?? 0);
  };

  /** Puts words in at a place, and the cursor after them. */
  const place = (words: string, from: number, to: number) => {
    const el = area.current!;
    const next = (text.slice(0, from) + words + text.slice(to)).slice(0, 2000);
    const end = Math.min(from + words.length, next.length);
    change(next);
    setCaret(end);
    // Back in the box at once, so Enter sends and does not press the button again.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(end, end);
    });
  };
  const tag = (c: Choice) => {
    if (c.id) picked.current.add(c.id);
    setSettled(start);
    setActive(0);
    place(`@${c.name} `, start, caret);
  };

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    const mentions = [...picked.current];
    picked.current.clear();
    setSettled(-1);
    if (editing) return onEdit(body, mentions);
    onSend(body, { mentions });
    change("");
    area.current?.focus();
  };

  if (recorder.state === "recording" || recorder.state === "ready")
    return (
      <RecordingBar
        recording={recorder.state === "recording"}
        seconds={recorder.seconds}
        onSend={recorder.send}
        onDrop={recorder.drop}
      />
    );
  return (
    <div className="relative shrink-0 border-t bg-card" data-holds-page="">
      {choices.length > 0 && (
        <ul
          ref={list}
          id="tag-list"
          role="listbox"
          aria-label="Tag someone"
          className="absolute inset-x-2 bottom-full z-20 mb-1 max-h-60 overflow-y-auto overscroll-contain rounded-xl border bg-popover py-1 shadow-lg sm:right-auto sm:w-80"
        >
          {choices.map((c, i) => (
            <li
              key={c.id ?? "all"}
              id={`tag-${i}`}
              role="option"
              aria-selected={i === at}
              // Keeps the focus in the box, so a phone's keyboard stays open.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => tag(c)}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5",
                i === at ? "bg-primary/10" : "hover:bg-muted/60",
              )}
            >
              {c.person ? (
                <ChatAvatar
                  id={c.person.id}
                  name={c.name}
                  photo={c.person.photo_url}
                  className="h-8 w-8"
                />
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Users className="h-4 w-4" aria-hidden />
                </span>
              )}
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">
                  {c.person ? c.name : "@everyone"}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {c.person ? whoIs(c.person) : `Alerts all ${members.length} others`}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {(editing || reply) && (
        <div className="flex items-center gap-2.5 border-b px-3 py-2">
          {editing ? (
            <Pencil className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          ) : (
            <Reply className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          )}
          <span className="min-w-0 flex-1 text-xs">
            <span className="block truncate font-semibold text-primary">
              {editing
                ? "Edit message"
                : `Reply to ${reply!.sender_name ?? "message"}${reply!.group ? ` · ${reply!.group}` : ""}`}
            </span>
            <span className="as-typed block truncate text-muted-foreground">{(editing ?? reply!).body}</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-full"
            aria-label={editing ? "Stop editing" : "Do not reply to this message"}
            onClick={editing ? onDropEdit : onDropReply}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      )}
      <form
        // Ctrl+S must not send a message.
        data-no-save=""
        className="flex items-end gap-1.5 p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Popover open={emojis} onOpenChange={setEmojis}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0 rounded-full"
              aria-label="Add an emoji"
            >
              <Smile className="h-5 w-5" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            side="top"
            className="w-[min(21rem,calc(100vw-1rem))] p-2"
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <div className="grid grid-cols-8">
              {EMOJIS.map((x) => (
                <button
                  key={x}
                  type="button"
                  onClick={() => {
                    const el = area.current!;
                    setEmojis(false);
                    place(x, el.selectionStart ?? text.length, el.selectionEnd ?? text.length);
                  }}
                  className="flex h-10 items-center justify-center rounded-lg text-xl hover:bg-muted"
                  aria-label={`Emoji ${x}`}
                >
                  {x}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <textarea
          ref={area}
          rows={1}
          value={text}
          maxLength={2000}
          aria-label={editing ? "Edit message" : "Message"}
          aria-autocomplete={members.length ? "list" : undefined}
          aria-controls={choices.length ? "tag-list" : undefined}
          aria-activedescendant={choices.length ? `tag-${at}` : undefined}
          placeholder={members.length ? "Write a message, @ to tag" : "Write a message"}
          enterKeyHint={touch ? "enter" : "send"}
          onChange={(e) => {
            change(e.target.value);
            setActive(0);
            // A new tag may start where a settled one was taken out.
            if (e.target.value[settled] !== "@") setSettled(-1);
            follow();
          }}
          onSelect={follow}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (choices.length) {
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (step) {
                e.preventDefault();
                return setActive((at + step + choices.length) % choices.length);
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                return tag(choices[at]!);
              }
              if (e.key === "Escape") return setSettled(start);
            }
            if (e.key === "Escape" && (editing || reply))
              return editing ? onDropEdit() : onDropReply();
            if (e.key === "Enter" && !e.shiftKey && !touch) {
              e.preventDefault();
              submit();
            }
          }}
          className="min-h-11 min-w-0 flex-1 resize-none rounded-3xl border bg-background px-4 py-2.5 text-base leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 md:text-sm"
        />
        {!text.trim() && !editing && canRecord() ? (
          <MicButton busy={recorder.state === "asking"} onClick={() => void recorder.start()} />
        ) : (
          // onMouseDown keeps the focus in the box, so a phone's keyboard stays open.
          <Button
            type="submit"
            size="icon"
            className="h-11 w-11 shrink-0 rounded-full"
            disabled={!text.trim()}
            aria-label={editing ? "Save" : "Send"}
            onMouseDown={(e) => e.preventDefault()}
          >
            {editing ? (
              <Check className="h-5 w-5" aria-hidden />
            ) : (
              <SendHorizontal className="h-5 w-5" aria-hidden />
            )}
          </Button>
        )}
      </form>
    </div>
  );
}
