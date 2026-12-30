// Read by the route's search parser, which ships in the app's first download: keep it light.

/** Master Library's tabs by section. The set-up pages joined the names on 2026-12-27 (owner). */
export const LIBRARY_SECTIONS = [
  { key: "names", label: "Names", tabs: ["clients", "cash-customers", "media", "rate-cards", "locations", "requests", "duplicates", "permission"] },
  { key: "people", label: "Users & logins", tabs: ["users", "client-logins", "field-staff", "csm-codes", "csm-targets"] },
  { key: "vehicles", label: "Vehicles & cards", tabs: ["vehicles", "cards"] },
  { key: "setup", label: "Machines, banks, holidays & import", tabs: ["machines", "banks", "holidays", "branches", "import"] },
] as const;

export type LibraryTab = (typeof LIBRARY_SECTIONS)[number]["tabs"][number];

export const isLibraryTab = (v: unknown): v is LibraryTab => LIBRARY_SECTIONS.some((s) => (s.tabs as readonly unknown[]).includes(v));

export const sectionOf = (tab: LibraryTab) => LIBRARY_SECTIONS.find((s) => (s.tabs as readonly string[]).includes(tab))!;
