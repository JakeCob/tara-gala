"use client";

// TG-58: the trip's list of people, directly under its header. One box with faces, chosen by the date and the buttons:
// Who's coming, Who's here (the arrival check at the first meet-up) and the edit list. Every result stays next to its
// control, never in the trip's notice area: on a long list that's off-screen (TG-53). Anyone with the trip's link can
// change all of it, and nothing here writes to the wallet: the two lists only meet in one copy of the wallet's names.
// PR 2 adds the invite: a second, limited link (JoinView) the group answers through, turned on by Invite the group.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { PX, PixelBox, PixelButton, SectionTitle, cx } from "@/components/pixel";
import { BlobImage } from "@/components/PhotoViewer";
import { ACCEPT, picked, useFile } from "@/components/TripFiles";
import { manilaToday } from "@/lib/api";
import { runShare, shareDeps } from "@/lib/itinerary";
import type { Guide } from "@/lib/guide";
import {
  type Attendee, type Rsvp, arrivalInput, arrivalTime, comingLines, comingSummary, correctedAt, expected, meetLine, openFace, peopleOf, waitingLine,
} from "@/lib/people";
import { fitAvatar } from "@/lib/shrink";
import { type Trip, type TripFile, type TripResult, tripApi, tripFailureMessage } from "@/lib/trip";
import { walletApi } from "@/lib/wallet";
import { flags } from "@/lib/flags";
import { Sheet } from "./Sheet";

type Open = "here" | "edit" | null;
type Failed = { row: string; text: string }; // row: a person's id, or the form or button it belongs to
const ANSWERS: { value: Rsvp; label: string }[] = [{ value: "yes", label: "Coming" }, { value: "no", label: "Can't make it" }, { value: "pending", label: "No answer yet" }];
const AVATAR_BOX = "h-10 w-10 shrink-0 border-2 border-frame bg-screen-paper object-cover text-screen-ink";
const ROW = "border-b-2 border-border last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0";
const ROWS = "flex flex-col md:grid md:grid-cols-2 md:gap-x-6";
const ADD = "people-add";
const answerId = (id: string) => `people-answer-${id}`;

/** The alert under a row or form. It brings itself into view: on the last of 20 rows, below it may be under the tab bar. */
function Alert({ text }: { text: string }) {
  const here = useRef<HTMLDivElement>(null);
  useEffect(() => {
    here.current?.scrollIntoView({ block: "nearest" }); // a block: Chrome 158 returns a Promise here (effects.test.ts)
  }, [text]);
  return (
    <div ref={here} className="scroll-mt-16 scroll-mb-24 pb-1">
      <PixelBox as="p" tone="alertText" role="alert" className="p-3 text-sm">
        {text}
      </PixelBox>
    </div>
  );
}

