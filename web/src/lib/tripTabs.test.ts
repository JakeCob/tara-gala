// Trip tabs and sheets (owner, 2026-12-17: "I don't like the sections in one page, it's lazy UI. I want tabs, floating
// modals"). Spec: tara-gala-wt/_team/tickets/UX-tabs-motion/spec.md, part A. Behind NEXT_PUBLIC_TRIP_TABS (default off).
// The rules are pure (tripTabs.ts) and tested directly; the wiring is read from the source, as kaloyFab.test.ts does.
// Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { FLAG_DEFAULTS, readFlags } from "./flags.ts";
import * as T from "./tripTabs.ts";

const WEB = new URL("../../", import.meta.url);
const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => {
  assert.ok(existsSync(new URL(path, WEB)), `${path} exists`);
  return readFileSync(new URL(path, WEB), "utf8");
};

test("TT1 NEXT_PUBLIC_TRIP_TABS: default off, a literal read, documented in README section 7 and web/.env.example", () => {
  assert.equal(FLAG_DEFAULTS.tripTabs, false);
  const before = process.env.NEXT_PUBLIC_TRIP_TABS;
  try {
    delete process.env.NEXT_PUBLIC_TRIP_TABS;
    assert.equal(readFlags().tripTabs, false);
    process.env.NEXT_PUBLIC_TRIP_TABS = "true";
    assert.equal(readFlags().tripTabs, true);
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_TRIP_TABS;
    else process.env.NEXT_PUBLIC_TRIP_TABS = before;
  }
  assert.match(read("src/lib/flags.ts"), /tripTabs: parseFlag\(process\.env\.NEXT_PUBLIC_TRIP_TABS, FLAG_DEFAULTS\.tripTabs\)/);
  const readme = readFileSync(new URL("README.md", ROOT), "utf8");
  const row = readme.slice(readme.indexOf("## 7.")).split("\n").find((line) => line.includes("`NEXT_PUBLIC_TRIP_TABS`"));
  assert.ok(row?.includes("`false`"), "README section 7 has a row, default false");
  assert.match(read(".env.example"), /^NEXT_PUBLIC_TRIP_TABS=false$/m);
});

test("TT2 four tabs in order: Map, Tickets, Money, Trip (Q2)", () => {
  assert.deepEqual(T.TRIP_TABS.map((t) => [t.id, t.label]), [["map", "Map"], ["tickets", "Tickets"], ["money", "Money"], ["trip", "Trip"]]);
});

test("TT3 the first tab: the address's tab, else Map, or Trip when the trip has no plan (Q4, Q5)", () => {
  assert.equal(T.firstTab("", true), "map");
  assert.equal(T.firstTab("", false), "trip", "no plan: the Trip tab, where Add a plan is");
  assert.equal(T.firstTab("#money", true), "money");
  assert.equal(T.firstTab("#tickets", false), "tickets", "the address wins, plan or not");
  assert.equal(T.firstTab("#map", false), "map");
  assert.equal(T.firstTab("#nonsense", true), "map", "an unknown hash: the default");
  assert.equal(T.firstTab("#MONEY", true), "map", "exact names only");
  assert.equal(T.firstTab("#hotel-title", true), "trip", "a section's own id opens its tab");
});

test("TT4 a hash names a tab, or a section on a tab (BudgetPanel links #money-title, Next up shows #hotel-title)", () => {
  assert.deepEqual(T.tabFromHash("#trip"), { tab: "trip", section: null });
  assert.deepEqual(T.tabFromHash("#money-title"), { tab: "money", section: "money-title" });
  assert.deepEqual(T.tabFromHash("#hotel-title"), { tab: "trip", section: "hotel-title" });
  assert.deepEqual(T.tabFromHash("#plan-title"), { tab: "trip", section: "plan-title" });
  assert.deepEqual(T.tabFromHash("#people-title"), { tab: "trip", section: "people-title" });
  assert.deepEqual(T.tabFromHash("#tickets-title"), { tab: "tickets", section: "tickets-title" });
  assert.deepEqual(T.tabFromHash("#qrs-title"), { tab: "tickets", section: "qrs-title" });
  assert.deepEqual(T.tabFromHash("#recap-title"), { tab: "trip", section: "recap-title" });
  assert.deepEqual(T.tabFromHash("#progress-title"), { tab: "map", section: "progress-title" });
  assert.equal(T.tabFromHash(""), null);
  assert.equal(T.tabFromHash("#"), null);
  assert.equal(T.tabFromHash("#other"), null);
});

test("TT5 arrow keys move along the tabs and wrap; Home and End go to the ends (WAI-ARIA tabs)", () => {
  assert.equal(T.tabAfterKey("map", "ArrowRight"), "tickets");
  assert.equal(T.tabAfterKey("trip", "ArrowRight"), "map");
  assert.equal(T.tabAfterKey("map", "ArrowLeft"), "trip");
  assert.equal(T.tabAfterKey("money", "Home"), "map");
  assert.equal(T.tabAfterKey("tickets", "End"), "trip");
  assert.equal(T.tabAfterKey("money", "Enter"), null);
});

test("TT6 revealSection asks the trip page for a section's tab, by an event any component can send", () => {
  const got: string[] = [];
  const target = new EventTarget();
  target.addEventListener(T.TAB_EVENT, (e) => got.push((e as CustomEvent<string>).detail));
  T.revealSection("hotel-title", target);
  assert.deepEqual(got, ["hotel-title"]);
});

