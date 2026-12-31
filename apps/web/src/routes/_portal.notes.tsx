import { createFileRoute } from "@tanstack/react-router";
import { Notes } from "@/components/Notes";
export const Route = createFileRoute("/_portal/notes")({
  head: () => ({ meta: [{ title: "Notes — SBD BMS" }] }),
  component: Notes,
});
