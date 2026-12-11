import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDP1 } from "../engine/dp1.js";
import { runPlan, Engine } from "../engine/engine.js";

const plan = (body) => parseDP1(`DP1 t\n@ time\n${body}\nEND\n`).plan;
const ride = (n, f) => Array.from({ length: n }, (_, i) => ({ dist: i * 8, power: f(i), hr: 130, lap: false }));

test("steady power: VI 1.0, no alerts, ceiling above power", () => {
  const r = runPlan(plan("R vi max=1.2"), ride(3600, () => 150));
  assert.ok(Math.abs(r.stats.rideVI - 1) < 1e-6);
  assert.equal(r.alerts.length, 0);
  const last = r.frames.at(-1);
  assert.ok(last.ceiling === null || last.ceiling > 150);
});

test("coasting on the flat: counts in VI and triggers HTFU after 8 s", () => {
  // 60 s at 250 W, 60 s coasting, on the flat at 8 m/s
  const r = runPlan(plan("R vi max=1.2"), ride(3600, (i) => (Math.floor(i / 60) % 2 ? 0 : 250)));
  assert.ok(r.stats.rideVI > 1.2);
  const h = r.alerts.filter((a) => a.kind === "htfu");
  assert.ok(h[0].t >= 60 + 8 && h[0].t <= 60 + 12, `first HTFU at ${h[0].t}`); // coast starts at t=61; braking check needs a few s of speed history
  assert.equal(r.stats.htfu, h.length);
});

test("coasting downhill: excluded from the VI and no HTFU", () => {
  // same pattern, but every coasting minute is a 5% descent
  let alt = 500;
  const samples = ride(3600, (i) => (Math.floor(i / 60) % 2 ? 0 : 250)).map((s, i) => {
    if (Math.floor(i / 60) % 2) alt -= 0.4; // 8 m/s at -5%
    return { ...s, alt };
  });
  const r = runPlan(plan("R vi max=1.2"), samples);
  assert.equal(r.stats.htfu, 0);
  assert.ok(r.stats.rideVI < 1.05, `actionable VI ${r.stats.rideVI}`);
  assert.ok(r.stats.tpVI > 1.3, `TrainingPeaks VI ${r.stats.tpVI}`);
});

test("stopped seconds (zero speed) never count and never nag", () => {
  const samples = ride(1200, () => 200).map((s, i) => (i >= 600 && i < 700 ? { ...s, power: 0, dist: 600 * 8 } : i >= 700 ? { ...s, dist: s.dist - 100 * 8 } : s));
  const r = runPlan(plan("R vi max=1.2 warm=60"), samples);
  assert.equal(r.stats.htfu, 0);
  assert.ok(r.stats.rideVI < 1.02);
});

test("fuel by kJ: prompt at 180 kJ (900 s at 200 W), lap acknowledges", () => {
  const samples = ride(2000, () => 200);
  samples[1000].lap = true;
  const r = runPlan(plan("R fuel g=30 kj=180 ack=lap remind=300"), samples);
  const fuel = r.alerts.filter((a) => a.kind === "fuel");
  assert.equal(fuel[0].t, 900);
  assert.ok(r.frames[999].fuel.due); // t=1000, not yet acknowledged
  assert.equal(r.frames[1000].fuel.due, false);
  assert.equal(r.stats.fuelEaten, 1);
  // next prompt 900 s after the ack
  assert.equal(r.alerts.filter((a) => a.kind === "fuel")[1]?.t, 1001 + 900);
});

test("auto-ack simulates eating after each prompt", () => {
  const r = runPlan(plan("R fuel g=30 kj=180 ack=lap"), ride(3700, () => 200), { autoAckS: 60 });
  assert.equal(r.stats.fuelPrompts, 3);
  assert.equal(r.stats.fuelEaten, 3);
  assert.equal(r.stats.avgFuelDelayS, 60);
});

test("drink timer and events", () => {
  const r = runPlan(plan("R drink s=600\nE 1000 T Hello"), ride(1300, () => 100));
  assert.deepEqual(r.alerts.filter((a) => a.kind === "drink").map((a) => a.t), [600, 1200]);
  assert.equal(r.alerts.find((a) => a.kind === "event").t, 1000);
});

test("power dropouts are excluded from AP/VI but fuel keeps counting", () => {
  const samples = ride(1800, () => 200);
  for (let i = 1000; i < 1300; i++) samples[i].power = null;
  const r = runPlan(plan("R vi max=1.2\nR fuel kj=300"), samples);
  assert.equal(Math.round(r.stats.rideAP), 200);
  assert.equal(r.frames[1100].viState, "nopower");
  assert.equal(r.alerts.find((a) => a.kind === "fuel").t, 1500); // 300 kJ at 200 W, estimated through the gap
});

