"use client";

// Trip tabs (owner, 2026-12-17, spec UX-tabs-motion part A, Q2): Map | Tickets | Money | Trip in a bar that sticks to
// the top while the page scrolls. WAI-ARIA tabs: one tab stop, arrows move along, each tab controls its panel.

import { useRef, type ReactNode } from "react";
import { PixelButton, cx } from "@/components/pixel";
import { TRIP_TABS, type TripTab, tabAfterKey } from "@/lib/tripTabs";

export function TripTabs({ tab, onPick }: { tab: TripTab; onPick: (tab: TripTab) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  return (
    <div className="sticky top-0 z-20 -mx-4 bg-background px-4 py-2 md:mx-0 md:px-0">
      <div ref={bar} role="tablist" aria-label="Trip sections" className="grid grid-cols-4 gap-2"
        onKeyDown={(e) => {
          const next = tabAfterKey(tab, e.key);
          if (!next) return;
          e.preventDefault();
          onPick(next);
          bar.current?.querySelector<HTMLButtonElement>(`#trip-tab-${next}`)?.focus();
        }}>
        {TRIP_TABS.map((t) => (
          <PixelButton key={t.id} id={`trip-tab-${t.id}`} variant={t.id === tab ? "primary" : "secondary"} role="tab" aria-selected={t.id === tab}
            aria-controls={`trip-panel-${t.id}`} tabIndex={t.id === tab ? 0 : -1} onClick={() => onPick(t.id)}
            className="min-w-0 px-1 text-sm whitespace-nowrap">
            {t.label}
          </PixelButton>
        ))}
      </div>
    </div>
  );
}

export function TabPanel({ id, tab, children }: { id: TripTab; tab: TripTab; children: ReactNode }) {
  return (
    <div id={`trip-panel-${id}`} role="tabpanel" aria-labelledby={`trip-tab-${id}`} hidden={id !== tab}
      className={cx("flex flex-col gap-6", id !== tab && "hidden")}>
      {children}
    </div>
  );
}