function Avatar({ slug, file, name }: { slug: string; file: TripFile | undefined; name: string }) {
  const blob = useFile(slug, file);
  if (blob) return <BlobImage blob={blob} alt="" width={40} height={40} className={AVATAR_BOX} />;
  return (
    <span aria-hidden="true" className={cx(AVATAR_BOX, "inline-flex items-center justify-center text-sm font-bold")}>
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

export default function TripPeople({ trip, plan, busy, apply, fold }: {
  trip: Trip;
  busy: boolean;
  plan: Guide | "frame" | null;
  apply: (action: string, op: () => Promise<TripResult>) => Promise<TripResult>;
  /** TG-69: the Next up card shows during the trip, so the coming face keeps its summary and folds the names away (ux §3) */
  fold?: boolean;
}) {
  const slug = trip.share_slug;
  const list = peopleOf(trip);
  const walletSlug = list.length === 0 ? trip.wallet?.share_slug : undefined;
  const holding = useRef(false); // a write is out: set in the handlers, so a second tap in the same tick sees it
  const forWho = useRef<Attendee | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<Open | undefined>(undefined); // undefined: nobody has tapped, so the date decides
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [said, setSaid] = useState("");
  const [name, setName] = useState("");
  const [fixing, setFixing] = useState<{ id: string; time: string } | null>(null);
  const [walletNames, setWalletNames] = useState<{ wallet: string; count: number } | null>(null);
  const [invited, setInvited] = useState<{ text: string; url?: string } | null>(null);

  useEffect(() => {
    if (!walletSlug) return;
    let live = true;
    walletApi.get(walletSlug).then((r) => live && r.ok && setWalletNames({ wallet: walletSlug, count: r.wallet.members.length }));
    return () => {
      live = false;
    };
  }, [walletSlug]);

  const open = chosen === undefined ? (openFace(manilaToday(), trip) === "here" ? "here" : null) : chosen;
  // Trip tabs (owner 2026-12-17): Edit the list opens in a sheet, over the list as it stands, even with no names yet
  const tabs = flags.tripTabs;
  const face = list.length === 0 && !(tabs && chosen === "edit") ? "empty" : (open ?? "coming");
  const sheet = tabs && face === "edit";
  const shown = sheet ? (list.length === 0 ? "empty" : "coming") : face;
  const wide = shown === "here" || shown === "edit";
  const copyCount = walletNames?.wallet === walletSlug ? (walletNames?.count ?? 0) : 0;
  const off = saving || busy || undefined;
  const fileOf = (id: string) => trip.files.find((f) => f.kind === "avatar" && f.attendee_id === id);
  const problem = (row: string) => (failed?.row === row ? <Alert text={failed.text} /> : null);

  /** One write at a time on the page (busy is a write from elsewhere): each answer is the whole trip, so two could land out of order and hide a tap. */
  async function save(row: string, action: string, op: () => Promise<TripResult>): Promise<TripResult | null> {
    if (holding.current) return null;
    if (busy) {
      console.info("[tg-trip] %s refused, another write is out", action); // a tap that did nothing, for whoever asks why
      return null;
    }
    holding.current = true;
    setSaving(true);
    setFailed(null);
    const r = await apply(action, op);
    holding.current = false;
    setSaving(false);
    if (!r.ok) setFailed({ row, text: tripFailureMessage(r) });
    return r;
  }

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    const typed = name.trim();
    if (!typed) return setFailed({ row: "add", text: "Type a name first." });
    const r = await save("add", "attendee-add", () => tripApi.addAttendee(slug, typed));
    if (!r?.ok) return;
    setName("");
    setChosen("edit"); // the form stays, for the next name
    requestAnimationFrame(() => document.getElementById(ADD)?.focus());
  }

  async function onRemove(p: Attendee) {
    if (holding.current || !window.confirm(`Remove ${p.name} from this list? Their answer, arrival time and photo are deleted from the server, not from phones that already saved the trip. The wallet doesn't change.`)) return;
    const next = list[list.findIndex((x) => x.id === p.id) + 1];
    const r = await save(p.id, "attendee-remove", () => tripApi.removeAttendee(slug, p.id));
    if (r?.ok) requestAnimationFrame(() => document.getElementById(next ? answerId(next.id) : ADD)?.focus());
  }

  async function onHere(p: Attendee) {
    const r = await save(p.id, "arrival-set", () => tripApi.arrive(slug, p.id));
    const at = r?.ok && peopleOf(r.trip).find((x) => x.id === p.id)?.arrived_at;
    if (at) setSaid(`${p.name} is here, ${arrivalTime(at)}.`);
  }

  async function onUndo(p: Attendee) {
    const r = await save(p.id, "arrival-clear", () => tripApi.clearArrival(slug, p.id));
    if (r?.ok) setSaid(`${p.name} is no longer marked here.`);
  }

  async function onFix(e: FormEvent, p: Attendee) {
    e.preventDefault();
    const at = fixing && p.arrived_at && correctedAt(p.arrived_at, fixing.time);
    if (!at) return setFailed({ row: p.id, text: "Pick a time first." });
    const r = await save(p.id, "arrival-fix", () => tripApi.arrive(slug, p.id, at));
    if (r?.ok) setFixing(null);
  }

  /** Turns the invite on if it's off, then shares its link. The trip's own link is never in it */
  async function onInvite() {
    if (holding.current) return;
    setInvited(null);
    let invite = trip.invite_slug;
    if (!invite) {
      const r = await save("invite", "invite-on", () => tripApi.startInvite(slug));
      invite = r?.ok ? r.trip.invite_slug : null;
      if (!invite) return;
    }
    const url = `${window.location.origin}/join/${invite}`;
    const outcome = await runShare(shareDeps(navigator), { title: "Tara Gala invite", text: `Are you coming to "${trip.name}"? Tap to answer.`, url });
    console.info("[tg-trip] invite-share outcome=%s", outcome);
    if (outcome === "copied") setInvited({ text: "Link copied. Send it to the group." });
    if (outcome === "manual") setInvited({ text: "Copy this link and send it to the group.", url });
  }

  async function onStopInvite() {
    if (holding.current || !window.confirm("Turn off this invite? The link stops working. Invite the group makes a new one.")) return;
    const r = await save("invite-off", "invite-off", () => tripApi.stopInvite(slug));
    if (r?.ok) {
      setInvited(null);
      setSaid("The invite is off.");
    }
  }

  function pickFor(p: Attendee) {
    if (holding.current) return;
    forWho.current = p;
    picker.current?.click();
  }

  async function onPick() {
    const who = forWho.current;
    const p = picker.current && (await picked(picker.current, fitAvatar));
    if (!p || !who) return;
    if ("problem" in p) return setFailed({ row: who.id, text: p.problem });
    await save(who.id, "avatar-add", () => tripApi.addFile(slug, "avatar", p.picture, { attendee_id: who.id }));
  }

  const inviteButton = (
    <PixelButton variant="secondary" aria-disabled={off} onClick={onInvite}>
      Invite the group
    </PixelButton>
  );

  /** The section's body for one face; inSheet: the Edit the list sheet's copy, with no title of its own */
  const body = (face: "empty" | "coming" | "here" | "edit", inSheet: boolean) => (
    <>
      {!inSheet && <SectionTitle id="people-title">{face === "here" ? "Who's here" : "Who's coming"}</SectionTitle>}
      {!inSheet && <p role="status" className="sr-only">{said}</p>}
      {face === "empty" && <p className="text-sm text-muted">No names yet. Add the people you&apos;re asking, or send the invite and they can add themselves.</p>}

      {face === "coming" && (
        <>
          <p className="text-sm font-semibold">{comingSummary(list)}</p>
          {!fold && comingLines(list).map((line) => (
            <p key={line} className="min-w-0 text-sm break-words">{line}</p>
          ))}
        </>
      )}

      {face === "here" && (
        <>
          {/* Holds its height until the plan has loaded or failed, so First meet-up never flashes on a trip with a plan */}
          <p className="min-h-6 text-base font-bold break-words">{plan === "frame" ? "" : meetLine(plan, trip.marks)}</p>
          <p className="text-sm break-words">{waitingLine(list)}</p>
          <ul className={ROWS}>
            {expected(list).map((p) => (
              <li key={p.id} className={ROW}>
                <div className="flex items-center gap-3 py-2">
                  <Avatar slug={slug} file={fileOf(p.id)} name={p.name} />
                  <span className="min-w-0 flex-1 break-words">{p.name}</span>
                  {p.arrived_at && (
                    <button type="button" className="focus-pixel min-h-11 text-sm whitespace-nowrap tabular-nums underline underline-offset-2" aria-label={`Change ${p.name}'s time`}
                      aria-expanded={fixing?.id === p.id} onClick={() => setFixing(fixing?.id === p.id ? null : { id: p.id, time: arrivalInput(p.arrived_at ?? "") })}>
                      {arrivalTime(p.arrived_at)}
                    </button>
                  )}
                  {/* One button, so focus stays in the row when it changes */}
                  <PixelButton variant="secondary" aria-label={p.arrived_at ? `Undo ${p.name}'s arrival` : `Mark ${p.name} here`} aria-disabled={off}
                    onClick={() => (p.arrived_at ? onUndo(p) : onHere(p))}>
                    {p.arrived_at ? "Undo" : "Here"}
                  </PixelButton>
                </div>
                {fixing?.id === p.id && p.arrived_at && (
                  <form onSubmit={(e) => onFix(e, p)} noValidate className="flex flex-wrap items-end gap-2 pb-3">
                    <label className="flex flex-col gap-1 text-sm">
                      <span className="font-semibold">{`${p.name}'s time`}</span>
                      <input type="time" className={PX.input} value={fixing.time} onChange={(e) => setFixing({ id: p.id, time: e.target.value })} />
                    </label>
                    <PixelButton type="submit" variant="secondary" aria-disabled={off}>Save</PixelButton>
                    <PixelButton variant="secondary" onClick={() => setFixing(null)}>Cancel</PixelButton>
                  </form>
                )}
                {problem(p.id)}
              </li>
            ))}
          </ul>
          <p className={PX.meta}>Tap your name when you get there, or tap for a friend.</p>
        </>
      )}

      {face === "edit" && (
        <>
          <p className={PX.meta}>Tap the square beside a name to add a photo.</p>
          <p className={PX.meta}>Everyone with the trip&apos;s link sees these photos. They stay until you remove them or delete the trip. That deletes them from the server, not from phones that already saved the trip.</p>
          <ul className={ROWS}>
            {list.map((p) => {
              const photo = fileOf(p.id);
              return (
                <li key={p.id} className={ROW}>
                  <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-center gap-x-2 gap-y-1 py-2">
                    <PixelButton variant="icon" className="row-span-2 inline-flex items-center justify-center self-start" aria-label={`${photo ? "Change" : "Add"} ${p.name}'s photo`}
                      aria-disabled={off} onClick={() => pickFor(p)}>
                      <Avatar slug={slug} file={photo} name={p.name} />
                    </PixelButton>
                    <span className="min-w-0 font-semibold break-words">{p.name}</span>
                    <PixelButton variant="icon" className="row-span-2 inline-flex items-center justify-center self-start max-[359px]:row-span-1" aria-label={`Remove ${p.name}`} aria-disabled={off} onClick={() => onRemove(p)}>
                      <span aria-hidden="true">✕</span>
                    </PixelButton>
                    <select id={answerId(p.id)} aria-label={`${p.name}'s answer`} className={cx(PX.input, "w-full min-w-0 max-[359px]:col-span-2")} value={p.rsvp}
                      onChange={(e) => save(p.id, "attendee-answer", () => tripApi.setAnswer(slug, p.id, e.target.value as Rsvp))}>
                      {ANSWERS.map((a) => (
                        <option key={a.value} value={a.value}>{a.label}</option>
                      ))}
                    </select>
                  </div>
                  {photo && (
                    <div className="pb-2 pl-[3.25rem]">
                      <PixelButton variant="secondary" aria-label={`Remove ${p.name}'s photo`} aria-disabled={off}
                        onClick={() => !holding.current && window.confirm(`Remove ${p.name}'s photo? It's deleted from the server, not from phones that already saved the trip.`) && save(p.id, "avatar-remove", () => tripApi.deleteFile(slug, photo.id))}>
                        Remove photo
                      </PixelButton>
                    </div>
                  )}
                  {problem(p.id)}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {(face === "edit" || (face === "empty" && !tabs)) && (
        <>
          <input ref={picker} type="file" accept={ACCEPT} hidden onChange={onPick} />
          <form onSubmit={onAdd} noValidate className="flex flex-col gap-3">
            <div className="flex items-end gap-2">
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                <span className="font-semibold">Add a name</span>
                <input id={ADD} className={cx(PX.input, "w-full")} value={name} maxLength={30} autoComplete="off" onChange={(e) => setName(e.target.value)} />
              </label>
              <PixelButton type="submit" variant="secondary" aria-disabled={off}>Add</PixelButton>
            </div>
            {problem("add")}
          </form>
        </>
      )}

      {face === "empty" && copyCount > 0 && (
        <>
          <PixelButton variant="secondary" className="self-start px-4 text-sm" aria-disabled={off} onClick={() => save("wallet", "attendee-copy", () => tripApi.copyWalletNames(slug))}>
            {`Use the wallet's ${copyCount} name${copyCount === 1 ? "" : "s"}`}
          </PixelButton>
          {problem("wallet")}
        </>
      )}

      {face !== "empty" && !inSheet && (
        <div className="flex flex-wrap gap-2">
          {face === "coming" && inviteButton}
          {face !== "edit" && (
            <PixelButton variant="secondary" onClick={() => setChosen(face === "here" ? null : "here")}>
              {face === "here" ? "Who's coming" : "Who's here"}
            </PixelButton>
          )}
          <PixelButton variant="secondary" aria-expanded={face === "edit" || sheet} onClick={() => setChosen(face === "edit" ? undefined : "edit")}>
            {face === "edit" ? "Close" : "Edit the list"}
          </PixelButton>
        </div>
      )}

      {face === "empty" && (
        <div className="flex flex-wrap gap-2">
          {tabs && <PixelButton variant="secondary" onClick={() => setChosen("edit")}>Add names</PixelButton>}
          {inviteButton}
        </div>
      )}
      {(face === "empty" || face === "coming") && (
        <>
          {problem("invite")}
          {invited && (
            <div role="status" className="flex flex-col gap-2">
              <p className="text-sm">{invited.text}</p>
              {invited.url && (
                <input readOnly className={cx(PX.input, "w-full text-sm")} aria-label="The invite's link" value={invited.url} onFocus={(e) => e.currentTarget.select()} />
              )}
            </div>
          )}
          <p className={PX.meta}>The invite only lets people say if they&apos;re coming. It doesn&apos;t open the trip.</p>
        </>
      )}

      {face === "edit" && trip.invite_slug && (
        <>
          <PixelButton variant="secondary" className="self-start px-4 text-sm" aria-disabled={off} onClick={onStopInvite}>
            Turn off the invite
          </PixelButton>
          {problem("invite-off")}
        </>
      )}

      {face === "edit" && <p className={PX.meta}>Anyone with the trip&apos;s link can change this list.</p>}
    </>
  );

  return (
    <>
      <PixelBox as="section" aria-labelledby="people-title" className={cx("flex min-w-0 flex-col gap-3 p-4", wide && "md:col-span-2")}>
        {body(shown, false)}
      </PixelBox>
      {sheet && (
        <Sheet name="people" label="Edit the list" onClose={() => setChosen(undefined)}>
          {body("edit", true)}
        </Sheet>
      )}
    </>
  );
}
