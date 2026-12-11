// Make a public, location-free sample ride from a private FIT file:
// drops GPS entirely, trims the start and end, and resets distance to zero.
// usage: node tools/make-sample.mjs local/ride.fit.gz samples/<name>.csv.gz [trimMinutes=5]
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { loadRide, samplesToCsv } from "../engine/ride.js";

const [src, out, trimMin = "5"] = process.argv.slice(2);
const { samples, session } = await loadRide(new Uint8Array(readFileSync(src)), (b) => gunzipSync(b));
const trim = Number(trimMin) * 60;
const kept = samples.slice(trim, samples.length - trim);
const d0 = kept[0].dist;
const clean = kept.map((s) => ({ dist: s.dist - d0, alt: s.alt, power: s.power, hr: s.hr, cad: s.cad, lap: s.lap }));
writeFileSync(out, gzipSync(samplesToCsv(clean)));
console.log(`${samples.length}s -> ${clean.length}s, ${(clean.at(-1).dist / 1000).toFixed(1)} km, session NP ${session?.np} AP ${session?.ap}`);
