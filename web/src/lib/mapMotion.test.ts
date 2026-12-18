// The moving map (owner, 2026-12-17: "I want the worlds and characters to be moving in the itinerary too"; spec
// tara-gala-wt/_team/tickets/UX-tabs-motion/spec.md part B, Q7 to Q12). Behind NEXT_PUBLIC_MAP_MOTION. The pure helpers
// are tested here directly; the wiring is read from the source, in the style of kaloyFab.test.ts. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { FLAG_DEFAULTS, readFlags } from "./flags.ts";
import { lookFor } from "./party.ts";
import { curvePath, roadStops, levelPoints, START_POINT, goalPoint } from "./levelMap.ts";
import * as M from "./mapMotion.ts";

const WEB = new URL("../../", import.meta.url);
const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => {
  assert.ok(existsSync(new URL(path, WEB)), `${path} exists`);
  return readFileSync(new URL(path, WEB), "utf8");
};

test("MM1 NEXT_PUBLIC_MAP_MOTION: default off, a literal read, documented in README section 7 and web/.env.example", () => {
  assert.equal(FLAG_DEFAULTS.mapMotion, false);
  const before = process.env.NEXT_PUBLIC_MAP_MOTION;
  try {
    delete process.env.NEXT_PUBLIC_MAP_MOTION;
    assert.equal(readFlags().mapMotion, false);
    process.env.NEXT_PUBLIC_MAP_MOTION = "true";
    assert.equal(readFlags().mapMotion, true);
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_MAP_MOTION;
    else process.env.NEXT_PUBLIC_MAP_MOTION = before;
  }
  assert.match(read("src/lib/flags.ts"), /mapMotion: parseFlag\(process\.env\.NEXT_PUBLIC_MAP_MOTION, FLAG_DEFAULTS\.mapMotion\)/);
  const readme = readFileSync(new URL("README.md", ROOT), "utf8");
  const row = readme.slice(readme.indexOf("## 7.")).split("\n").find((line) => line.includes("`NEXT_PUBLIC_MAP_MOTION`"));
  assert.ok(row, "README section 7 has a row for NEXT_PUBLIC_MAP_MOTION");
  assert.ok(row.includes("`false`"), "default false");
  assert.ok(/reduce motion/i.test(row), "says a phone with reduce motion stays still");
  assert.match(read(".env.example"), /^NEXT_PUBLIC_MAP_MOTION=false$/m);
});

test("MM2 Q8 the party: one chibi per person in party order, up to 4, then +N; none or unknown types still walk", () => {
  const adult0 = lookFor("adult", 0)!;
  assert.deepEqual(M.partyCast(undefined), { looks: [adult0], more: 0, count: 1 }, "no party: today's one chibi");
  assert.deepEqual(M.partyCast([]), { looks: [adult0], more: 0, count: 1 });
  const two = M.partyCast([{ type: "adult" }, { type: "adult" }]);
  assert.deepEqual(two, { looks: [lookFor("adult", 0), lookFor("adult", 1)], more: 0, count: 2 }, "the Sagada plan: 2 adults, 2 looks");
  assert.notEqual(two.looks[0], two.looks[1]);
  const mixed = M.partyCast([{ type: "senior" }, { type: "student" }, { type: "pwd" }, { type: "adult" }]);
  assert.deepEqual(mixed.looks, [lookFor("senior", 0), lookFor("student", 0), lookFor("pwd", 0), lookFor("adult", 0)]);
  const six = M.partyCast(Array.from({ length: 6 }, () => ({ type: "adult" })));
  assert.equal(six.looks.length, 4);
  assert.equal(six.more, 2);
  assert.equal(six.count, 6);
  assert.deepEqual(M.partyCast([{ type: "child" }]).looks, [adult0], "a type with no chibi walks as an adult");
});

test("MM3 the walk follows the road: the stretch of the route between two points, either way, sampled evenly", () => {
  const line = Array.from({ length: 101 }, (_, i) => ({ x: i, y: 0 }));
  const there = M.routeBetween(line, { x: 10, y: 3 }, { x: 60, y: -2 }, 5);
  assert.deepEqual(there, [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }, { x: 40, y: 0 }, { x: 50, y: 0 }, { x: 60, y: 0 }]);
  const back = M.routeBetween(line, { x: 60, y: 0 }, { x: 10, y: 0 }, 5);
  assert.deepEqual(back, [...there].reverse(), "unticking walks back");
  assert.deepEqual(M.routeBetween(line, { x: 40, y: 0 }, { x: 40, y: 0 }, 5), [{ x: 40, y: 0 }, { x: 40, y: 0 }], "nowhere to go: stays");
  // On the phone's road: from START to the second level, the route goes through the first level, not across the grass
  const W = 380;
  const stops = roadStops(levelPoints(3), START_POINT, goalPoint(3), W);
  const path = M.routeBetween(curvePath(stops), stops[0], stops[2], 24);
  assert.deepEqual(path[0], stops[0]);
  assert.deepEqual(path[path.length - 1], stops[2]);
  assert.ok(path.some((p) => Math.hypot(p.x - stops[1].x, p.y - stops[1].y) < 8), "passes level 1");
});

