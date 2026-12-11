import { test } from "node:test";
import assert from "node:assert/strict";
import { compileYaml } from "../engine/source.js";
import { parseDP1, mergePlans } from "../engine/dp1.js";
import { runPlan } from "../engine/engine.js";

test("compiles descriptive YAML to sealed DP1", () => {
  const { text, errors } = compileYaml(`
name: Test
rider: { ftp_w: 190 }
rules:
  terrain_ceilings: { flat_w: 145, climb_w: 160 }
  variability: { max_vi: 1.2, no_htfu_below_kmh: 18 }
  fueling: { carbs_g: 30, every_kj: 180, acknowledge: lap }
events:
  - { at_min: 90, type: note, text: "Shop at Ripley #1" }
`);
  assert.deepEqual(errors, []);
  const { ok, plan } = parseDP1(text);
  assert.ok(ok);
  assert.deepEqual(plan.rules.ceil, { flat: 145, climb: 160 });
  assert.equal(plan.rules.vi.slow, 5); // 18 km/h -> 5 m/s
  assert.equal(plan.events[0].at, 5400);
  assert.equal(plan.events[0].text, "Shop at Ripley #1");
});

test("typos are errors with a suggestion", () => {
  const { text, errors } = compileYaml("rules:\n  fueling: { every_kJ: 180 }\n  terain_ceilings: {}\n");
  assert.equal(text, null);
  assert.match(errors.join("\n"), /every_kJ: unknown \(did you mean every_kj\?\)/);
  assert.match(errors.join("\n"), /terain_ceilings: unknown \(did you mean terrain_ceilings\?\)/);
});

test("event and band units must match the anchor", () => {
  assert.match(compileYaml("events:\n  - { at_km: 5, text: x }\n").errors[0], /need anchor: course/);
  assert.match(compileYaml("anchor: course\nevents:\n  - { at_min: 5, text: x }\n").errors[0], /need anchor: time/);
  assert.deepEqual(compileYaml("anchor: course\nevents:\n  - { at_km: 5, type: water, text: Shop }\n").errors, []);
});

test("identical neighbouring bands are run-length merged", () => {
  const { text } = compileYaml(`anchor: distance
bands:
  - { length_m: 100, low: 140, high: 150 }
  - { length_m: 100, low: 140, high: 150 }
  - { length_m: 100, low: 150, high: 160, type: climb }
`);
  assert.deepEqual(text.split("\n").filter((l) => l.startsWith("B")), ["B 200 140 150", "B 100 150 160 c"]);
});

test("YAML syntax errors carry a line number", () => {
  const { errors } = compileYaml("rules:\n  fueling: {carbs_g: 30\n");
  assert.match(errors[0], /line/);
});

test("plan layers over the rider file, key by key; off removes a rule", () => {
  const rider = parseDP1(compileYaml("rider: {ftp_w: 190}\nrules:\n  fueling: {carbs_g: 30, every_kj: 180}\n  drinking: {every_s: 1200}\n").text).plan;
  const plan = parseDP1(compileYaml("name: Hot day\nrules:\n  fueling: {every_kj: 150}\n  drinking: off\n").text).plan;
  const m = mergePlans(rider, plan);
  assert.equal(m.name, "Hot day");
  assert.deepEqual(m.rules.fuel, { g: 30, kj: 150 });
  assert.equal(m.rules.drink, undefined);
  assert.equal(m.params.ftp, 190);
});

const ride = (n, f, altf = () => 100) => Array.from({ length: n }, (_, i) => ({ dist: i * 6, power: f(i), alt: altf(i), hr: 130 }));
const plan = (yaml) => parseDP1(compileYaml(yaml).text).plan;

test("ceil: flat ceiling on the flat, climb and long-climb ceilings on a climb", () => {
  // 10 min flat at 155 W (over the 145 flat cap + 5 W leeway), then 10 min at 4% at 158 W (under 160, over the 150 long-climb cap after 5 min)
  const samples = ride(1200, (i) => (i < 600 ? 155 : 158), (i) => (i < 600 ? 100 : 100 + (i - 600) * 6 * 0.04));
  const r = runPlan(plan("rules:\n  terrain_ceilings: {flat_w: 145, climb_w: 160, long_climb_w: 150}\n"), samples);
  assert.equal(r.frames[300].terrain.kind, "flat");
  assert.equal(r.frames[300].terrain.w, 145);
  assert.ok(r.frames[300].overCeil);
  assert.equal(r.frames[700].terrain.kind, "climb");
  assert.ok(!r.frames[700].overCeil);
  assert.equal(r.frames[1150].terrain.kind, "long");
  assert.ok(r.frames[1150].overCeil);
  const ceil = r.alerts.filter((a) => a.kind === "ceil");
  assert.ok(ceil.some((a) => a.t < 600 && /flat/.test(a.text)));
  assert.ok(ceil.some((a) => a.t > 900 && /long climb/.test(a.text)));
  assert.ok(!ceil.some((a) => a.t > 640 && a.t < 900));
});
