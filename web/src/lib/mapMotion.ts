// The moving map (owner, 2026-12-17; spec tara-gala-wt/_team/tickets/UX-tabs-motion/spec.md part B). Behind
// NEXT_PUBLIC_MAP_MOTION. Pure helpers, so they're tested without a browser: who stands on the map (Q8), the road the
// party walks when someone ticks a level (Q7b) and its hop (Q9), the scenery that moves (Q7d) and the Day slide (Q10).
// The CSS loops live in globals.css ("Map motion"); reduce motion stops all of it (Q11).

import { TILE_PX } from "./levelMap.ts";
import { lookFor, partyLooks } from "./party.ts";
import type { ChibiLook, SpriteName } from "./sprites.ts";

type Pt = { x: number; y: number };

/** Q8: one chibi per person, up to this many in a line; past it, a "+N" tag. */
export const MAX_SHOWN = 4;
export type Cast = { looks: ChibiLook[]; more: number; count: number };

/** The party on the map, in party order, each with its own look (partyLooks). No party: today's one adult. */
export function partyCast(party?: readonly { type: string }[] | null): Cast {
  if (!party?.length) return { looks: [lookFor("adult", 0)!], more: 0, count: 1 };
  const looks = partyLooks(party).map((look, i) => look ?? lookFor("adult", i)!); // a type with no chibi walks as an adult
  return { looks: looks.slice(0, MAX_SHOWN), more: Math.max(0, party.length - MAX_SHOWN), count: party.length };
}

function nearest(route: readonly Pt[], p: Pt): number {
  let best = 0;
  let bestD = Infinity;
  route.forEach((q, i) => {
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** The stretch of a road's centre line between the points nearest `from` and `to`, either way, as n + 1 points. */
export function routeBetween(route: readonly Pt[], from: Pt, to: Pt, n: number): Pt[] {
  const i = nearest(route, from);
  const j = nearest(route, to);
  if (i === j) return [{ ...route[i] }, { ...route[i] }];
  return Array.from({ length: n + 1 }, (_, k) => {
    const q = route[i + Math.round((k * (j - i)) / n)];
    return { x: q.x, y: q.y };
  });
}

export const pathLength = (path: readonly Pt[]) => path.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) : 0), 0);

const STEP_PX = 14; // a hop every two steps: one up, one down, about every 28px of road
/** Q7b: the walk's points along the road, about one every STEP_PX, an even count so it ends on the ground. */
export function walkPath(route: readonly Pt[], from: Pt, to: Pt): Pt[] {
  const len = pathLength(routeBetween(route, from, to, 400));
  const n = Math.min(60, Math.max(4, 2 * Math.round(len / (2 * STEP_PX))));
  return routeBetween(route, from, to, n);
}

/**
 * Where the party stands from its road point, by its top centre, as LevelMap draws it: beside START (left: START +
 * 40px, or 48 on the snake; top: START - 16), above a level (centred; 48px over its 64px tile), or walking (its 64px
 * chibis' feet on the road, a little under its centre line). `w`: the party's width.
 */
export function partyShift(at: "start" | "level" | "road", w: number, snake: boolean): Pt {
  if (at === "start") return { x: (snake ? 48 : 40) + w / 2, y: -16 };
  return at === "level" ? { x: 0, y: -(TILE_PX / 2 + 48) } : { x: 0, y: -56 };
}
export type WalkShift = { from: Pt; road: Pt; to: Pt };
const NO_SHIFT: WalkShift = { from: { x: 0, y: 0 }, road: { x: 0, y: 0 }, to: { x: 0, y: 0 } };

export const HOP_PX = 9;
/**
 * Q9: the walk as Web Animations frames on the party, which already stands at `to` (shifted by shift.to): each point
 * as an offset from there, every other one a hop up. It leaves from where it stood (shift.from), walks the road at its
 * standing height (shift.road) and ends where it stands now.
 */
export function walkFrames(path: readonly Pt[], to: Pt, shift: WalkShift = NO_SHIFT): { transform: string; offset: number }[] {
  const last = path.length - 1;
  const end = { x: to.x + shift.to.x, y: to.y + shift.to.y };
  return path.map((p, k) => {
    const s = k === 0 ? shift.from : k === last ? shift.to : shift.road;
    const hop = k > 0 && k < last && k % 2 === 1 ? -HOP_PX : 0;
    const dx = Math.round(p.x + s.x - end.x) + 0; // + 0 turns -0 into 0
    const dy = Math.round(p.y + s.y - end.y) + hop + 0;
    return { transform: `translate(${dx}px, ${dy}px)`, offset: last ? k / last : 1 };
  });
}

export const WALK_MIN_MS = 700;
export const WALK_MAX_MS = 2000;
/** About 220px a second: a level or two takes a second or so, and a long walk never drags. */
export function walkMs(path: readonly Pt[]): number {
  return Math.min(WALK_MAX_MS, Math.max(WALK_MIN_MS, Math.round((pathLength(path) / 220) * 1000)));
}

/** Q7c: the bus drives up to START from off the map's left edge. It runs when START comes into view, not when the page
 * opens: the map is far down the tab, so it had always parked before anyone saw it (owner's test, 2026-12-18). */
export const BUS_MS = 2400;
export const busFrames = () => [
  { transform: "translateX(-200px)", opacity: 0 },
  { opacity: 1, offset: 0.15 },
  { transform: "translateX(0)", opacity: 1 },
];

/** Q7d: how a piece of scenery moves, as a globals.css class; null stays put. */
export function sceneryMotion(name: SpriteName | string): "tg-sway" | "tg-wind" | "tg-shimmer" | null {
  if (name === "deco-carabao" || name === "deco-sampaguita") return "tg-sway";
  if (name === "tile-pine") return "tg-wind";
  if (name === "deco-rice-terraces") return "tg-shimmer";
  return null;
}

/** A negative delay from where it stands, so neighbours aren't in step and a redraw doesn't restart them. */
export function sceneryDelay(x: number, y: number): string {
  const n = ((Math.imul(Math.round(x), 73856093) ^ Math.imul(Math.round(y), 19349663)) >>> 0) % 3000;
  return `-${(n / 1000).toFixed(2)}s`;
}

/** Q10: which side the next Day comes in from: 1 from the right (a later Day), -1 from the left, 0 no slide. */
export function slideFrom(prev: number | null, next: number): 1 | -1 | 0 {
  if (prev === null || prev === next) return 0;
  return next > prev ? 1 : -1;
}
export const SLIDE_MS = 260;
export const slideFrames = (dir: 1 | -1) => [{ transform: `translateX(${dir * 100}%)` }, { transform: "translateX(0)" }];

/** Q11: the phone asks for less motion. The CSS loops stop on their own (globals.css); the JS walk and slide check this. */
export function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
