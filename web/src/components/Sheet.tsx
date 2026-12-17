"use client";

// Trip tabs (owner, 2026-12-17, spec UX-tabs-motion part A, Q3): a form opens in a sheet instead of sitting on the page.
// A native modal dialog, as PlanDialog and WorldSheet are: it holds focus, Escape closes it, and focus goes back to the
// button that opened it. From the bottom edge on a phone, in the middle from md.

import { useEffect, useRef, type ReactNode } from "react";
import { PixelButton } from "@/components/pixel";

export function Sheet({ name, label, onClose, children }: {
  /** for the logs: trip-details, people, plan, wallet, hotel, delete */
  name: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    console.info("[tg-trip] sheet open=%s", name);
    return () => console.info("[tg-trip] sheet close=%s", name);
  }, [name]);
  return (
    <dialog ref={dialog} aria-label={label} onClose={(e) => e.target === e.currentTarget && onClose()}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="mb-0 mt-auto max-h-[85dvh] w-full max-w-none bg-transparent p-0 text-foreground backdrop:bg-screen-ink/60 md:m-auto md:max-h-[calc(100dvh-2rem)] md:w-[min(32rem,calc(100%-2rem))]">
      <div className="pixel-box flex flex-col gap-3 bg-card p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-foreground md:pb-4">
        <div className="flex items-start justify-between gap-3">
          <p className="text-base font-bold break-words">{label}</p>
          <PixelButton variant="secondary" onClick={() => dialog.current?.close()}>Close</PixelButton>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** With the tabs on, the form in a sheet; off, the same form inline, as today */
export function InSheet({ on, name, label, onClose, children }: {
  on: boolean;
  name: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!on) return <>{children}</>;
  return <Sheet name={name} label={label} onClose={onClose}>{children}</Sheet>;
}