test("MM4 Q9 the walk's frames: a hop along the road, ending where the party now stands; its time grows with the road", () => {
  const path = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 150, y: 0 }, { x: 200, y: 0 }];
  const frames = M.walkFrames(path, { x: 200, y: 0 });
  assert.equal(frames.length, path.length);
  assert.equal(frames[0].transform, "translate(-200px, 0px)");
  assert.equal(frames.at(-1)!.transform, "translate(0px, 0px)");
  assert.deepEqual(frames.map((f) => f.offset), [0, 0.25, 0.5, 0.75, 1]);
  const ys = frames.map((f) => Number(/, (-?[\d.]+)px\)/.exec(f.transform)![1]));
  assert.ok(ys.slice(1, -1).some((y) => y < 0), "it hops: up off the road between stops");
  assert.ok(ys.every((y) => y <= 0 && y >= -M.HOP_PX), "never below the road, never higher than a hop");
  // The party stands beside START but above a level's tile: the walk starts where it stood and ends where it stands now
  const atStart = M.partyShift("start", 100, false);
  const onLevel = M.partyShift("level", 100, false);
  assert.deepEqual(atStart, { x: 40 + 50, y: -16 }, "START's party: 40px right of START, 16px up (LevelMap), by its top centre");
  assert.deepEqual(M.partyShift("start", 100, true), { x: 48 + 50, y: -16 }, "the snake's START: 48px");
  assert.deepEqual(onLevel, { x: 0, y: -80 }, "a level's party: centred, 48px above its 64px tile");
  assert.deepEqual(M.partyShift("road", 100, false), { x: 0, y: -56 }, "walking: its 64px-tall chibis' feet on the road");
  const shifted = M.walkFrames(path, { x: 200, y: 0 }, { from: atStart, road: onLevel, to: onLevel });
  assert.equal(shifted[0].transform, `translate(${-200 + 90}px, ${-16 + 80}px)`, "from where it stood at START");
  assert.equal(shifted[2].transform, "translate(-100px, 0px)", "along the road at its standing height");
  assert.equal(shifted.at(-1)!.transform, "translate(0px, 0px)");
  assert.equal(M.walkMs([{ x: 0, y: 0 }, { x: 1, y: 0 }]), M.WALK_MIN_MS, "a short walk still reads");
  assert.equal(M.walkMs([{ x: 0, y: 0 }, { x: 9000, y: 0 }]), M.WALK_MAX_MS, "a long one never drags");
  assert.ok(M.walkMs(path) > M.WALK_MIN_MS && M.walkMs(path) < M.WALK_MAX_MS);
});

test("MM5 Q7d the scenery that moves, and how: animals sway, pines in the wind, the terraces' water shimmers; staggered", () => {
  assert.equal(M.sceneryMotion("deco-carabao"), "tg-sway");
  assert.equal(M.sceneryMotion("deco-sampaguita"), "tg-sway");
  assert.equal(M.sceneryMotion("tile-pine"), "tg-wind");
  assert.equal(M.sceneryMotion("deco-rice-terraces"), "tg-shimmer");
  assert.equal(M.sceneryMotion("deco-bahay-kubo"), null, "a house stays put");
  assert.equal(M.sceneryMotion("tile-mountain"), null);
  const a = M.sceneryDelay(10, 20);
  assert.equal(a, M.sceneryDelay(10, 20), "the same place, the same beat: no jump on a redraw");
  assert.notEqual(a, M.sceneryDelay(120, 20), "two neighbours aren't in step");
  for (const [x, y] of [[0, 0], [37, 400], [900, 1200]]) assert.match(M.sceneryDelay(x, y), /^-\d(\.\d+)?s$/);
});

test("MM6 Q10 changing Day slides the world: a later Day comes in from the right, an earlier one from the left", () => {
  assert.equal(M.slideFrom(2, 3), 1);
  assert.equal(M.slideFrom(3, 1), -1);
  assert.equal(M.slideFrom(2, 2), 0);
  assert.equal(M.slideFrom(null, 2), 0, "the first Day drawn doesn't slide");
  assert.deepEqual(M.slideFrames(1), [{ transform: "translateX(100%)" }, { transform: "translateX(0)" }]);
  assert.deepEqual(M.slideFrames(-1), [{ transform: "translateX(-100%)" }, { transform: "translateX(0)" }]);
  assert.ok(M.SLIDE_MS >= 200 && M.SLIDE_MS <= 300, "about a quarter second");
});

