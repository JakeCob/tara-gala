"use client";

import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { PX, PixelBox, PixelButton, PixelCardLink, PixelLink, SectionTitle, cx } from "@/components/pixel";
import { fetchPremade, fetchSpots, manilaToday, type PremadeSummary } from "@/lib/api";
import { type NeedLink, chatRequest } from "@/lib/chat";
import { flags } from "@/lib/flags";
import { chatHere, cityOf, dateRange } from "@/lib/itinerary";
import { type NextUpJump, nextUp, nextUpLog } from "@/lib/nextUp";
import { type GuideIn, type SpotLite, focusAfter, toStored } from "@/lib/planEdit";
import { type Done, type PlanVersion, type Said, barSaid, copyLine, justChanged, newerPlan, undoConfirm, undoLabel } from "@/lib/planLines";
import { type Shown, acceptPlan, acceptSaved, afterPlanSaved, baseOf, canEdit, inStep, keepNewerPlan, shownFrom } from "@/lib/planState";
import {
  type Answer, type Hotel, chatAskDone, chatAskedFor, type PlanBase, type PlanSaved, type Trip, type TripLoad, type TripResult, afterGet, afterSaved, answerFrom, datesLine, fetchFile, forgetTrip,
  hotelMapsUrl, hotelTime, mapSlot, noteChecklist, planFailureMessage, planOutcome, rememberTrip, savedTrip, slugFromLink, toInput, toWallTime, tripApi, tripFailureMessage, tripProblem,
} from "@/lib/trip";
import { KaloyBeside } from "./Kaloy";
import LevelMap from "./LevelMap";
import OverworldMap from "./OverworldMap";
import NextUpCard, { NextUpLog, useManilaClock } from "./NextUpCard";
import { SaidText } from "./PlanBits";
import PlanEditBar from "./PlanEditBar";
import PlanChat from "./PlanChat";
import { KaloyFab } from "./KaloyFab";
import type { ChatAsk, ChatTools, PlanEditor, SaveOutcome } from "./PlanEditor";
import { HotelProof, PayoutQrs, SharedTickets } from "./TripFiles";
import TripPeople from "./TripPeople";
import TripRecap from "./TripRecap";
import { InSheet, Sheet } from "./Sheet";
import { TabPanel, TripTabs } from "./TripTabs";
import { TAB_EVENT, type TripTab, firstTab, tabFromHash } from "@/lib/tripTabs";
import { fetchItinerary, savedItinerary } from "@/lib/api";
import { fitPhoto } from "@/lib/shrink";
import { failureMessage, knownWalletsRaw, parseKnownWallets, rememberWallet, walletApi } from "@/lib/wallet";
import { afterRefetch, cardLine, newestOnly } from "@/lib/budgetPanel";
import { type BudgetResult, getBudget } from "@/lib/sessionBudget";
import type { Spending } from "./BudgetPanel";

type Notice = { text: string; error: boolean };
const subscribeNothing = () => () => {};
const subscribeOnline = (on: () => void) => {
  window.addEventListener("online", on);
  window.addEventListener("offline", on);
  return () => {
    window.removeEventListener("online", on);
    window.removeEventListener("offline", on);
  };
};
const VIEW_INTRO = "Each stop is a level. Tap one to mark it done or add photos, from any phone. The group stands on the last level done.";
const EDIT_INTRO = "Tap a stop to change, move or remove it. Each change saves right away, for everyone with the trip's link.";
const IGNORED: SaveOutcome = { ok: false, message: "", clash: false, ignored: true };
const NO_HOTEL: Hotel = { name: "", address: "", check_in: null, check_out: null, booking_ref: "", notes: "" };

/** This phone's note of the trip, with its wallet so the wallet page can find the payout QRs */
const remember = (trip: Trip) =>
  rememberTrip({ slug: trip.share_slug, name: trip.name, start_date: trip.start_date, wallet_slug: trip.wallet?.share_slug ?? null });

/** Fetch every shared ticket, QR and booking once, so the service worker keeps them: tickets have to open at the
 * terminal offline. Not again on each 30-second poll. Photos are kept as they're viewed instead: up to 300 of them is
 * too much to fetch up front. */
function keepFilesOffline(trip: Trip, kept: Set<string>) {
  for (const f of trip.files) {
    if (f.kind !== "photo" && !kept.has(f.id)) void fetchFile(trip.share_slug, f.id).then((blob) => blob && kept.add(f.id));
  }
}

/**
 * TG-52: one trip, by its secret link. The plan, the shared wallet, the hotel, and the shared tickets and payout QRs
 * live here; the plan and the wallet keep their own links and pages. Everyone with the link can change it, as with a wallet. The service worker keeps the
 * last copy, so it opens offline once it has been opened with signal.
 */
