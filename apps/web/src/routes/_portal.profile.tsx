import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { CustomiseMenu } from "@/components/layout/Sidebar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { apiErrorMessage } from "@/api/allocation";
import { useAuth } from "@/lib/auth-store";
import { MyQrPanel } from "@/components/payments/PayQr";
import { roleLabel } from "@/lib/constants";
import { photoSrc, updateMe } from "@/api/users";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export const Route = createFileRoute("/_portal/profile")({
  head: () => ({ meta: [{ title: "My Profile — SBD BMS" }] }),
  // The menu's search opens the window straight away.
  validateSearch: (s: Record<string, unknown>): { menu?: 1 } => ({ menu: Number(s.menu) === 1 ? 1 : undefined }),
  component: ProfilePage,
});

function ProfilePage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const { menu } = Route.useSearch();

  const [name, setName] = useState(user?.name || "");
  const [whatsapp, setWhatsapp] = useState(!user?.whatsapp_opt_out);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const mutation = useMutation({
    mutationFn: updateMe,
    onSuccess: () => {
      toast.success("Profile updated successfully");
      setCurrentPassword("");
      setNewPassword("");
      queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    },
    onError: (err: any) => {
      toast.error("Failed to update profile", { description: apiErrorMessage(err, err.message) });
    }
  });

  const buildPayload = () => {
    const payload: any = {};
    if (name && name !== user?.name) payload.name = name;
    if (whatsapp === !!user?.whatsapp_opt_out) payload.whatsapp_opt_out = !whatsapp;
    if (newPassword) {
      payload.current_password = currentPassword;
      payload.new_password = newPassword;
    }
    return payload;
  };
  // Save stays disabled until something has actually changed, rather than doing nothing.
  const dirty = Object.keys(buildPayload()).length > 0;

  const handleSave = () => {
    const payload = buildPayload();
    if (newPassword && !currentPassword) {
      toast.error("Current password is required to set a new password.");
      return;
    }
    if (Object.keys(payload).length > 0) {
      mutation.mutate(payload);
    }
  };

  return (
    <>
      <PageHeader title="My Profile" crumbs={[{ label: "Profile" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        {/* A row on a phone so the form starts on the first screen; a card from `lg` up. */}
        <div className="surface-panel flex items-center gap-4 p-4 lg:flex-col lg:p-8 lg:text-center">
          <Avatar className="h-16 w-16 shrink-0 lg:h-24 lg:w-24">
            {user?.photo_url && <AvatarImage src={photoSrc(user.photo_url)} alt={user.name} className="object-cover" />}
            <AvatarFallback className="bg-gradient-to-br from-primary to-primary-deep text-xl font-bold text-primary-foreground lg:text-2xl">
              {user?.name?.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate text-lg font-semibold">{user?.name}</div>
            <div className="truncate text-sm text-muted-foreground">@{user?.username}</div>
            <div className="mt-2 flex flex-wrap gap-2 lg:justify-center">
              <div className="inline-flex rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                {roleLabel(user?.role)}
              </div>
              {user?.is_super_admin && (
                <div className="inline-flex rounded-full bg-rose-500/10 px-3 py-1 text-xs font-semibold uppercase text-rose-500">
                  Super Admin
                </div>
              )}
            </div>
          </div>
        </div>
        {user && <CustomiseMenu role={user.role} open={menu === 1} onClose={() => navigate({ search: {}, replace: true })} />}
        <form
          className="surface-panel space-y-4 p-4 sm:p-5 lg:col-span-2"
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="profile-username">Username</Label>
              <Input id="profile-username" value={user?.username} disabled className="bg-muted" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-name">Full Name</Label>
              <Input id="profile-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-email">Email</Label>
              <Input id="profile-email" type="email" value={user?.email ?? ""} disabled className="bg-muted" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-phone">Mobile Number</Label>
              <Input id="profile-phone" type="tel" value={user?.phone ?? ""} disabled className="bg-muted" />
            </div>
            <p className="sm:col-span-2 text-xs text-muted-foreground">
              To change your username, email, mobile number or picture, contact the admin.
            </p>
            <div className="sm:col-span-2 flex items-center justify-between gap-3 rounded-xl border px-3 py-3">
              <div>
                <Label htmlFor="profile-whatsapp" className="text-sm font-medium">WhatsApp messages</Label>
                <div id="profile-whatsapp-hint" className="text-xs text-muted-foreground">
                  Job, payment and order updates on WhatsApp at this number. In-app notifications arrive either way.
                </div>
              </div>
              <Switch
                id="profile-whatsapp"
                checked={whatsapp}
                onCheckedChange={setWhatsapp}
                aria-label="WhatsApp messages"
                aria-describedby="profile-whatsapp-hint"
              />
            </div>
            <div className="sm:col-span-2 mt-2 border-t pt-4">
              <h2 className="text-sm font-semibold">Change Password</h2>
              <p className="mt-1 text-xs text-muted-foreground">Leave these fields blank if you do not wish to change your password. You must provide your current password to set a new one.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="profile-current-password">Current Password</Label>
              <PasswordInput
                id="profile-current-password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-new-password">New Password</Label>
              <PasswordInput
                id="profile-new-password"
                autoComplete="new-password"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
              />
            </div>
          </div>

          <div className="mt-6 flex justify-end border-t pt-4">
            <Button type="submit" className="w-full sm:w-auto" disabled={!dirty || mutation.isPending}>
              {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {mutation.isPending ? "Saving…" : "Save Changes"}
            </Button>
          </div>
        </form>
        {user && ["PASTER", "HELPER", "DRIVER"].includes(user.role) && <MyQrPanel name={user.name} className="sm:p-5 lg:col-span-2 lg:col-start-2" />}
        <section aria-labelledby="profile-menu" className="surface-panel flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5 lg:col-span-2 lg:col-start-2">
          <div className="min-w-0">
            <h2 id="profile-menu" className="text-sm font-semibold">My Menu</h2>
            <p className="mt-1 text-xs text-muted-foreground">Keep your favourite pages on top, and put the others in the order you like.</p>
          </div>
          <Button type="button" variant="outline" onClick={() => navigate({ search: { menu: 1 }, replace: true })}>
            <SlidersHorizontal className="mr-2 h-4 w-4" aria-hidden /> Customise Menu
          </Button>
        </section>
      </div>
    </>
  );
}
