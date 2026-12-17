// Trip tabs (owner, 2026-12-17, spec UX-tabs-motion part A): the trip page's sections as four tabs instead of one long
// page. The tab lives in the address's hash, so a reload, Back from another page or a shared link lands on it. Plain
// module: no React, no imports, so node:test reads it directly.

export const TRIP_TABS = [
  { id: "map", label: "Map" },
  { id: "tickets", label: "Tickets" },
  { id: "money", label: "Money" },
  { id: "trip", label: "Trip" },
] as const;
export type TripTab = (typeof TRIP_TABS)[number]["id"];

const IDS: readonly string[] = TRIP_TABS.map((t) => t.id);
const isTab = (s: string): s is TripTab => IDS.includes(s);

/** Each section title's id and the tab it sits on: links like BudgetPanel's #money-title still land on their section */
const SECTION_TAB: Readonly<Record<string, TripTab>> = {
  "progress-title": "map",
  "tickets-title": "tickets",
  "qrs-title": "tickets",
  "money-title": "money",
  "people-title": "trip",
  "plan-title": "trip",
  "hotel-title": "trip",
  "recap-title": "trip",
};

/** The tab a hash names (#money), or the tab of a section it names (#hotel-title); null for anything else */
export function tabFromHash(hash: string): { tab: TripTab; section: string | null } | null {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  if (isTab(id)) return { tab: id, section: null };
  const tab = SECTION_TAB[id];
  return tab ? { tab, section: id } : null;
}

/** Q4, Q5: the address's tab, else Map; a trip with no plan opens on Trip, where Add a plan is */
export function firstTab(hash: string, hasPlan: boolean): TripTab {
  return tabFromHash(hash)?.tab ?? (hasPlan ? "map" : "trip");
}

/** WAI-ARIA tabs: arrows move and wrap, Home and End go to the ends; null for any other key */
export function tabAfterKey(tab: TripTab, key: string): TripTab | null {
  const at = IDS.indexOf(tab);
  const n = IDS.length;
  const to = key === "ArrowRight" ? (at + 1) % n : key === "ArrowLeft" ? (at - 1 + n) % n : key === "Home" ? 0 : key === "End" ? n - 1 : -1;
  return to < 0 ? null : (IDS[to] as TripTab);
}

/** A component outside TripView (Next up's Add the hotel) asks for a section; TripView switches to its tab */
export const TAB_EVENT = "tg-trip:show-section";
export function revealSection(id: string, target: EventTarget | null = typeof window === "undefined" ? null : window): void {
  target?.dispatchEvent(new CustomEvent(TAB_EVENT, { detail: id }));
}