export default function TripView({ slug }: { slug: string }) {
  const router = useRouter();
  const [load, setLoad] = useState<TripLoad>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // review M1: a plan write waits for a session write that's out, read in the same tick
  const [notice, setNotice] = useState<Notice | null>(null);
  const keptFiles = useRef(new Set<string>());
  const shownAt = useRef(0); // TG-54: how new the trip on screen is: when its GET left, or when a write landed
  // TG-69: the Next up card's Manila clock, and where its buttons last sent the map. With the flag off the clock starts
  // nothing, and neither the jump nor the fold is passed on, so the page is main's
  const clock = useManilaClock(flags.nextUp);
  const [jump, setJump] = useState<(NextUpJump & { n: number }) | undefined>(undefined);

  // TG-57: the worker's copy shows at once, so the map doesn't wait on two API calls in a row. The GET below replaces it
  useEffect(() => {
    let live = true;
    void savedTrip(slug).then((saved) => {
      if (!live || !saved) return;
      console.info("[tg-trip] load saved copy");
      shownAt.current ||= saved.savedAt;
      setLoad((prev) => afterSaved(prev, saved.trip));
    });
    return () => {
      live = false;
    };
  }, [slug]);

  useEffect(() => {
    let live = true;
    const left = Date.now();
    tripApi.get(slug).then((r) => {
      if (!live) return;
      const from = answerFrom(r, left);
      const overtaken = from < shownAt.current;
      console.info("[tg-trip] load ok=%s", r.ok ? (overtaken ? "overtaken" : r.savedAt ? "saved" : "yes") : r.why);
      if (r.ok && !overtaken) {
        shownAt.current = from;
        remember(r.trip);
        keepFilesOffline(r.trip, keptFiles.current);
      }
      setLoad((prev) => afterGet(prev, r, slug, overtaken));
      // e2e W-4: after a save whose answer was lost, only a live answer that left after it says what the server has
      const lost = lostRef.current;
      if (lost && left >= lost.at) {
        const fresh = r.ok && !r.savedAt;
        console.info("[tg-trip] plan lost answer recovered=%s", fresh ? "yes" : "no");
        lostRef.current = fresh ? null : { ...lost, failed: true };
        setLost(lostRef.current);
      }
    });
    return () => {
      live = false;
    };
  }, [slug, reloads]);

  // Others change the trip from their phones: fetch again whenever this one comes back to the app, and every
  // 30 seconds while it's open, so the progress map moves on every phone
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setReloads((n) => n + 1);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => document.visibilityState === "visible" && setReloads((n) => n + 1), 30_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);

  // The plan's guide (day tables, buses, pick, budget, to-dos): the trip's checklist and progress map. TG-61: a copy's
  // plan changes under its slug, so the screen holds the plan with its version, from one answer, and every answer goes
  // through the guard: never another plan's, never an older version (review M1, M2)
  const planSlug = load.state === "ready" ? load.trip.itinerary_slug : null;
  const planSeq = load.state === "ready" ? (load.trip.plan_edits?.seq ?? null) : null;
  const [shown, setShown] = useState<Shown | null>(null);
  const [planMiss, setPlanMiss] = useState<string | null>(null); // this plan's fetch failed or came back older: the polls try again
  const shownRef = useRef<Shown | null>(null);
  const sessionSlug = useRef<string | null>(null);
  const tripRef = useRef<Trip | null>(null);
  // W-11: before paint, so a tap always reads the plan that's on screen
  useLayoutEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  useEffect(() => {
    sessionSlug.current = planSlug;
    tripRef.current = load.state === "ready" ? load.trip : null;
  }, [planSlug, load]);
  const retry = planMiss === planSlug ? reloads : 0; // a failed fetch tries again with the polls
  useEffect(() => {
    if (!planSlug) return;
    let live = true;
    void savedItinerary(planSlug).then((saved) => {
      if (!live || !saved) return;
      const next = shownFrom(saved.body);
      console.info("[tg-trip] guide saved copy seq=%s", next.seq ?? "none");
      setShown((prev) => (acceptSaved(prev, next, sessionSlug.current) ? next : prev));
    });
    fetchItinerary(planSlug).then(
      (it) => {
        if (!live) return;
        const next = shownFrom(it ?? { share_slug: planSlug });
        const took = acceptPlan(shownRef.current, next, sessionSlug.current);
        console.info("[tg-trip] guide seq=%s took=%s", next.seq ?? "none", took ? "yes" : "no");
        setPlanMiss(took ? null : planSlug); // an older answer (the worker's copy, offline) keeps waiting for the newer plan
        setShown((prev) => (acceptPlan(prev, next, sessionSlug.current) ? next : prev));
      },
      () => {
        console.info("[tg-trip] guide failed live=%s", live);
        if (live) setPlanMiss(planSlug); // offline with no copy: the rest of the trip still shows
      },
    );
    return () => {
      live = false;
    };
  }, [planSlug, planSeq, retry]);

  // TG-62 GW2: the wallet's spending, for the Budget panel and the Shared expenses card. Loaded with the trip and when
  // its wallet changes, then again each time the Budget menu opens (ux §5). Flag off: no request at all (G32)
  const [spend, setSpend] = useState<"loading" | BudgetResult | null>(flags.budgetLines ? "loading" : null);
  const walletOf = load.state === "ready" ? (load.trip.wallet?.share_slug ?? "") : null; // "": the trip has no wallet
  const fetchBudget = useCallback(async (): Promise<BudgetResult> => {
    console.info("[tg-trip] budget load"); // a request that stalls shows as a load with no answer
    const r = await getBudget(slug);
    console.info("[tg-trip] budget ok=%s state=%s lines=%d members=%d", r.ok ? "yes" : r.why, r.ok ? r.budget.state : "none", r.ok ? r.budget.lines.length : 0, r.ok ? r.budget.member_count : 0);
    return r;
  }, [slug]);
  const [newest] = useState(() => newestOnly<BudgetResult>()); // tg-review N1: an older answer that lands last is dropped
  useEffect(() => {
    if (!flags.budgetLines) return;
    if (walletOf === null) return; // once the trip is on screen, so a trip with a wallet loads it once, not twice
    let live = true;
    void newest(fetchBudget()).then((r) => live && r && setSpend(r));
    return () => {
      live = false;
    };
  }, [fetchBudget, newest, walletOf]);
  const knownRaw = useSyncExternalStore(subscribeNothing, knownWalletsRaw, () => null);

  // TG-61: editing the plan. Edit mode belongs to this phone only, and isn't remembered (ux.md §3)
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [editing, setEditing] = useState(false);
  const [planWriting, setPlanWriting] = useState(false);
  const writingPlan = useRef(false); // set in the handler, so a second tap in the same tick sees it
  const [planSaid, setPlanSaid] = useState<Said | string>("");
  const [otherLine, setOtherLine] = useState<Said | string>("");
  // TG-61 PR 2: the chat is the page's, so it outlives the map's slot while a first copy loads (audit G1)
  // TG-75: the home page's Ask Kaloy asked for this trip, so the chat starts open; it draws once the plan's chat can open
  const [chatting, setChatting] = useState<{ ask: ChatAsk | null } | null>(() =>
    flags.kaloyFabHome && typeof window !== "undefined" && chatAskedFor(slug) ? { ask: null } : null);
  const [linkAsk, setLinkAsk] = useState<{ need: NeedLink; n: number } | null>(null);
  const clashWait = useRef<"edit" | "undo" | null>(null);
  // e2e W-4 (ux §3.3): a save whose answer was lost may have landed. Editing waits until a live session answer says
  const [lost, setLost] = useState<{ at: number; failed: boolean } | null>(null);
  const lostRef = useRef<{ at: number; failed: boolean } | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  // A 409 names the newer plan: editing waits until it's on screen, not only until the session's refetch says so
  const [clashAt, setClashAt] = useState<PlanBase | null>(null);
  const clashAtRef = useRef<PlanBase | null>(null);
  // Only while the trip is still on that plan: if it moved to another one, there's nothing to wait for
  const behind = (s: Shown | null, at: PlanBase | null, tripPlan: string | null | undefined) =>
    !!at && tripPlan === at.itinerary_slug && !(s?.slug === at.itinerary_slug && (s.seq ?? 0) >= at.seq);
  const mine = useRef(new Map<number, number>()); // this phone's own versions, and when: Undo asks first otherwise
  // TG-67: the plan's city, from the plan on screen (Baguio until it loads, and for every Baguio plan)
  const city = cityOf(shown ?? {});
  const cityRef = useRef(city);
  useLayoutEffect(() => {
    cityRef.current = city;
  }, [city]);
  const [rawSpots, setRawSpots] = useState<SpotLite[] | null>(null);
  // Filtered at render, so the other town's spots never show and a plan that moves to another city refilters
  const spots = useMemo(() => (rawSpots ? rawSpots.filter((s) => s.city === city) : null), [rawSpots, city]);
  const spotsAsked = useRef(false);
  // TG-64 review M2: one function for the page's life, so the map's thumbnails never fetch again on a render or a poll
  const fetchPhoto = useCallback((id: string) => fetchFile(slug, id), [slug]);
  const wantSpots = useCallback(() => {
    if (spotsAsked.current) return;
    spotsAsked.current = true;
    void fetchSpots().then((list) => {
      console.info("[tg-trip] plan spots ok=%s count=%d city=%s", list ? "yes" : "no", list?.length ?? 0, cityRef.current);
      if (list) setRawSpots(list);
      else spotsAsked.current = false; // try again on the next find
    });
  }, []);
  // TG-67: the chat stays Baguio's (owner decision 2) unless NEXT_PUBLIC_CHAT_ALL_CITIES is on, so a plan elsewhere has
  // no chat entry. Said once per page, and so is a non-Baguio chat that shows
  const chatHiddenLogged = useRef(false);
  useEffect(() => {
    if (chatHiddenLogged.current || city === "Baguio" || !flags.planEditing || !flags.chatbotLive) return;
    chatHiddenLogged.current = true;
    if (chatHere(city, flags.chatAllCities)) console.info("[tg-trip] plan chat shown city=%s all_cities=on", city);
    else console.info("[tg-trip] plan chat hidden city=%s", city);
  }, [city]);

  // A newer plan landed: after a clash, say what changed; from another phone, say so above the tabs (ux.md §6)
  const lastPlan = useRef<{ slug: string; seq: number | null } | undefined>(undefined); // the last plan on screen in step
  const trip0 = load.state === "ready" ? load.trip : null;
  const synced = !!trip0 && inStep(shown, trip0);
  useEffect(() => {
    if (!shown || !synced) return;
    const now = { slug: shown.slug, seq: shown.seq };
    const before = lastPlan.current;
    lastPlan.current = now;
    const seq = now.seq;
    const v = seq === null ? undefined : trip0?.plan_edits?.versions.find((x) => x.seq === seq);
    if (clashWait.current && seq !== null) {
      console.info("[tg-trip] plan caught up after clash seq=%d", seq);
      if (clashWait.current === "undo") {
        setPlanSaid("Someone just changed the plan, so there's a newer change to undo.");
        setChangesOpen(true); // e2e W-3: with Changes opened (ux §6)
      } else setPlanSaid(v ? justChanged(v) : "");
      clashWait.current = null;
    } else if (seq !== null && newerPlan(before, now) && v && !mine.current.has(seq)) {
      // e2e W-1: the first copy from another phone counts too
      console.info("[tg-trip] plan other phone seq=%d", seq);
      setOtherLine(justChanged(v));
    }
  }, [shown, synced, trip0]);

  // TG-57: a first open's GETs go past the service worker: ask again once it's here, so the next open has its copies.
  // Only the worker needs these answers, so the GET the screen is waiting on carries on
  useEffect(() => {
    // Pre-trip check 2026-11-25: this page and its plan's page, or a first visit doesn't open offline. The worker skips
    // a page it already has, so asking on each load costs a cache look-up; the plan is known only once the trip loads
    const savePages = () =>
      navigator.serviceWorker?.controller?.postMessage({ type: "tg-sw:save-page", paths: [`/t/${slug}`, ...(planSlug ? [`/i/${planSlug}`] : [])] });
    savePages();
    const keepCopies = () => {
      console.info("[tg-trip] worker took over, saving copies");
      void tripApi.get(slug);
      if (planSlug) fetchItinerary(planSlug).catch(() => undefined);
      savePages();
    };
    navigator.serviceWorker?.addEventListener("controllerchange", keepCopies);
    return () => navigator.serviceWorker?.removeEventListener("controllerchange", keepCopies);
  }, [slug, planSlug]);

  // TG-75: the floating Ask Kaloy shows once this plan's chat can open (the chatTools test below) with a plan on screen
  const fabReady = flags.kaloy && flags.kaloyFab && flags.planEditing && flags.chatbotLive && chatHere(city, flags.chatAllCities) && !!shown;
  // TG-75: the home page's note is read once: clear it as the trip mounts, so a reload or Back opens the chat closed
  useEffect(() => {
    if (!flags.kaloyFabHome || !chatAskedFor(slug)) return;
    console.info("[tg-trip] chat open from=home-page");
    chatAskDone();
  }, [slug]);
  // TG-75: note on this phone whether the trip's plan has a checklist, so the home page's Ask Kaloy skips a trip whose
  // chat can't open (a ready-made plan, or no plan yet). Only once the plan on screen is this trip's (test, 2026-12-17)
  const loaded = load.state === "ready";
  useEffect(() => {
    if (!loaded) return;
    const has = !planSlug ? false : shown?.slug === planSlug ? !!shown.guide : null;
    if (has !== null && noteChecklist(slug, has)) console.info("[tg-trip] checklist noted has=%s", has ? "yes" : "no");
  }, [slug, loaded, planSlug, shown]);

  // Trip tabs (owner 2026-12-17, spec UX-tabs-motion part A): Map | Tickets | Money | Trip, the tab in the hash
  const tabs = flags.tripTabs;
  const [tab, setTab] = useState<TripTab>("map");
  const tabSet = useRef(false);
  const showTab = useCallback((next: TripTab, from: string) => {
    setTab(next);
    if (window.location.hash !== `#${next}`) history.replaceState(history.state, "", `#${next}`);
    console.info("[tg-trip] tab=%s from=%s", next, from);
  }, []);
  const hasPlan = load.state === "ready" ? !!load.trip.itinerary_slug : null;
  useEffect(() => {
    if (!tabs || hasPlan === null || tabSet.current) return;
    tabSet.current = true; // once: a plan added later doesn't move anyone off the tab they're on
    showTab(firstTab(window.location.hash, hasPlan), "open");
  }, [tabs, hasPlan, showTab]);
  // A link to a section (BudgetPanel's #money-title) or Next up's Add the hotel: its tab, then the section
  useEffect(() => {
    if (!tabs) return;
    const go = (hash: string, from: string) => {
      const at = tabFromHash(hash);
      if (!at) return;
      showTab(at.tab, from);
      const section = at.section;
      if (section) requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({ block: "start" })));
    };
    const onHash = () => go(window.location.hash, "hash");
    const onShow = (e: Event) => go(`#${(e as CustomEvent<string>).detail}`, "jump");
    window.addEventListener("hashchange", onHash);
    window.addEventListener(TAB_EVENT, onShow);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener(TAB_EVENT, onShow);
    };
  }, [tabs, showTab]);

  if (load.state === "loading") return <p className="text-sm text-muted">Opening the trip...</p>;
  if (load.state === "error") {
    return (
      <KaloyBeside pose="sad" fill>
        <PixelBox as="p" tone="alertText" className="p-4 text-sm">
          {load.why === "offline" ? "No signal, and this trip isn't saved on this phone yet. Open it once with signal." : tripFailureMessage({ why: load.why })}
        </PixelBox>
      </KaloyBeside>
    );
  }
  const trip = load.trip;
  const spending: Spending = {
    load: spend ?? "loading",
    walletSlug: trip.wallet?.share_slug ?? null,
    me: parseKnownWallets(knownRaw).find((w) => w.slug === trip.wallet?.share_slug)?.me ?? null,
    returnDate: trip.return_date,
    today: manilaToday(),
    onOpen: () => void newest(fetchBudget()).then((r) => r && setSpend((prev) => afterRefetch(prev, r))),
  };

  async function write(action: string, op: () => Promise<TripResult>, done: string): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    const r = await apply(action, op);
    setBusy(false);
    setNotice(r.ok ? { text: done, error: false } : { text: tripFailureMessage(r), error: true });
    return r.ok;
  }

  /** A write with no notice, for controls that show their own result (TG-58). */
  async function apply(action: string, op: () => Promise<TripResult>): Promise<TripResult> {
    setBusy(true); // one write at a time on the page: each answer is the whole trip, so two could land out of order (TG-54)
    busyRef.current = true;
    const r = await op();
    setBusy(false);
    busyRef.current = false;
    console.info("[tg-trip] %s ok=%s", action, r.ok ? "yes" : r.why);
    if (!r.ok) return r;
    shownAt.current = Date.now();
    // review M1: only attach and detach move the plan; any other answer never puts back an older plan than the screen's
    const moves = action === "itinerary-attach" || action === "itinerary-detach";
    setLoad((prev) => {
      if (moves || prev.state !== "ready") return { state: "ready", trip: r.trip };
      const next = keepNewerPlan(prev.trip, r.trip);
      if (next !== r.trip) console.info("[tg-trip] %s kept plan seq=%s answer_seq=%s", action, prev.trip.plan_edits?.seq ?? "none", r.trip.plan_edits?.seq ?? "none");
      return { state: "ready", trip: next };
    });
    remember(r.trip);
    void tripApi.get(slug); // the service worker saves GETs, not this write: refresh the offline copy
    return r;
  }

  /**
   * TG-61: one plan write. The change is worked out from the plan on screen at the moment it goes, with that plan's
   * own base, so a second tap can never pair a new base with an old plan (review M1). A tap while a write is out, or
   * while a newer plan isn't on screen yet, is ignored, not queued (ux.md §3.3).
   */
  async function planWrite(action: string, run: (base: PlanBase, stored: GuideIn) => Promise<Answer<PlanSaved>> | null, done: Done, anchor: string | null, source: PlanVersion["source"]): Promise<SaveOutcome> {
    const s = shownRef.current;
    const t = tripRef.current;
    if (writingPlan.current || !s?.guide || !t || !canEdit(s, t, navigator.onLine, busyRef.current || !!lostRef.current || behind(s, clashAtRef.current, t?.itinerary_slug))) {
      console.info("[tg-trip] plan %s ignored", action);
      return IGNORED;
    }
    const base = baseOf(s); // the same object as the guide below: never a base from one answer and a plan from another
    const req = run(base, toStored(s.guide));
    if (!req) {
      console.info("[tg-trip] plan %s no change", action);
      return IGNORED;
    }
    writingPlan.current = true;
    setPlanWriting(true);
    setPlanSaid("Saving...");
    const r = await req;
    writingPlan.current = false;
    setPlanWriting(false);
    console.info("[tg-trip] plan %s ok=%s base_seq=%d seq=%s", action, planOutcome(r), base.seq, r.ok ? (r.body.itinerary.seq ?? "none") : "-");
    if (!r.ok) {
      const message = planFailureMessage(r);
      if (r.why === "clash") {
        clashWait.current = source === "undo" ? "undo" : "edit";
        clashAtRef.current = r.clash ?? null;
        setClashAt(clashAtRef.current);
        if (!r.clash) {
          // A 409 that names no plan: wait for the session's own word, as after a lost answer
          lostRef.current = { at: Date.now(), failed: false };
          setLost(lostRef.current);
        }
      }
      if (r.why === "clash" || r.why === "offline" || r.why === "server") setReloads((n) => n + 1); // the newer plan, or an answer that may have been lost
      // e2e W-4: online, a request that got no answer may have landed: wait for the server's word (ux §3.3)
      const lostAnswer = r.why === "offline" && navigator.onLine;
      if (lostAnswer) {
        lostRef.current = { at: Date.now(), failed: false };
        setLost(lostRef.current);
      }
      setPlanSaid(r.why === "clash" || lostAnswer ? "Updating the map..." : r.why === "offline" ? "Editing needs signal. Your last change wasn't saved." : message);
      return { ok: false, message, clash: r.why === "clash" };
    }
    const saved = r.body;
    const next = shownFrom(saved.itinerary);
    mine.current.set(next.seq ?? 0, Date.now());
    sessionSlug.current = saved.itinerary.share_slug; // R1: a save under the trip's lock names its current plan
    shownRef.current = next;
    shownAt.current = Date.now(); // a session GET that left before this save would put the old plan back
    setLoad((prev) => (prev.state === "ready" ? { state: "ready", trip: afterPlanSaved(prev.trip, saved, source, new Date().toISOString()) } : prev));
    setShown((prev) => (acceptPlan(prev, next, saved.itinerary.share_slug) ? next : prev));
    const g = next.guide;
    // F13 FINAL: a lead for what happened, then the server's first line as sent; no level numbers
    const how = done.kind === "undo" ? (done.redo ? "redo" : "undo") : done.kind === "chat" ? "chat" : "save";
    // UX review Must 2: after Undo, the lines of the version it took back; after Redo, the redo's own
    setPlanSaid(barSaid(how === "undo" && done.kind === "undo" && done.undone ? done.undone.changes : saved.changes, how, { firstCopy: s.seq === null }));
    setReloads((n) => n + 1); // the session's own answer, so the worker keeps the new plan's link
    const key = anchor && g ? focusAfter(s.guide, g, anchor) : null;
    const day = key && g?.days.find((d) => d.rows.some((r) => r.key === key))?.day;
    return g ? { ok: true, guide: g, focus: key && day ? { key, day } : null } : { ok: false, message: "", clash: false };
  }

  async function onUndo() {
    const edits = tripRef.current?.plan_edits;
    if (!edits || edits.versions[0]?.seq === 0) {
      console.info("[tg-trip] plan undo nothing");
      return setPlanSaid("Nothing to undo yet.");
    }
    const ask = undoConfirm(edits, mine.current, Date.now());
    if (ask && !window.confirm(ask)) {
      console.info("[tg-trip] plan undo declined");
      return;
    }
    const redo = undoLabel(edits) === "Redo";
    await planWrite("plan-undo", (base) => tripApi.undoPlan(slug, base), { kind: "undo", redo, undone: (redo ? edits.versions[1] : edits.versions[0]) ?? null }, null, "undo");
  }

  const onFail = (text: string) => setNotice({ text, error: true });
  const slot = mapSlot(trip.itinerary_slug, shown ? { plan: shown.slug, guide: shown.guide } : planMiss ? { plan: planMiss, guide: null } : null);
  const theGuide = slot === "frame" ? null : slot;
  const up = flags.nextUp ? nextUp({ today: clock.today, now: clock.now, trip, guide: slot, city }) : null;
  const jumpTo = (j: NextUpJump) => {
    console.info("[tg-trip] next-up jump to=%s", j.key ? "level" : j.menu ?? "world");
    if (tabs) showTab("map", "jump");
    setJump((prev) => ({ ...j, n: (prev?.n ?? 0) + 1 }));
  };
  // review M2: the newer plan didn't come, or came back older; e2e W-4: or the answer to a save was lost and still is
  const stale = (!!shown && !synced && planMiss === trip.itinerary_slug) || !!lost?.failed;
  const waiting = !!lost || behind(shown, clashAt, trip.itinerary_slug);
  const editable = canEdit(shown, trip, online, planWriting || busy || waiting);
  const barStatus = !online
    ? typeof planSaid === "string" && planSaid.startsWith("Editing needs signal") ? planSaid : "Editing needs signal. Your last change was saved."
    : stale ? "Saved, but the map hasn't caught up. Check your signal, then tap Reload the plan." : (!synced && !planWriting && shown) || waiting ? "Updating the map..." : planSaid;
  const chatTools: ChatTools | null = flags.planEditing && flags.chatbotLive && chatHere(city, flags.chatAllCities) && !!shown?.guide ? {
    slug,
    city,
    send: async (log, text, focus) => {
      const s = shownRef.current;
      if (!s) return { ok: false, why: "rejected" };
      const r = await tripApi.chat(slug, chatRequest(baseOf(s), log, text, focus)); // the plan on screen as the question goes (review M1)
      if (!r.ok && r.why === "clash") setReloads((n) => n + 1); // another phone saved first: fetch the newer plan to ask about
      return r;
    },
    // The proposal's own plan and base, never the base of a newer plan: a stale proposal gets the server's 409 (review M1)
    apply: (p) => planWrite("plan-chat-apply", () => tripApi.savePlan(slug, p.base, p.stored, "chat", p.whys), { kind: "chat" }, null, "chat"),
    open: (ask) => setChatting({ ask }),
    need: linkAsk,
    took: (n) => setLinkAsk((a) => (a?.n === n ? null : a)),
  } : null;
  // TG-75: the floating Ask Kaloy (owner, 2026-11-24): any time this plan has a chat, not only in Edit the plan
  // Only a plan with a checklist has a chat: a ready-made plan has none, and its chat got 422 no_guide (test, 2026-12-16)
  const fab = fabReady && !!chatTools;
  const editor: PlanEditor | undefined = flags.planEditing && theGuide ? {
    editing,
    city,
    can: editable,
    online,
    writing: planWriting,
    status: barStatus,
    places: trip.places ?? [],
    spots,
    wantSpots,
    edits: trip.plan_edits ?? null,
    save: (action, edit, done, anchor) => planWrite(action, (base, g) => {
      const next = edit(g);
      return next ? tripApi.savePlan(slug, base, next, "hand") : null;
    }, done, anchor, "hand"),
    suggest: async (at, place) => {
      const s = shownRef.current;
      if (!s) return { ok: false, why: "rejected" };
      const r = await tripApi.suggest(slug, { base: baseOf(s), at, place });
      console.info("[tg-trip] plan suggest at=%s place=%s ok=%s", Object.keys(at)[0], Object.keys(place)[0], planOutcome(r));
      return r;
    },
    addPlace: (link, name, pin) => tripApi.addPlace(slug, pin ? { link, name, pin } : { link, name }),
    startEditing: () => {
      console.info("[tg-trip] plan edit mode on after=add-place");
      setEditing(true);
    },
    chat: chatTools,
    entry: (addPlace) => (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap gap-2">
          <PixelButton variant="secondary" aria-disabled={!online || undefined}
            onClick={() => {
              if (!online) {
                console.info("[tg-trip] plan edit mode offline");
                return;
              }
              console.info("[tg-trip] plan edit mode on");
              setEditing(true);
            }}>
            Edit the plan
          </PixelButton>
          <PixelButton variant="secondary" aria-disabled={!online || undefined}
            onClick={() => {
              console.info("[tg-trip] plan add-place open=%s", online ? "yes" : "offline");
              if (online) addPlace();
            }}>
            Add a place
          </PixelButton>
        </div>
        {!online && <p className={PX.meta}>Editing and ticking stops need signal.</p>}
      </div>
    ),
    top: (addPlace) => (
      <>
        {editing && (
          <PlanEditBar edits={trip.plan_edits ?? null} status={barStatus} can={editable} changesOpen={changesOpen} onChanges={() => setChangesOpen((o) => !o)} online={online} stale={stale} today={manilaToday()}
            onAddPlace={addPlace} onUndo={() => void onUndo()} onReload={() => setReloads((n) => n + 1)}
            onDone={() => {
              console.info("[tg-trip] plan edit mode off");
              setEditing(false);
            }} />
        )}
        <p role="status" aria-live="polite" className="text-sm empty:sr-only"><SaidText said={otherLine} /></p>
      </>
    ),
  } : undefined;
  const mapLoading = slot === "frame" && (
      <section data-map-loading aria-label="Trip progress" aria-busy="true" className="flex flex-col gap-3">
        <SectionTitle>Trip progress</SectionTitle>
        <div className="grid min-h-[70vh]">
          <PixelBox className="flex justify-center p-4">
            <p className="text-sm text-muted">Opening the map...</p>
          </PixelBox>
        </div>
      </section>
    );
  // A ready-made plan has no checklist, so no level map: the Map tab draws the plan page's map instead, and a plan that
  // didn't open says so. Before this the tab was empty (owner's test, 2026-12-18)
  const plain = tabs && slot === null && shown?.slug === trip.itinerary_slug ? shown?.plain : undefined;
  const plainConfirm = plain?.outbound.trip?.confirm_note ?? plain?.return.trip?.confirm_note;
  const plainMap = plain ? (
    <section aria-labelledby="plain-map-title" className="flex flex-col gap-3">
      <SectionTitle id="plain-map-title">The plan</SectionTitle>
      {(plain.trip_date !== trip.start_date || plain.return_date !== trip.return_date) && (
        <PixelBox className="p-4 text-sm">
          This plan was made for {dateRange(plain.trip_date, plain.return_date)}. Your trip is {dateRange(trip.start_date, trip.return_date)}, so check that each bus runs on your dates.
        </PixelBox>
      )}
      {plain.issues.length > 0 && <PixelBox className="p-4 text-sm"><p className="font-semibold">Some of this plan has changed since it was saved. Check the marked buses and stops before you go.</p></PixelBox>}
      <p className="text-sm">Tap a stop or a ride for details.</p>
      {plainConfirm && <p className={PX.meta}>{plainConfirm}</p>}
      <div className="w-full md:max-w-md"><OverworldMap itinerary={plain} /></div>
    </section>
  ) : tabs && trip.itinerary_slug && slot === null ? (
    <PixelBox className="flex flex-col gap-3 p-4">
      <p className="text-sm">The plan didn&apos;t open. Check your signal, then try again.</p>
      <PixelButton variant="primary" className="self-start px-4 text-sm" onClick={() => setReloads((n) => n + 1)}>Try again</PixelButton>
    </PixelBox>
  ) : null;
  const progress = theGuide && (
      <section aria-labelledby="progress-title" className="flex flex-col gap-3">
        <SectionTitle id="progress-title">Trip progress</SectionTitle>
        <p className="text-sm text-muted md:max-w-prose">{editing && editor ? EDIT_INTRO : VIEW_INTRO}</p>
        <LevelMap
          guide={theGuide}
          city={city}
          party={shown?.party}
          marks={trip.marks}
          editor={editor}
          copyLine={copyLine(!!shown?.edited, trip.plan_edits)}
          spending={flags.budgetLines ? spending : undefined}
          photos={{
            files: trip.files,
            fetch: fetchPhoto,
            onAdd: async (rowKey, picked) => {
              let added = 0;
              let skipped = 0;
              for (const file of picked) {
                const photo = await fitPhoto(file);
                if (!photo) {
                  skipped++;
                  continue;
                }
                const ok = await write("photo-add", () => tripApi.addFile(slug, "photo", photo, rowKey ? { row_key: rowKey } : {}), "");
                if (!ok) {
                  if (added) setNotice((n) => n && { ...n, text: `${added} of ${picked.length} photos added. ${n.text}` });
                  return;
                }
                added++;
              }
              console.info("[tg-trip] photo-add added=%d skipped=%d", added, skipped);
              if (skipped) setNotice({ text: `${skipped === 1 ? "One picture" : `${skipped} pictures`} couldn't be shrunk to share. Try a screenshot instead.`, error: true });
              else if (added) setNotice({ text: `${added} photo${added === 1 ? "" : "s"} added.`, error: false });
            },
            onDelete: (file) => void write("photo-delete", () => tripApi.deleteFile(slug, file.id), "Photo deleted."),
          }}
          busy={busy || planWriting}
          problem={notice?.error ? notice.text : null}
          said={notice && !notice.error ? notice.text : ""}
          onOpenLevel={() => setNotice(null)}
          onTick={(key, done) =>
            write(done ? "tick" : "untick", () => (done ? tripApi.mark(slug, key, "done") : tripApi.unmark(slug, key)), done ? "Ticked." : "Unticked.")
          }
          onPick={(pickKey, option) => write("pick", () => tripApi.mark(slug, `pick:${pickKey}`, option), `Picked ${option}.`)}
          jump={flags.nextUp ? jump : undefined}
        />
      </section>
    );
  const noticeBox = (
    <div aria-live="polite">
      {notice &&
        (notice.error ? (
          <PixelBox as="p" tone="alertText" className="p-4 text-sm">
            {notice.text}
          </PixelBox>
        ) : (
          <p className="text-sm">{notice.text}</p>
        ))}
    </div>
  );
  const deleteTrip = (
    <DeleteTrip
      trip={trip}
      onDeleted={() => {
        forgetTrip(slug);
        router.push("/trip");
      }}
    />
  );
  return (
    <div className="flex flex-col gap-6">
    {tabs ? (
      <>
        <TripTabs tab={tab} onPick={(t) => showTab(t, "tap")} />
        {noticeBox}
        <TabPanel id="map" tab={tab}>
          {up && <NextUpCard up={up} onJump={jumpTo} />}
          {!trip.itinerary_slug && (
            <PixelBox className="flex flex-col gap-3 p-4">
              <p className="text-sm text-muted">No plan yet. Add one on the Trip tab.</p>
              <PixelButton variant="primary" className="self-start px-4 text-sm" onClick={() => showTab("trip", "tap")}>
                Go to the Trip tab
              </PixelButton>
            </PixelBox>
          )}
          {mapLoading}
          {plainMap}
          {progress}
        </TabPanel>
        <TabPanel id="tickets" tab={tab}>
          <SharedTickets trip={trip} busy={busy} write={write} onFail={onFail} />
          <PayoutQrs trip={trip} busy={busy} write={write} onFail={onFail} />
        </TabPanel>
        <TabPanel id="money" tab={tab}>
          <WalletSection trip={trip} busy={busy} write={write} setNotice={setNotice}
            spent={flags.budgetLines && spend !== "loading" && spend?.ok ? cardLine(spend.budget) : null} />
        </TabPanel>
        <TabPanel id="trip" tab={tab}>
          <div className="flex flex-col gap-6 md:grid md:grid-cols-2 md:items-start">
            <TripHeader trip={trip} busy={busy} write={write} />
            <TripPeople trip={trip} plan={slot} busy={busy} apply={apply} fold={up?.state === "during" || undefined} />
          </div>
          <div className="flex flex-col gap-5 md:grid md:grid-cols-2 md:items-start md:gap-6">
            <PlanSection trip={trip} busy={busy || planWriting} write={write} />
            <HotelSection trip={trip} busy={busy} write={write} onFail={onFail} />
          </div>
          {flags.recapLinks && <RecapCard on={!!trip.recap?.slug}>
            <TripRecap trip={trip} busy={busy} online={online} apply={apply} bare />
          </RecapCard>}
          {deleteTrip}
        </TabPanel>
      </>
    ) : (
    <>
    {up && <NextUpCard up={up} onJump={jumpTo} />}
    <div className="flex flex-col gap-6 md:grid md:grid-cols-2 md:items-start">
      <TripHeader trip={trip} busy={busy} write={write} />
      <TripPeople trip={trip} plan={slot} busy={busy} apply={apply} fold={up?.state === "during" || undefined} />
    </div>
    {mapLoading}
    {progress}
    <div className="flex flex-col gap-5 md:grid md:grid-cols-2 md:items-start md:gap-6">
      <div className="flex flex-col gap-5">
        <PlanSection trip={trip} busy={busy || planWriting} write={write} />
        <SharedTickets trip={trip} busy={busy} write={write} onFail={onFail} />
        <WalletSection trip={trip} busy={busy} write={write} setNotice={setNotice}
          spent={flags.budgetLines && spend !== "loading" && spend?.ok ? cardLine(spend.budget) : null} />
        <PayoutQrs trip={trip} busy={busy} write={write} onFail={onFail} />
      </div>
      <div className="flex flex-col gap-5">
        <HotelSection trip={trip} busy={busy} write={write} onFail={onFail} />
        {noticeBox}
        {/* TG-64: after Where we're staying on a phone (ux.md §2); in the right column on desktop, so it stays last before Delete */}
        {flags.recapLinks && <TripRecap trip={trip} busy={busy} online={online} apply={apply} />}
        {deleteTrip}
      </div>
    </div>
    </>
    )}
    {chatting && chatTools && (
      <PlanChat editor={{ can: editable, online, status: barStatus }} chat={chatTools} ask={chatting.ask} onClose={() => setChatting(null)}
        onNeedLink={(need) => {
          setChatting(null);
          if (tabs) showTab("map", "jump");
          setLinkAsk((a) => ({ need, n: (a?.n ?? 0) + 1 })); // the map opens the find step once it's drawn
        }} />
    )}
    {fab && !chatting && <KaloyFab onOpen={() => chatTools?.open(null)} />}
    {fab && <div aria-hidden="true" className="h-20" />}
    {flags.nextUp && <NextUpLog today={clock.today} line={nextUpLog(clock.today, trip, up)} ready={slot !== "frame"} />}
    </div>
  );
}

