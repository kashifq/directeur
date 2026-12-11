import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { loadRide } from "../engine/ride.js";
import { parseDP1 } from "../engine/dp1.js";
import { runPlan } from "../engine/engine.js";

const gunzip = (b) => gunzipSync(b);
const plan = parseDP1("DP1 t\n@ time\nR vi max=1.2\nEND\n").plan;

test("engine NP/AP matches Garmin's session numbers (private FIT, skipped if absent)", { skip: !existsSync("local/ride.fit.gz") }, async () => {
  const { samples, session } = await loadRide(new Uint8Array(readFileSync("local/ride.fit.gz")), gunzip);
  const r = runPlan(plan, samples);
  assert.ok(Math.abs(r.stats.seconds - 18215) < 30, `timer seconds ${r.stats.seconds}`);
  assert.ok(Math.abs(r.stats.rideAP - session.ap) / session.ap < 0.03, `AP ${r.stats.rideAP} vs ${session.ap}`);
  assert.ok(Math.abs(r.stats.rideNP - session.np) / session.np < 0.03, `NP ${r.stats.rideNP} vs ${session.np}`);
  assert.ok(Math.abs(r.stats.kj - session.kj) / session.kj < 0.05, `kJ ${r.stats.kj} vs ${session.kj}`);
});

test("public sample loads", async () => {
  const { samples } = await loadRide(new Uint8Array(readFileSync("samples/endurance-5h.csv.gz")), gunzip);
  assert.ok(samples.length > 17000);
  assert.equal(samples.filter((s) => s.lap).length, 1);
});

test("steady ride passes VI 1.2, hilly ride is mostly descents (private FITs, skipped if absent)", { skip: !existsSync("local/steady.fit.gz") || !existsSync("local/ride.fit.gz") }, async () => {
  const run = async (f) => runPlan(plan, (await loadRide(new Uint8Array(readFileSync(f)), gunzip)).samples).stats;
  const steady = await run("local/steady.fit.gz"), hilly = await run("local/ride.fit.gz");
  assert.ok(steady.rideVI < 1.2, `steady actionable VI ${steady.rideVI}`);
  assert.ok(hilly.tpVI > 1.35, `hilly TP VI ${hilly.tpVI}`);
  assert.ok(hilly.rideVI < hilly.tpVI - 0.05, `hilly actionable VI ${hilly.rideVI} vs TP ${hilly.tpVI}`);
});
