import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDP1, sealDP1 } from "../engine/dp1.js";

const sample = `DP1 Saturday endurance
# comment
@ time
P cp=181 lt1=135
R vi max=1.2 win=1200
R fuel g=30 kj=180 ack=lap
B 600 100 140 s
B 300 150 180 c
E 5400 T Check bottles #2
R future x=1
END
`;

test("parses a full plan", () => {
  const { ok, plan, errors, warnings } = parseDP1(sample);
  assert.deepEqual(errors, []);
  assert.ok(ok);
  assert.equal(plan.name, "Saturday endurance");
  assert.equal(plan.anchor, "time");
  assert.equal(plan.params.cp, 181);
  assert.deepEqual(plan.rules.fuel, { g: 30, kj: 180, ack: "lap" });
  assert.deepEqual(plan.bands.map((b) => [b.from, b.to, b.flag]), [[0, 600, "s"], [600, 900, "c"]]);
  assert.equal(plan.events[0].text, "Check bottles #2");
  assert.equal(warnings.length, 1); // unknown rule "future"
});

test("missing END means truncated", () => {
  const { ok, errors } = parseDP1("DP1 x\nR vi max=1.2\n");
  assert.equal(ok, false);
  assert.match(errors[0], /END/);
});

test("rejects other versions", () => {
  assert.equal(parseDP1("DP2 x\nEND\n").ok, false);
});

test("seal adds a checksum that verifies, and tampering fails", () => {
  const sealed = sealDP1(sample);
  assert.match(sealed, /\nEND [0-9a-f]{4}\n$/);
  assert.ok(parseDP1(sealed).ok);
  assert.equal(parseDP1(sealed.replace("kj=180", "kj=190")).ok, false);
});

test("band errors", () => {
  assert.equal(parseDP1("DP1 x\nB 100 200 150\nEND\n").ok, false);
  assert.equal(parseDP1("DP1 x\nB 0 100 150\nEND\n").ok, false);
});