/** Trip tabs: the recap's choices are a form, so they open in a sheet; the card says whether the link is on */
function RecapCard({ on, children }: { on: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <PixelBox as="section" aria-labelledby="recap-card-title" className="flex min-w-0 flex-col gap-3 p-4">
      <SectionTitle id="recap-card-title">Trip recap</SectionTitle>
      <p className="text-sm">{on ? "The recap link is on. Anyone with it sees the map and what you picked." : "A read-only page of the trip to share with anyone, with only what you pick."}</p>
      <PixelButton variant="secondary" className="self-start px-4 text-sm" onClick={() => setOpen(true)}>
        {on ? "Share or change the recap" : "Set up the recap"}
      </PixelButton>
      {open && (
        <Sheet name="recap" label="Trip recap" onClose={() => setOpen(false)}>
          {children}
        </Sheet>
      )}
    </PixelBox>
  );
}

/** A form's problem, in the alert box the wallet uses */
function Problem({ text }: { text: string }) {
  return (
    <PixelBox as="p" tone="alertText" role="alert" className="p-3 text-sm">
      {text}
    </PixelBox>
  );
}

type Write = (action: string, op: () => Promise<TripResult>, done: string) => Promise<boolean>;

function TripHeader({ trip, busy, write }: { trip: Trip; busy: boolean; write: Write }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(trip.name);
  const [start, setStart] = useState(trip.start_date);
  const [back, setBack] = useState(trip.return_date);
  const [problem, setProblem] = useState("");
  const [shared, setShared] = useState("");

  // The trip may have moved on from the copy this first drew, by a saved copy (TG-57) or another phone
  function openEditor() {
    if (!editing) {
      setName(trip.name);
      setStart(trip.start_date);
      setBack(trip.return_date);
    }
    setEditing((v) => !v);
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    const p = tripProblem(name, start, back);
    if (p) return setProblem(p);
    setProblem("");
    if (await write("update", () => tripApi.update(trip.share_slug, { name: name.trim(), start_date: start, return_date: back }), "Trip details saved.")) setEditing(false);
  }

  async function onShare() {
    const url = `${window.location.origin}/t/${trip.share_slug}`;
    try {
      if (navigator.share) await navigator.share({ title: trip.name, url });
      else {
        await navigator.clipboard.writeText(url);
        setShared("Link copied. Send it to everyone on the trip.");
      }
    } catch {
      // cancelled: nothing to say
    }
  }

  return (
    <PixelBox className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold break-words">{trip.name}</h2>
        <p className="text-sm text-muted">{datesLine(trip.start_date, trip.return_date)}</p>
      </div>
      <p className="text-sm text-muted">Anyone with this trip&apos;s link can see and change it, so share it only with the people coming.</p>
      <div className="flex flex-wrap gap-2">
        <PixelButton variant="primary" className="px-4 text-sm" onClick={onShare}>
          Share the trip
        </PixelButton>
        <PixelButton variant="secondary" className="px-4 text-sm" onClick={openEditor} aria-expanded={editing}>
          {editing && !flags.tripTabs ? "Close" : "Edit name and dates"}
        </PixelButton>
      </div>
      {shared && <p role="status" className="text-sm">{shared}</p>}
      {editing && (
        <InSheet on={flags.tripTabs} name="trip-details" label="Edit name and dates" onClose={() => setEditing(false)}>
        <form onSubmit={onSave} noValidate className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">Trip name</span>
            <input className={PX.input} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-semibold">Leave</span>
              <input type="date" className={cx(PX.input, "w-full")} value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-semibold">Come home</span>
              <input type="date" className={cx(PX.input, "w-full")} value={back} onChange={(e) => setBack(e.target.value)} />
            </label>
          </div>
          {problem && <Problem text={problem} />}
          <PixelButton type="submit" variant="primary" className="self-start px-4 text-sm" disabled={busy}>
            Save
          </PixelButton>
        </form>
        </InSheet>
      )}
    </PixelBox>
  );
}

