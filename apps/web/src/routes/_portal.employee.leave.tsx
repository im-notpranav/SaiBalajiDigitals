import { createFileRoute } from "@tanstack/react-router";
import { MyLeaves } from "@/components/csm/Leaves";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/employee/leave")({
  head: () => ({ meta: [{ title: "Leave — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="Leave" description="Another CSM covers your work while you are away." crumbs={[{ label: "Leave" }]} />
      <MyLeaves />
    </>
  ),
});
