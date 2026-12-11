// Ride loading: FIT (optionally gzipped) or the public sample CSV, into 1 Hz timer-time samples.
import { Decoder, Stream } from "@garmin/fitsdk";

const MAX_FILL_S = 10; // gaps up to this long are filled; longer gaps are pauses (not ticked)

export const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Decode FIT bytes into { samples, session }. */
export function samplesFromFit(bytes) {
  const { messages, errors } = new Decoder(Stream.fromByteArray(Array.from(bytes))).read();
  if (errors.length) throw new Error("FIT decode failed: " + errors[0].message);
  const recs = (messages.recordMesgs || []).filter((r) => r.timestamp).sort((a, b) => a.timestamp - b.timestamp);
  if (!recs.length) throw new Error("FIT has no records");

  // A manual lap press = the start of the lap that follows a manual lap.
  const laps = messages.lapMesgs || [];
  const lapTimes = [];
  for (let i = 1; i < laps.length; i++) if (laps[i - 1].lapTrigger === "manual") lapTimes.push(+laps[i].startTime);

  const samples = [];
  let prev = null;
  for (const r of recs) {
    const ms = +r.timestamp;
    const cur = {
      clock: ms, dist: r.distance ?? prev?.dist ?? 0, power: r.power ?? null, hr: r.heartRate ?? null, cad: r.cadence ?? null,
      alt: r.enhancedAltitude ?? r.altitude ?? prev?.alt ?? null, lap: false,
      // Position (degrees) for route use; never written to the public sample CSV.
      lat: r.positionLat != null ? r.positionLat * (180 / 2 ** 31) : null, lon: r.positionLong != null ? r.positionLong * (180 / 2 ** 31) : null,
    };
    if (prev) {
      const gap = Math.round((ms - prev.clock) / 1000);
      if (gap <= 0) continue;
      if (gap > 1 && gap <= MAX_FILL_S) {
        for (let k = 1; k < gap; k++) {
          const f = k / gap;
          samples.push({ ...prev, clock: prev.clock + k * 1000, dist: prev.dist + (cur.dist - prev.dist) * f, lap: false });
        }
      }
    }
    samples.push(cur);
    prev = cur;
  }
  for (const lt of lapTimes) {
    const s = samples.find((x) => x.clock >= lt);
    if (s) s.lap = true;
  }
  const ses = messages.sessionMesgs?.[0] || {};
  return {
    samples,
    session: { np: ses.normalizedPower ?? null, ap: ses.avgPower ?? null, kj: ses.totalWork ? ses.totalWork / 1000 : null, ftp: ses.thresholdPower ?? null, start: recs[0].timestamp },
  };
}

// Sample CSV: t,dist,alt,power,hr,cad,lap  (one row per timer second; empty = missing). No positions, by design.
export function samplesToCsv(samples) {
  const f = (v, d = 0) => (v == null ? "" : d ? v.toFixed(d) : Math.round(v));
  const rows = ["t,dist,alt,power,hr,cad,lap"];
  samples.forEach((s, i) => rows.push([i + 1, f(s.dist, 1), f(s.alt, 1), f(s.power), f(s.hr), f(s.cad), s.lap ? 1 : ""].join(",")));
  return rows.join("\n") + "\n";
}

export function samplesFromCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines.shift().split(",");
  const ix = (k) => head.indexOf(k);
  const n = (v) => (v === "" || v === undefined ? null : Number(v));
  const samples = lines.map((l) => {
    const c = l.split(",");
    return { dist: n(c[ix("dist")]) ?? 0, alt: n(c[ix("alt")]), power: n(c[ix("power")]), hr: n(c[ix("hr")]), cad: ix("cad") >= 0 ? n(c[ix("cad")]) : null, lap: c[ix("lap")] === "1" };
  });
  return { samples, session: null };
}

/** Load a ride from bytes of a .fit, .fit.gz, .csv or .csv.gz. `gunzip` is supplied by the caller (node or browser). */
export async function loadRide(bytes, gunzip) {
  if (isGzip(bytes)) bytes = await gunzip(bytes);
  // FIT files have ".FIT" at offset 8.
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(8, 12)) === ".FIT") return samplesFromFit(bytes);
  return samplesFromCsv(new TextDecoder().decode(bytes));
}
