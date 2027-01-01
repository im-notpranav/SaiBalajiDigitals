import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Crown, Loader2, LogOut, Trash2, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  addChatMembers,
  chatKeys,
  createChatGroup,
  deleteChatGroup,
  fetchChatRoom,
  openDirectChat,
  removeChatGroupPhoto,
  removeChatMember,
  setChatGroupPhoto,
  setChatOwner,
  updateChatGroup,
} from "@/api/chat";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { shrinkImage } from "@/lib/image";
import { ChatAvatar, ClientTag, whoIs } from "./parts";
import { AutoRoles, PeoplePicker, peopleQuery } from "./PeoplePicker";

const failed = (e: unknown) => toast.error(friendlyError(e));

export function NewMessageDialog({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (room: number) => void;
}) {
  const isClient = useAuth().user?.role === "CLIENT";
  const start = useMutation({
    mutationFn: openDirectChat,
    onSuccess: (r) => onOpen(r.id),
    onError: failed,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>
            {isClient
              ? "Write to your Client Service Manager or our Admin. Only the two of you can read it."
              : "Only the two of you can read it."}
          </DialogDescription>
        </DialogHeader>
        <PeoplePicker busy={start.isPending} onPick={(p) => start.mutate(p.id)} />
      </DialogContent>
    </Dialog>
  );
}

export function NewGroupDialog({
  back,
  onClose,
  onMade,
}: {
  /** One sent back: the form opens as it was filled in. */
  back?: Again<"chat_group">;
  onClose: () => void;
  onMade: (room: number) => void;
}) {
  const qc = useQueryClient();
  const isAdmin = useAuth().user?.role === "ADMIN";
  const [name, setName] = useState(back?.ask.name ?? "");
  const [picked, setPicked] = useState<Set<number>>(new Set(back?.ask.members.map((m) => m.id)));
  const [roles, setRoles] = useState<string[]>(back?.ask.auto_roles ?? []);
  const make = useMutation({
    mutationFn: () =>
      createChatGroup({ name: name.trim(), member_ids: [...picked], auto_roles: roles, return_id: back?.id }),
    onSuccess: (r) => {
      toast.success(r.status === "ACTIVE" ? "Group created" : "Sent to the Admin for approval");
      void qc.invalidateQueries({ queryKey: ["chat"] });
      onMade(r.id);
    },
    onError: failed,
  });
  const ready = name.trim().length >= 2 && (picked.size > 0 || roles.length > 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New group</DialogTitle>
          <DialogDescription>
            {isAdmin
              ? "It starts at once."
              : "The Admin approves it first. After that you add and remove its members yourself."}
          </DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} />}
        <div className="grid gap-1.5">
          <Label htmlFor="group-name">Group name</Label>
          <Input
            id="group-name"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Kurnool installation team"
          />
        </div>
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">Members</span>
          <PeoplePicker picked={picked} onChange={setPicked} />
        </div>
        <AutoRoles value={roles} onChange={setRoles} />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || make.isPending} onClick={() => make.mutate()}>
            {make.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {isAdmin ? "Create group" : "Ask the Admin"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A group's people. Its owner and the Admin change them; the others look, or leave. */
export function GroupDialog({
  id,
  onClose,
  onGone,
}: {
  id: number;
  onClose: () => void;
  onGone?: () => void;
}) {
  const qc = useQueryClient();
  const me = useAuth().user?.id;
  const {
    data: g,
    isPending,
    error,
    refetch,
  } = useQuery({ queryKey: chatKeys.room(id), queryFn: () => fetchChatRoom(id) });
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [name, setName] = useState<string | null>(null);
  const [asking, setAsking] = useState<"leave" | "delete" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const inIt = useMemo(() => new Set(g?.members.map((m) => m.id)), [g]);

  const run = useMutation({
    mutationFn: (job: { do: () => Promise<unknown>; said: string; gone?: boolean }) => job.do(),
    onSuccess: (_r, job) => {
      toast.success(job.said);
      if (job.gone) {
        (onGone ?? onClose)();
        qc.removeQueries({ queryKey: chatKeys.room(id) });
        qc.removeQueries({ queryKey: chatKeys.messages(id) });
      }
      setAdding(false);
      setPicked(new Set());
      setName(null);
      void qc.invalidateQueries({ queryKey: ["chat"] });
    },
    onError: failed,
  });
  const busy = run.isPending;
  const own = g?.owner?.id === me;
  // Whoever looks after a client adds it to a group they are in, whoever runs it, and takes it out.
  const { data: people } = useQuery({ ...peopleQuery, enabled: !!g?.member && !g.can_manage });
  const myClients = new Set(people?.filter((p) => p.role === "CLIENT").map((p) => p.id));
  const mayAddClient = [...myClients].some((client) => !inIt.has(client));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{g?.name ?? "Group"}</DialogTitle>
          <DialogDescription>
            {g
              ? `${g.members.length} ${g.members.length === 1 ? "member" : "members"}${g.owner ? ` · run by ${own ? "you" : g.owner.name}` : ""}`
              : "Members"}
          </DialogDescription>
        </DialogHeader>
        {isPending ? (
          <LoadingState bare />
        ) : !g ? (
          <ErrorState bare error={error} onRetry={() => refetch()} />
        ) : adding ? (
          <>
            <PeoplePicker
              picked={picked}
              onChange={setPicked}
              exclude={inIt}
              clientsOnly={!g.can_manage}
            />
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setAdding(false)}>
                Back
              </Button>
              <Button
                disabled={!picked.size || busy}
                onClick={() =>
                  run.mutate({ do: () => addChatMembers(id, [...picked]), said: "Members added" })
                }
              >
                Add {picked.size || ""}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="flex items-center gap-4">
              <ChatAvatar id={id} name={g.name} photo={g.photo_url} group className="h-16 w-16" />
              {g.can_manage && (
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={file}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const picture = e.target.files?.[0];
                      e.target.value = "";
                      if (picture)
                        run.mutate({
                          do: async () =>
                            setChatGroupPhoto(
                              id,
                              await shrinkImage(picture, { maxSide: 256, square: true }),
                            ),
                          said: "Group photo changed",
                        });
                    }}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => file.current?.click()}
                  >
                    <Camera className="mr-1.5 h-4 w-4" aria-hidden />
                    {g.photo_url ? "Change photo" : "Add group photo"}
                  </Button>
                  {g.photo_url && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        run.mutate({
                          do: () => removeChatGroupPhoto(id),
                          said: "Group photo removed",
                        })
                      }
                    >
                      Remove photo
                    </Button>
                  )}
                </div>
              )}
            </div>
            {g.can_manage && (
              <div className="grid gap-4">
                <form
                  className="flex items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run.mutate({
                      do: () => updateChatGroup(id, { name: name!.trim() }),
                      said: "Name changed",
                    });
                  }}
                >
                  <div className="grid min-w-0 flex-1 gap-1.5">
                    <Label htmlFor="group-rename">Group name</Label>
                    <Input
                      id="group-rename"
                      maxLength={60}
                      value={name ?? g.name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={
                      busy || name === null || name.trim().length < 2 || name.trim() === g.name
                    }
                  >
                    Save
                  </Button>
                </form>
                <Button variant="outline" onClick={() => setAdding(true)}>
                  <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Add members
                </Button>
              </div>
            )}
            {!g.can_manage && mayAddClient && (
              <Button variant="outline" onClick={() => setAdding(true)}>
                <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Add a client
              </Button>
            )}
            <ul className="max-h-[40dvh] divide-y overflow-y-auto overscroll-contain rounded-xl border">
              {g.members.map((m) => {
                const isOwner = m.id === g.owner?.id;
                return (
                  <li key={m.id} className="flex items-center gap-3 px-3 py-2">
                    <ChatAvatar id={m.id} name={m.name} photo={m.photo_url} className="h-9 w-9" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {m.id === me ? "You" : m.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {whoIs(m)}
                      </span>
                    </span>
                    {isOwner && <Badge variant="secondary">Owner</Badge>}
                    {m.role === "CLIENT" && <ClientTag />}
                    {g.can_manage && !isOwner && m.role !== "CLIENT" && (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        title="Make owner"
                        aria-label={`Make ${m.name} the owner`}
                        onClick={() =>
                          run.mutate({
                            do: () => setChatOwner(id, m.id),
                            said: `${m.name} now runs the group`,
                          })
                        }
                      >
                        <Crown className="h-4 w-4" aria-hidden />
                      </Button>
                    )}
                    {!isOwner && (g.can_manage || myClients.has(m.id)) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        title="Remove"
                        aria-label={`Remove ${m.name}`}
                        onClick={() =>
                          run.mutate({
                            do: () => removeChatMember(id, m.id),
                            said: `${m.name} removed`,
                            gone: m.id === me && !onGone,
                          })
                        }
                      >
                        <UserMinus className="h-4 w-4 text-destructive" aria-hidden />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {g.can_manage ? (
              <AutoRoles
                value={g.auto_roles}
                disabled={busy}
                onChange={(auto_roles) =>
                  run.mutate({ do: () => updateChatGroup(id, { auto_roles }), said: "Saved" })
                }
              />
            ) : (
              g.auto_roles.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Joined by every {g.auto_roles.map(roleLabel).join(", ")}.
                </p>
              )
            )}
            {asking ? (
              <div className="grid gap-3 rounded-xl border border-destructive/40 p-3" role="alert">
                <p className="text-sm">
                  {asking === "delete"
                    ? "Delete this group and all its messages for everyone? This cannot be undone."
                    : "Leave this group? Its owner can add you again."}
                </p>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAsking(null)}>
                    Keep
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      run.mutate(
                        asking === "delete"
                          ? { do: () => deleteChatGroup(id), said: "Group deleted", gone: true }
                          : {
                              do: () => removeChatMember(id, me!),
                              said: "You left the group",
                              gone: true,
                            },
                      )
                    }
                  >
                    {asking === "delete" ? "Delete group" : "Leave group"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap justify-end gap-2">
                {g.member && !own && (
                  <Button variant="ghost" size="sm" onClick={() => setAsking("leave")}>
                    <LogOut className="mr-1.5 h-4 w-4" aria-hidden /> Leave
                  </Button>
                )}
                {g.can_manage && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setAsking("delete")}
                  >
                    <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Delete group
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