test("a time band [0, 600] covers ticks 1..600; ceilings don't fall back to flat; rider bands kept when the plan has none", async () => {
  const { parseDP1, mergePlans } = await import("../engine/dp1.js");
  const plan = parseDP1("DP1 t\n@ time\nB 600 100 200 s w\nB 600 300 400 h w\nEND\n").plan;
  const samples = Array.from({ length: 1200 }, (_, i) => ({ dist: i * 5, power: 150, hr: 120, alt: 100 }));
  const r = runPlan(plan, samples);
  assert.equal(r.frames[599].band.lo, 100);  // t = 600
  assert.equal(r.frames[600].band.lo, 300);  // t = 601
  const onlyClimb = parseDP1("DP1 c\nR ceil climb=160\nEND\n").plan;
  const flat = runPlan(onlyClimb, Array.from({ length: 120 }, (_, i) => ({ dist: i * 8, power: 250, hr: 120, alt: 100 })));
  assert.equal(flat.frames.at(-1).terrain, undefined, "no flat ceiling set");
  const rider = parseDP1("DP1 r\n@ dist\nB 600 100 200\nEND\n").plan, p = parseDP1("DP1 p\nEND\n").plan;
  const m = mergePlans(rider, p);
  assert.equal(m.anchor, "dist"); assert.equal(m.bands.length, 1);
});

test("carrying: one carb balance, drink doses in gulps then food, LAP = yes, out of carbs reported", async () => {
  const { parseDP1 } = await import("../engine/dp1.js");
  const plan = parseDP1("DP1 c\nR fuel g=30 kj=180 gulps=6 gulp=20\nF l 130 500 1 Mix\nF s 20 2 Dates\nEND\n").plan;
  // 200 W steady: 30 g per 180 kJ = one 15 g dose every ~90 kJ (~7.5 min)
  const samples = Array.from({ length: 4 * 3600 }, (_, i) => ({ dist: i * 7, power: 200, hr: 130, alt: 100 }));
  const r = runPlan(plan, samples, { autoAckS: 30 });
  const fuel = r.alerts.filter((a) => a.kind === "fuel");
  assert.equal(fuel[0].title, "Drink carbs");
  assert.match(fuel[0].text, /^6 gulps · 16 g$/);   // 6 x 20 ml x 0.13 g/ml = 15.6 g
  assert.ok(fuel.some((a) => a.title === "Eat Dates"));
  assert.equal(fuel.at(-1).title, "Out of carbs");
  assert.equal(r.stats.carriedG, 105);               // 65 g mix + 40 g dates
  assert.ok(Math.abs(r.stats.carbsG - 105) <= 1);
  assert.equal(r.stats.leftG, 0);
  // LAP with nothing due does nothing
  const quiet = runPlan(plan, samples.slice(0, 60).map((s, i) => ({ ...s, lap: i === 30 })));
  assert.equal(quiet.alerts.filter((a) => a.kind === "ate").length, 0);
});

test("inside a band, terrain and VI ceilings stand down", () => {
  const plan = parseDP1(`DP1 x\n@ time\nP ftp=190\nR ceil flat=145\nB 600 0 0 f\nB 600 150 160 s w qwe\nEND\n`).plan;
  const eng = new Engine(plan);
  const ceilAt = [];
  for (let t = 1; t <= 1500; t++) {
    const f = eng.tick({ dist: t * 8, alt: 10, power: 155, hr: 130, cad: 85 });
    for (const a of f.alerts) if (a.kind === "ceil") ceilAt.push(t);
    if (t === 900) { assert.ok(f.terrain == null && f.ceiling == null); assert.equal(f.bandState, "in"); }
  }
  assert.ok(ceilAt.length > 0 && ceilAt.every((t) => t <= 600 || t > 1200), `ceiling alerts only outside the band: ${ceilAt}`);
});

test("caution events raise a red Caution alert", () => {
  const plan = parseDP1(`DP1 x\n@ dist\nE d800 X Gravel descent\nEND\n`).plan;
  const eng = new Engine(plan);
  let got = null;
  for (let t = 1; t <= 200 && !got; t++) got = eng.tick({ dist: t * 8, alt: 10, power: 150, hr: 120, cad: 85 }).alerts.find((a) => a.kind === "caution");
  assert.deepEqual([got.title, got.text, got.level], ["Caution", "Gravel descent", "warn"]);
});

test("fuel prompts wait while you're on a steep pitch, then go out once settled", () => {
  const plan = parseDP1(`DP1 x\n@ time\nP ftp=190\nR fuel g=30 s=600\nEND\n`).plan;
  const eng = new Engine(plan);
  let alt = 100, dist = 0, firstAt = null;
  for (let t = 1; t <= 1500 && firstAt === null; t++) {
    const steep = t >= 500 && t < 800;           // 8% from 500 s to 800 s
    dist += 4; if (steep) alt += 0.32;
    const f = eng.tick({ dist, alt, power: 150, hr: 130, cad: 80 });
    if (f.alerts.some((a) => a.kind === "fuel")) firstAt = t;
  }
  assert.ok(firstAt > 800 && firstAt < 860, `prompt after the pitch, got ${firstAt}`);
});