test("MM7 the map's wiring: flag off draws today's chibi; on, the party line, the walk, the slide, the bus and the scenery, with logs", () => {
  const map = read("src/components/LevelMap.tsx");
  assert.match(map, /const motion = flags\.mapMotion;/);
  assert.match(map, /\{motion \? <PartyLine cast=\{cast\} \/> : <Sprite name=\{chibiLook\(GROUP, "idle-1"\)\} scale=\{2\} \/>\}/, "at START");
  assert.match(map, /\{motion \? <PartyLine cast=\{cast\} \/> : <Sprite name=\{chibiLook\(GROUP, "idle-1"\)\} scale=\{2\} className="max-w-none" \/>\}/, "on its level");
  // [tg-trip], as every LevelMap log is (T61-P20): the spec's [tg-map] would break that rule
  assert.match(map, /console\.info\("\[tg-trip\] map motion on party=%d reduce=%s"/);
  assert.match(map, /console\.info\("\[tg-trip\] map walk from=%s to=%s"/);
  assert.match(map, /if \(!motion \|\| reducedMotion\(\)\) return;/, "the JS walk and slide check reduce motion first (Q11)");
  assert.match(map, /\.animate\(walkFrames\(/);
  assert.match(map, /\.animate\(slideFrames\(/);
  // Test 2026-12-18: "the bus doesn't drive up". It ran as the page opened, with the map far below the screen
  assert.match(map, /new IntersectionObserver\(\(\[entry\]\) => \{\s*if \(entry\.isIntersecting\) bus\.current\?\.animate\(busFrames\(\)/, "the bus drives in when START is in view (Q7c)");
  assert.match(map, /seen\.observe\(startSign\.current\);[\s\S]{0,80}\}, \[day\.day, motion\]\);/, "on each Day opened");
  assert.match(map, /className=\{cx\("pointer-events-none absolute", motion && sceneryMotion\(d\.name\)\)\}/, "scenery (Q7d)");
  const pl = map.slice(map.indexOf("function PartyLine"));
  assert.match(pl, /chibiLook\(look, "idle-1"\)[\s\S]*tg-frame-a/, "two idle frames take turns (Q7a)");
  assert.match(pl, /chibiLook\(look, "idle-2"\)[\s\S]*tg-frame-b/);
  assert.match(pl, /tg-bounce/);
  assert.match(pl, /\+\{cast\.more\}/, "more than 4: +N (Q8)");
  assert.match(read("src/components/ItineraryList.tsx"), /<LevelMap guide=\{it\.guide\} party=\{it\.party\} \/>/, "the plan page's map has its party");
  assert.match(read("src/lib/planState.ts"), /party/, "the trip page's plan carries its party for TripView to pass");
});

test("MM8 Q11 the CSS: transform and opacity only, and every class stops under reduce motion", () => {
  const css = read("src/app/globals.css");
  const block = css.slice(css.indexOf("/* Map motion"));
  assert.ok(block.length > 20, "a Map motion block in globals.css");
  const classes = ["tg-frame-a", "tg-frame-b", "tg-bounce", "tg-sway", "tg-wind", "tg-shimmer"];
  for (const c of classes) assert.match(block, new RegExp(`\\.${c}\\s*\\{`), c);
  const keyframes = [...block.matchAll(/@keyframes [\w-]+\s*\{([\s\S]*?)\}\s*\}/g)].map((m) => m[1]);
  assert.ok(keyframes.length >= 5);
  const lean = [...block.slice(block.indexOf("@keyframes tg-wind")).split("\n")[0].matchAll(/skewX\((-?\d+)deg\)/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...lean) - Math.min(...lean) >= 10, "the pines lean enough to see (test 2026-12-18: \"trees don't move at all\")");
  for (const k of keyframes) {
    const props = [...k.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    assert.ok(props.every((p) => p === "transform" || p === "opacity"), `only transform and opacity: ${props}`);
  }
  const reduce = block.slice(block.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const c of classes) assert.ok(reduce.includes(`.${c}`), `${c} stops under reduce motion`);
  assert.match(reduce, /animation:\s*none/);
});

test("MM9 the trip page's map gets the plan's party, from the plan on screen", () => {
  const view = readFileSync(new URL("../components/TripView.tsx", import.meta.url), "utf8");
  assert.match(view, /<LevelMap\n\s+guide=\{theGuide\}\n\s+city=\{city\}\n\s+party=\{shown\?\.party\}/);
});

test("MM10 Q7c the bus's frames: in from the left, ending parked, slow enough to see after a scroll", () => {
  const f = M.busFrames();
  assert.match(String(f[0].transform), /^translateX\(-\d+px\)$/);
  assert.deepEqual(f.at(-1), { transform: "translateX(0)", opacity: 1 });
  assert.ok(M.BUS_MS >= 2000 && M.BUS_MS <= 3000);
});
