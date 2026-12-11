import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseGpx, buildRoute, virtualRide, speedFor, gradeAt } from "../engine/route.js";
import { parseDP1 } from "../engine/dp1.js";
import { compileYaml } from "../engine/source.js";

test("parses GPX track points with elevation", () => {
  const g = parseGpx(`<gpx><trk><name>T</name><trkseg>
<trkpt lat="54.0" lon="-1.5"><ele>100</ele></trkpt>
<trkpt lat="54.001" lon="-1.5"><ele>101</ele></trkpt>
<trkpt lat="54.002" lon="-1.5"/></trkseg></trk></gpx>`);
  assert.equal(g.name, "T");
  assert.equal(g.points.length, 3);
  const r = buildRoute(g.points);
  assert.ok(Math.abs(r.length - 222.4) < 1, `length ${r.length}`);
});

test("speed model: flat 145 W on a 83 kg rider+bike is ~28 km/h; steeper is slower", () => {
  const v = speedFor(145, 0, 83) * 3.6;
  assert.ok(v > 26 && v < 31, `flat ${v}`);
  assert.ok(speedFor(160, 6, 83) < speedFor(160, 2, 83));
});

test("virtual ride over the sample route: plausible time, gear-limited on the steep bits", () => {
  const g = parseGpx(readFileSync("samples/route-hilly.gpx", "utf8"));
  const route = buildRoute(g.points);
  const plan = parseDP1(compileYaml(readFileSync("p/sqo56v/rider.yaml", "utf8")).text).plan;
  const s = virtualRide(route, plan);
  assert.ok(s.length > 3 * 3600 && s.length < 4.5 * 3600, `moving time ${s.length}s`);
  assert.ok(Math.abs(s.at(-1).dist - route.length) < 1);
  assert.ok(s.some((x) => x.cad === 60), "some gear-limited seconds");
  assert.ok(Math.abs(gradeAt(route, 1000)) < 25);
});

test("band feasibility: a steady climb is holdable, a rolling stretch with descents is not", async () => {
  const { buildRoute, bandFeasibility } = await import("../engine/route.js");
  const plan = { params: { kg: 74, ring: 30, cog: 34, wheel: 2155, minrpm: 60 }, rules: {} };
  const pts = (fn) => Array.from({ length: 601 }, (_, i) => ({ lat: 53 + i * 0.0000899, lon: -6, ele: fn(i * 10) }));
  const climb = buildRoute(pts((d) => d * 0.05));            // 6 km at 5%
  const rolling = buildRoute(pts((d) => 40 * Math.sin(d / 400))); // +/- 10% rollers
  const band = { d0: 500, d1: 5500, lo: 135, hi: 145 };
  assert.equal(bandFeasibility(climb, plan, band).verdict, "ok");
  const r = bandFeasibility(rolling, plan, band);
  assert.equal(r.verdict, "no");
  assert.ok(r.descShare + r.gearShare > 0.3);
});
