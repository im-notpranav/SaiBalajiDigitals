import { createFileRoute } from "@tanstack/react-router";
import { NotificationsList } from "@/components/notifications/NotificationsList";

export const Route = createFileRoute("/_portal/accountant/notifications")({
  head: () => ({ meta: [{ title: "Notifications — SBD OMS" }] }),
  component: () => <NotificationsList crumbs={[{ label: "Accounts" }, { label: "Notifications" }]} />,
});
