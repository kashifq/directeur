// Make a public sample route (GPX) from a private ride FIT: trims the start and end so home isn't shown.
// usage: node tools/make-route.mjs local/ride.fit.gz samples/<name>.gpx [trimMinutes=5] [everyS=5]
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { loadRide } from "../engine/ride.js";

const [src, out, trimMin = "5", everyS = "5"] = process.argv.slice(2);
const { samples } = await loadRide(new Uint8Array(readFileSync(src)), (b) => gunzipSync(b));
const trim = Number(trimMin) * 60;
const pts = samples.slice(trim, samples.length - trim).filter((s, i) => s.lat != null && i % Number(everyS) === 0);
const name = out.split("/").pop().replace(/\.gpx$/, "");
const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="directeur" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${name}</name><trkseg>
${pts.map((p) => `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>${p.alt?.toFixed(1) ?? ""}</ele></trkpt>`).join("\n")}
</trkseg></trk></gpx>
`;
writeFileSync(out, gpx);
console.log(`${pts.length} points -> ${out} (${(gpx.length / 1024).toFixed(0)} KB)`);
