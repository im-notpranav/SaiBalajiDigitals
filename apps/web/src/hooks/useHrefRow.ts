import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";
import { useRowLink } from "./useRowLink";

/** `useRowLink` for a row that knows its page only as an address, such as "/admin/leave?focus=3". */
export function useHrefRow() {
  const router = useRouter();
  const rowLink = useRowLink();
  return useCallback(
    (href: string | null | undefined) => {
      if (!href) return {};
      const [to = "/", query] = href.split("?");
      return rowLink({ to, params: {}, search: query ? router.options.parseSearch!(`?${query}`) : undefined });
    },
    [router, rowLink],
  );
}
