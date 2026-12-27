// Read by the route's search parser, which ships in the app's first download.
export const MASTERS_TABS = ["csm-codes", "areas", "vehicles"] as const;
export type MastersTab = (typeof MASTERS_TABS)[number];
