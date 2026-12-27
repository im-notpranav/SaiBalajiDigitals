import { Navigate, useRouterState } from "@tanstack/react-router";
import type { LibraryTab } from "./tabs";

/** An Admin on the old address of a page that is now a Master Library tab. An upload opened from Drafts (#fix=12) goes along. */
export function MovedToLibrary({ tab }: { tab: LibraryTab }) {
  const hash = useRouterState({ select: (s) => s.location.hash });
  return <Navigate to="/admin/master-library" search={{ tab }} hash={hash || undefined} replace />;
}