function PlanSection({ trip, busy, write }: { trip: Trip; busy: boolean; write: Write }) {
  const tabs = flags.tripTabs;
  const [sheet, setSheet] = useState<"add" | "change" | null>(null); // trip tabs: which of the plan's sheets is open
  const [premade, setPremade] = useState<PremadeSummary[]>([]);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (trip.itinerary_slug) return;
    let live = true;
    fetchPremade().then((r) => live && r.kind === "ok" && setPremade(r.list));
    return () => {
      live = false;
    };
  }, [trip.itinerary_slug]);

  async function attach(share: string) {
    setProblem("");
    if (await write("itinerary-attach", () => tripApi.attachItinerary(trip.share_slug, share), "Plan added to the trip.")) {
      setLink("");
      setSheet(null);
    }
  }

  const detach = () => write("itinerary-detach", () => tripApi.detachItinerary(trip.share_slug), "Plan taken off the trip. It still has its own link.");

  function onPaste(e: React.FormEvent) {
    e.preventDefault();
    const share = slugFromLink(link, "itinerary");
    if (!share) return setProblem("Paste the plan's link, like tara-gala-ph.vercel.app/i/…");
    void attach(share);
  }

  const addPlan = (
    <>
      {premade.length > 0 && (
        <ul className="flex flex-col gap-2">
          {premade.map((p) => (
            <li key={p.share_slug}>
              <PixelButton variant="secondary" className="w-full px-4 text-left text-sm" disabled={busy} onClick={() => attach(p.share_slug)}>
                {p.vibe ? `Use the ${p.vibe} trip` : `Use a ${p.day_count}-day trip`} ({p.stop_count} stops)
              </PixelButton>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={onPaste} noValidate className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="font-semibold">Plan link</span>
          <input className={cx(PX.input, "w-full")} value={link} inputMode="url" autoComplete="off" onChange={(e) => setLink(e.target.value)} />
        </label>
        <PixelButton type="submit" variant="primary" className="px-4 text-sm" disabled={busy}>
          Add
        </PixelButton>
      </form>
      {problem && <Problem text={problem} />}
      <PixelLink variant="secondary" href="/plan" className="inline-flex items-center self-start px-4 text-sm">
        Plan a trip
      </PixelLink>
    </>
  );

  return (
    <section aria-labelledby="plan-title" className="flex flex-col gap-3">
      <SectionTitle id="plan-title">The plan</SectionTitle>
      {trip.itinerary_slug ? (
        <>
          <PixelCardLink href={`/i/${trip.itinerary_slug}`} className="flex items-center justify-between gap-3 p-4">
            <span className="flex flex-col gap-1">
              <span className="font-bold">Open the plan</span>
              <span className={PX.meta}>Buses, stops and the map, day by day.</span>
            </span>
            <span aria-hidden="true">→</span>
          </PixelCardLink>
          <PixelButton variant="secondary" className="self-start px-4 text-sm" disabled={busy}
            onClick={tabs ? () => setSheet("change") : detach}>
            Use a different plan
          </PixelButton>
          {tabs && sheet === "change" && (
            <Sheet name="plan-change" label="Use a different plan" onClose={() => setSheet(null)}>
              <p className="text-sm">Take this plan off the trip? It keeps its own link, so you can add it back. Then pick or paste another plan.</p>
              <PixelButton variant="primary" className="self-start px-4 text-sm" disabled={busy} onClick={() => void detach().then((ok) => ok && setSheet("add"))}>
                Take it off
              </PixelButton>
            </Sheet>
          )}
        </>
      ) : (
        <PixelBox className="flex flex-col gap-3 p-4">
          <p className="text-sm text-muted">No plan yet. Pick a ready-made trip, paste a plan&apos;s link, or plan one.</p>
          {tabs ? (
            <PixelButton variant="primary" className="self-start px-4 text-sm" onClick={() => setSheet("add")}>
              Add a plan
            </PixelButton>
          ) : addPlan}
          {tabs && sheet === "add" && (
            <Sheet name="plan" label="Add a plan" onClose={() => setSheet(null)}>
              {addPlan}
            </Sheet>
          )}
        </PixelBox>
      )}
    </section>
  );
}

function WalletSection({ trip, busy, write, setNotice, spent }: {
  trip: Trip; busy: boolean; write: Write; setNotice: (n: Notice | null) => void;
  /** TG-62 GW2 (G30): `₱18,000 spent · about ₱4,500 each`, or null (flag off, nothing spent, not loaded) */
  spent: string | null;
}) {
  const raw = useSyncExternalStore(subscribeNothing, knownWalletsRaw, () => null);
  const mine = useMemo(() => parseKnownWallets(raw), [raw]);
  const [me, setMe] = useState("");
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState("");
  const [starting, setStarting] = useState(false);
  const tabs = flags.tripTabs;
  const [sheet, setSheet] = useState<"add" | "change" | null>(null); // trip tabs: which of the wallet's sheets is open
  const detach = () => write("wallet-detach", () => tripApi.detachWallet(trip.share_slug), "Wallet taken off the trip. It still has its own link.");

  async function onStart(e: React.FormEvent) {
    e.preventDefault();
    const name = me.trim();
    if (!name || name.length > 30) return setProblem("Add your name (up to 30 letters). Others add themselves in the wallet.");
    setProblem("");
    setStarting(true);
    const w = await walletApi.create(trip.name, [name]);
    console.info("[tg-trip] wallet-create ok=%s", w.ok ? "yes" : w.why);
    setStarting(false);
    if (!w.ok) return setNotice({ text: failureMessage(w), error: true });
    rememberWallet({ slug: w.wallet.share_slug, name: w.wallet.name, me: w.wallet.members[0].id });
    if (await write("wallet-attach", () => tripApi.attachWallet(trip.share_slug, w.wallet.share_slug), "Wallet started for this trip.")) setSheet(null);
  }

  function onPaste(e: React.FormEvent) {
    e.preventDefault();
    const share = slugFromLink(link, "wallet");
    if (!share) return setProblem("Paste the wallet's link, like tara-gala-ph.vercel.app/w/…");
    setProblem("");
    void write("wallet-attach", () => tripApi.attachWallet(trip.share_slug, share), "Wallet added to the trip.").then((ok) => ok && setSheet(null));
  }

  const addWallet = (
    <>
      <form onSubmit={onStart} noValidate className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="font-semibold">Your name</span>
          <input className={cx(PX.input, "w-full")} value={me} maxLength={30} autoComplete="given-name" onChange={(e) => setMe(e.target.value)} />
        </label>
        <PixelButton type="submit" variant="primary" className="px-4 text-sm" disabled={busy || starting}>
          {starting ? "Starting..." : "Start"}
        </PixelButton>
      </form>
      {mine.length > 0 && (
        <ul className="flex flex-col gap-2">
          {mine.map((w) => (
            <li key={w.slug}>
              <PixelButton variant="secondary" className="w-full px-4 text-left text-sm" disabled={busy}
                onClick={() => write("wallet-attach", () => tripApi.attachWallet(trip.share_slug, w.slug), "Wallet added to the trip.").then((ok) => ok && setSheet(null))}>
                Use “{w.name}”
              </PixelButton>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={onPaste} noValidate className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="font-semibold">Wallet link</span>
          <input className={cx(PX.input, "w-full")} value={link} inputMode="url" autoComplete="off" onChange={(e) => setLink(e.target.value)} />
        </label>
        <PixelButton type="submit" variant="secondary" className="px-4 text-sm" disabled={busy}>
          Add
        </PixelButton>
      </form>
      {problem && <Problem text={problem} />}
    </>
  );

  return (
    <section aria-labelledby="money-title" className="flex flex-col gap-3">
      <SectionTitle id="money-title">Shared expenses</SectionTitle>
      {trip.wallet ? (
        <>
          <PixelCardLink href={`/w/${trip.wallet.share_slug}`} className="flex items-center justify-between gap-3 p-4">
            <span className="flex min-w-0 flex-col gap-1">
              <span className="break-words font-bold">{trip.wallet.name}</span>
              {spent && <span className="text-sm tabular-nums">{spent}</span>}
              <span className={PX.meta}>Who paid what, and who pays whom at the end.</span>
            </span>
            <span aria-hidden="true">→</span>
          </PixelCardLink>
          <PixelButton variant="secondary" className="self-start px-4 text-sm" disabled={busy}
            onClick={tabs ? () => setSheet("change") : detach}>
            Use a different wallet
          </PixelButton>
          {tabs && sheet === "change" && (
            <Sheet name="wallet-change" label="Use a different wallet" onClose={() => setSheet(null)}>
              <p className="text-sm">Take this wallet off the trip? It keeps its own link and everything in it. Then start or add another one.</p>
              <PixelButton variant="primary" className="self-start px-4 text-sm" disabled={busy} onClick={() => void detach().then((ok) => ok && setSheet("add"))}>
                Take it off
              </PixelButton>
            </Sheet>
          )}
        </>
      ) : (
        <PixelBox className="flex flex-col gap-3 p-4">
          <p className="text-sm text-muted">No wallet yet. Start one for this trip, or add one you already use.</p>
          {tabs ? (
            <PixelButton variant="primary" className="self-start px-4 text-sm" onClick={() => setSheet("add")}>
              Add a wallet
            </PixelButton>
          ) : addWallet}
          {tabs && sheet === "add" && (
            <Sheet name="wallet" label="Add a wallet" onClose={() => setSheet(null)}>
              {addWallet}
            </Sheet>
          )}
        </PixelBox>
      )}
    </section>
  );
}

function HotelSection({ trip, busy, write, onFail }: { trip: Trip; busy: boolean; write: Write; onFail: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const hotel = trip.hotel;
  return (
    <section aria-labelledby="hotel-title" className="flex flex-col gap-3">
      <SectionTitle id="hotel-title" tabIndex={flags.nextUp ? -1 : undefined}>Where we&apos;re staying</SectionTitle>
      {hotel && (!editing || flags.tripTabs) ? (
        <PixelBox className="flex flex-col gap-2 p-4">
          <p className="break-words font-bold">{hotel.name}</p>
          {hotel.address && <p className="break-words text-sm">{hotel.address}</p>}
          {(hotel.check_in || hotel.check_out) && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {hotel.check_in && (<><dt className="text-muted">Check in</dt><dd>{hotelTime(hotel.check_in)}</dd></>)}
              {hotel.check_out && (<><dt className="text-muted">Check out</dt><dd>{hotelTime(hotel.check_out)}</dd></>)}
            </dl>
          )}
          {hotel.booking_ref && <p className="text-sm"><span className="text-muted">Booking </span><span className="font-semibold">{hotel.booking_ref}</span></p>}
          {hotel.notes && <p className="whitespace-pre-line break-words text-sm">{hotel.notes}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            <PixelLink variant="secondary" href={hotelMapsUrl(hotel)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center px-4 text-sm">
              Google Maps<span aria-hidden="true">&nbsp;↗</span>
            </PixelLink>
            <PixelButton variant="secondary" className="px-4 text-sm" onClick={() => setEditing(true)}>
              Edit
            </PixelButton>
          </div>
          <HotelProof trip={trip} busy={busy} write={write} onFail={onFail} />
        </PixelBox>
      ) : flags.tripTabs ? (
        <PixelBox className="flex flex-col gap-3 p-4">
          <p className="text-sm text-muted">No hotel yet. Add it so everyone has the address and times.</p>
          <PixelButton variant="primary" className="self-start px-4 text-sm" onClick={() => setEditing(true)}>
            Add the hotel
          </PixelButton>
        </PixelBox>
      ) : (
        <HotelForm
          key={hotel ? "edit" : "new"}
          hotel={hotel ?? NO_HOTEL}
          busy={busy}
          onCancel={hotel ? () => setEditing(false) : undefined}
          onRemove={hotel ? () => write("hotel-remove", () => tripApi.removeHotel(trip.share_slug), "Hotel removed.").then((ok) => ok && setEditing(false)) : undefined}
          onSave={(h) => write("hotel-set", () => tripApi.setHotel(trip.share_slug, h), "Hotel saved.").then((ok) => ok && setEditing(false))}
        />
      )}
      {flags.tripTabs && editing && (
        <Sheet name="hotel" label="Where we're staying" onClose={() => setEditing(false)}>
          <HotelForm
            key={hotel ? "edit" : "new"}
            hotel={hotel ?? NO_HOTEL}
            busy={busy}
            onCancel={() => setEditing(false)}
            onRemove={hotel ? () => write("hotel-remove", () => tripApi.removeHotel(trip.share_slug), "Hotel removed.").then((ok) => ok && setEditing(false)) : undefined}
            onSave={(h) => write("hotel-set", () => tripApi.setHotel(trip.share_slug, h), "Hotel saved.").then((ok) => ok && setEditing(false))}
          />
        </Sheet>
      )}
    </section>
  );
}

function HotelForm({ hotel, busy, onSave, onCancel, onRemove }: {
  hotel: Hotel; busy: boolean; onSave: (h: Hotel) => void; onCancel?: () => void; onRemove?: () => void;
}) {
  const [h, setH] = useState({ ...hotel, check_in: toInput(hotel.check_in), check_out: toInput(hotel.check_out) });
  const [problem, setProblem] = useState("");
  const field = (key: keyof Hotel) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setH((prev) => ({ ...prev, [key]: e.target.value }));

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!h.name.trim()) return setProblem("Add the hotel's name.");
    const check_in = toWallTime(h.check_in ?? "");
    const check_out = toWallTime(h.check_out ?? "");
    if (check_in && check_out && check_out <= check_in) return setProblem("Check out has to be after check in.");
    setProblem("");
    onSave({ name: h.name.trim(), address: h.address.trim(), check_in, check_out, booking_ref: h.booking_ref.trim(), notes: h.notes.trim() });
  }

  return (
    <PixelBox as="form" onSubmit={onSubmit} noValidate className="flex flex-col gap-3 p-4">
      {!onCancel && <p className="text-sm text-muted">Add the hotel so everyone has the address and times.</p>}
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Hotel name</span>
        <input className={PX.input} value={h.name} maxLength={80} onChange={field("name")} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Address</span>
        <input className={PX.input} value={h.address} maxLength={200} autoComplete="off" onChange={field("address")} />
      </label>
      <div className="grid grid-cols-1 gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="font-semibold">Check in</span>
          <input type="datetime-local" className={cx(PX.input, "w-full")} value={h.check_in ?? ""} onChange={field("check_in")} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="font-semibold">Check out</span>
          <input type="datetime-local" className={cx(PX.input, "w-full")} value={h.check_out ?? ""} onChange={field("check_out")} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Booking reference</span>
        <input className={PX.input} value={h.booking_ref} maxLength={40} autoComplete="off" onChange={field("booking_ref")} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Notes</span>
        <textarea className={PX.input} rows={2} value={h.notes} maxLength={300} onChange={field("notes")} />
      </label>
      {problem && <Problem text={problem} />}
      <div className="flex flex-wrap gap-2">
        <PixelButton type="submit" variant="primary" className="px-4 text-sm" disabled={busy}>
          Save hotel
        </PixelButton>
        {onCancel && (
          <PixelButton variant="secondary" className="px-4 text-sm" onClick={onCancel}>
            Cancel
          </PixelButton>
        )}
        {onRemove && (
          <PixelButton variant="secondary" className="px-4 text-sm" disabled={busy} onClick={onRemove}>
            Remove hotel
          </PixelButton>
        )}
      </div>
    </PixelBox>
  );
}

function DeleteTrip({ trip, onDeleted }: { trip: Trip; onDeleted: () => void }) {
  const [open, setOpen] = useState(false); // trip tabs: the sheet
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function onDelete(e: React.FormEvent) {
    e.preventDefault();
    if (typed.trim().toLowerCase() !== trip.name.toLowerCase()) return setProblem("Type the trip's name exactly to delete it.");
    setBusy(true);
    const r = await tripApi.remove(trip.share_slug, typed);
    setBusy(false);
    console.info("[tg-trip] delete ok=%s", r.ok ? "yes" : r.why);
    if (!r.ok) return setProblem(tripFailureMessage(r));
    onDeleted();
  }

  const form = (
    <form onSubmit={onDelete} noValidate className={cx("flex flex-col gap-3 text-sm", !flags.tripTabs && "mt-3")}>
      <p className="text-muted">
        This deletes the trip, its hotel, its list of people and their photos, its own copy of the plan and the places your group added, and its shared tickets and QRs from the server, not from phones that already saved the trip. The shared plan and the wallet keep their own links. Type <span className="font-semibold text-foreground">{trip.name}</span> to confirm.
      </p>
      <input className={PX.input} value={typed} autoComplete="off" aria-label="Trip name, to confirm" onChange={(e) => setTyped(e.target.value)} />
      {problem && <Problem text={problem} />}
      <PixelButton type="submit" variant="secondary" className="self-start px-4" disabled={busy}>
        {busy ? "Deleting..." : "Delete the trip"}
      </PixelButton>
    </form>
  );
  if (flags.tripTabs) {
    return (
      <>
        <PixelButton variant="secondary" className="self-start px-4 text-sm" onClick={() => setOpen(true)}>
          Delete this trip
        </PixelButton>
        {open && (
          <Sheet name="delete" label="Delete this trip" onClose={() => setOpen(false)}>
            {form}
          </Sheet>
        )}
      </>
    );
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Delete this trip</summary>
      {form}
    </details>
  );
}
