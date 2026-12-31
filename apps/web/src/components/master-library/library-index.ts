import { Building2, CalendarDays, Car, Copy, CreditCard, FileUp, HardHat, IdCard, Inbox, KeyRound, Landmark, Layers, MapPin, Printer, ShieldCheck, Store, Tags, Target, UserRound, Users } from "lucide-react";
import type { IndexGroup, IndexItem } from "@/components/common/PageIndex";
import { LIBRARY_SECTIONS, type LibraryTab } from "./tabs";

/** What each part of Master Library is called, and what it is for. */
export const LIBRARY_INFO: Record<LibraryTab, Omit<IndexItem<LibraryTab>, "key">> = {
  clients: { label: "Clients", about: "Companies you bill, with their code, CSM and contact.", icon: Building2 },
  "cash-customers": { label: "Cash Customers", about: "Walk-in customers. Move one to Clients when they become regular.", icon: UserRound },
  media: { label: "Media", about: "The items you print and sell, with machine, HSN and rate.", icon: Layers },
  "rate-cards": { label: "Rate Cards", about: "The rates agreed with each client.", icon: Tags },
  locations: { label: "Locations", about: "Areas and cities, and which are inside the base city.", icon: MapPin },
  requests: { label: "Requests", about: "New names CSMs asked for. Approve or reject.", icon: Inbox },
  duplicates: { label: "Duplicates", about: "Names that look the same. Merge them into one.", icon: Copy },
  permission: { label: "Permission", about: "Who may approve each kind of request.", icon: ShieldCheck },
  users: { label: "Users", about: "Office staff, their roles and logins.", icon: Users },
  "client-logins": { label: "Client Logins", about: "Logins clients use to follow their own orders.", icon: KeyRound },
  "field-staff": { label: "Field Staff", about: "Pasters, helpers and drivers.", icon: HardHat },
  "csm-codes": { label: "CSM Codes", about: "The short code for each CSM on the weekly grid.", icon: IdCard },
  "csm-targets": { label: "CSM Targets", about: "Each CSM's salary, and the target it sets.", icon: Target, onlyYou: true },
  vehicles: { label: "Vehicles", about: "Vans and autos, their driver and fuel card.", icon: Car },
  cards: { label: "Credit Cards", about: "Cards used to pay for fuel.", icon: CreditCard },
  machines: { label: "Machines", about: "Printing machines and who runs them.", icon: Printer },
  banks: { label: "Banks", about: "Company bank accounts payments go out from.", icon: Landmark },
  holidays: { label: "Holiday List", about: "Days the office is closed.", icon: CalendarDays },
  branches: { label: "Branches", about: "Your offices and who heads each.", icon: Store },
  import: { label: "Bulk Import", about: "Create many orders from an Excel sheet.", icon: FileUp, onlyYou: true },
};

/** The library's parts in their groups, for the first screen and for the switch. */
export const libraryGroups = (sees: (t: LibraryTab) => boolean, waiting: Partial<Record<LibraryTab, number>>): IndexGroup<LibraryTab>[] =>
  LIBRARY_SECTIONS.map((s) => ({
    label: s.label,
    items: s.tabs.filter(sees).map((key) => ({ key, ...LIBRARY_INFO[key], count: waiting[key] })),
  }));
