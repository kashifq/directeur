import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDP1 } from "../engine/dp1.js";
import { runPlan } from "../engine/engine.js";

const plan = (body) => parseDP1(`DP1 t\n@ time\n${body}\nEND\n`).plan;
const ride = (n, f) => Array.from({ length: n }, (_, i) => ({ dist: i * 8, power: f(i), hr: 130, lap: false }));

test("steady power: VI 1.0, no VI alerts, ceiling above power", () => {
  const r = runPlan(plan("R vi max=1.2"), ride(3600, () => 150));
  assert.ok(Math.abs(r.stats.rideVI - 1) < 1e-6);
  assert.equal(r.stats.viAlerts, 0);
  const last = r.frames.at(-1);
  assert.ok(last.ceiling === null || last.ceiling > 150);
});

test("surgy riding trips the VI rule", () => {
  // 60 s at 300 W, 60 s at 0 W: VI well above 1.2
  const r = runPlan(plan("R vi max=1.2"), ride(3600, (i) => (Math.floor(i / 60) % 2 ? 0 : 300)));
  assert.ok(r.stats.rideVI > 1.2);
  assert.ok(r.stats.viAlerts > 0);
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
