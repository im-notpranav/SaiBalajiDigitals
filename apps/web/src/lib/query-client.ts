import { MutationCache, QueryClient } from "@tanstack/react-query";

/**
 * The app's one query cache. Going back to a page seen moments ago shows it at once and asks the
 * API nothing; after 30 seconds it shows at once and refreshes behind the scenes. Saving something
 * still refreshes it straight away, through invalidateQueries.
 */
export const queryClient = new QueryClient({
  // Any save may settle a task or an approval, so the counts in the menu are asked for again at once.
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-waiting"] });
      void queryClient.invalidateQueries({ queryKey: ["pending-tasks"] });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 30 * 60_000,
      retry: 1,
      // By default a request made while the phone reports no signal waits, silently, for as long as
      // that lasts: an endless spinner. Asking anyway fails at once with words the person can read.
      networkMode: "always",
      refetchOnReconnect: true,
    },
    mutations: { networkMode: "always" },
  },
});
