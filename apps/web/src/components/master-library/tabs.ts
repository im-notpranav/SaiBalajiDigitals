// Read by the route's search parser, which ships in the app's first download: keep it light.

/**
 * Master Library's parts by group. The set-up pages joined the names on 2026-12-27 (owner), and the
 * groups follow what each part is for since 2026-12-31.
 */
export const LIBRARY_SECTIONS = [
  { key: "names", label: "Names used on orders", tabs: ["clients", "cash-customers", "media", "locations", "rate-cards"] },
  { key: "checks", label: "Names to check", tabs: ["requests", "duplicates"] },
  { key: "people", label: "People and logins", tabs: ["users", "field-staff", "client-logins", "permission", "csm-codes", "csm-targets"] },
  { key: "company", label: "Company set-up", tabs: ["branches", "machines", "banks", "vehicles", "cards", "holidays", "import"] },
] as const;

export type LibraryTab = (typeof LIBRARY_SECTIONS)[number]["tabs"][number];

export const isLibraryTab = (v: unknown): v is LibraryTab => LIBRARY_SECTIONS.some((s) => (s.tabs as readonly unknown[]).includes(v));