test("TT7 the tab bar: a tablist that sticks to the top, each tab a button with aria-selected and its panel", () => {
  const bar = read("src/components/TripTabs.tsx");
  assert.match(bar, /role="tablist"/);
  assert.match(bar, /aria-label="Trip sections"/);
  assert.match(bar, /sticky top-0/);
  assert.match(bar, /role="tab"/);
  assert.match(bar, /aria-selected=\{t\.id === tab\}/);
  assert.match(bar, /aria-controls=\{`trip-panel-\$\{t\.id\}`\}/);
  assert.match(bar, /tabIndex=\{t\.id === tab \? 0 : -1\}/, "roving focus: one tab stop");
  assert.match(bar, /tabAfterKey\(tab, e\.key\)/);
});

test("TT8 the trip page: four panels behind the flag, kept mounted and hidden, the tab in the hash by replaceState", () => {
  const view = read("src/components/TripView.tsx");
  assert.match(view, /const tabs = flags\.tripTabs;/);
  for (const id of ["map", "tickets", "money", "trip"]) {
    assert.match(view, new RegExp(`<TabPanel id="${id}" tab=\\{tab\\}>`), `${id} panel`);
  }
  const panel = read("src/components/TripTabs.tsx");
  assert.match(panel, /role="tabpanel"/);
  assert.match(panel, /hidden=\{id !== tab\}/, "hidden, not unmounted: the map keeps its Day, a form its words");
  assert.match(view, /history\.replaceState\(history\.state, "", `#\$\{next\}`\)/, "Back leaves the trip; a reload keeps the tab");
  assert.match(view, /console\.info\("\[tg-trip\] tab=%s from=%s", next, from\)/);
  assert.match(view, /firstTab\(window\.location\.hash, hasPlan\)/);
  assert.match(view, /addEventListener\("hashchange"/);
  assert.match(view, /addEventListener\(TAB_EVENT/);
});

test("TT9 the Map tab with no plan says so and sends you to the Trip tab", () => {
  const view = read("src/components/TripView.tsx");
  assert.match(view, /No plan yet\. Add one on the Trip tab\./);
  assert.match(view, /onClick=\{\(\) => showTab\("trip", "tap"\)\}/);
});

test("TT10 Next up's Add the hotel and the map's chat link reach a hidden tab first", () => {
  assert.match(read("src/components/NextUpCard.tsx"), /if \(flags\.tripTabs\) revealSection\("hotel-title"\);/);
  const view = read("src/components/TripView.tsx");
  assert.match(view, /if \(tabs\) showTab\("map", "jump"\);/, "a Next up jump or a chat's link step goes to the map");
});

test("TT11 a Sheet: a modal dialog at the bottom on a phone and in the middle from md; Escape, a tap outside and Close shut it", () => {
  const sheet = read("src/components/Sheet.tsx");
  assert.match(sheet, /showModal\(\)/);
  assert.match(sheet, /aria-label=\{label\}/);
  assert.match(sheet, /mb-0/, "a phone: the bottom edge");
  assert.match(sheet, /md:m-auto/, "from md: the middle");
  assert.match(sheet, /e\.target === e\.currentTarget && e\.currentTarget\.close\(\)/, "a tap on the backdrop closes it");
  assert.match(sheet, />Close</);
  assert.match(sheet, /console\.info\("\[tg-trip\] sheet open=%s", name\)/);
  assert.match(sheet, /console\.info\("\[tg-trip\] sheet close=%s", name\)/);
  assert.match(sheet, /export function InSheet/, "flag off: the same form, inline");
});

test("TT12 every form opens in a sheet with the flag on (Q3)", () => {
  const view = read("src/components/TripView.tsx");
  assert.match(view, /<InSheet on=\{flags\.tripTabs\} name="trip-details" label="Edit name and dates"/);
  assert.match(view, /<Sheet name="hotel" label="Where we're staying"/);
  assert.match(view, /<Sheet name="plan" label="Add a plan"/);
  assert.match(view, /<Sheet name="plan-change" label="Use a different plan"/);
  assert.match(view, /<Sheet name="wallet" label="Add a wallet"/);
  assert.match(view, /<Sheet name="wallet-change" label="Use a different wallet"/);
  assert.match(view, /<Sheet name="delete" label="Delete this trip"/);
  assert.match(view, /<Sheet name="recap" label="Trip recap"/, "the recap's choices are a form too");
  assert.match(read("src/components/TripPeople.tsx"), /<Sheet name="people" label="Edit the list"/);
});

test("TT13 flag off: the stacked page and its inline forms are today's", () => {
  const view = read("src/components/TripView.tsx");
  assert.match(view, /\{tabs \? \(/, "one branch for the tabs");
  assert.match(view, /<PlanSection trip=\{trip\} busy=\{busy \|\| planWriting\} write=\{write\} \/>/, "today's stack still renders when off");
  const sheet = read("src/components/Sheet.tsx");
  assert.match(sheet, /if \(!on\) return <>\{children\}<\/>;/);
});

test("TT14 the Map tab is never blank: a ready-made plan draws its own map, a plan that didn't open says so", () => {
  const view = read("src/components/TripView.tsx");
  assert.match(view, /\{mapLoading\}\s*\{plainMap\}\s*\{progress\}\s*<\/TabPanel>/);
  assert.match(view, /<OverworldMap itinerary=\{plain\} \/>/);
  assert.match(view, /plain\.trip_date !== trip\.start_date \|\| plain\.return_date !== trip\.return_date/, "the plan's own dates are named when the trip's differ");
  assert.match(view, /plainConfirm && /, "the operator note stays");
  assert.match(view, /The plan didn&apos;t open\./);
});
