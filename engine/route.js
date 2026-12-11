// Routes (GPX, or a ride FIT's track) and a "virtual ride" over them, so the planner can run the real
// engine along a route before it is ridden: terrain classes, ceilings, projected prompts, events.

const R_EARTH = 6371000;
const rad = (d) => (d * Math.PI) / 180;

function haversine(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** Parse GPX track (or route) points: [{lat, lon, ele}]. Regex-based so it runs in node and the browser. */
export function parseGpx(text) {
  const pts = [];
  const re = /<(trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/\1>|<(trkpt|rtept)\b([^>]*)\/>/g;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[2] ?? m[5], body = m[3] ?? "";
    const lat = Number(/lat="([^"]+)"/.exec(attrs)?.[1]), lon = Number(/lon="([^"]+)"/.exec(attrs)?.[1]);
    const ele = /<ele>([^<]+)<\/ele>/.exec(body);
    if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push({ lat, lon, ele: ele ? Number(ele[1]) : null });
  }
  const name = /<name>([^<]*)<\/name>/.exec(text)?.[1]?.trim() || null;
  return { name, points: pts };
}

/**
 * Build a route: cumulative distance, and elevation smoothed over ~60 m (GPS/DEM noise makes raw grades useless).
 * @returns {{name, lat:number[], lon:number[], dist:number[], alt:number[], length:number, climb:number}}
 */
export function buildRoute(points, name = null) {
  const lat = [], lon = [], dist = [], raw = [];
  let d = 0, last = null;
  for (const p of points) {
    if (last) {
      const step = haversine(last, p);
      if (step < 0.5) continue; // drop duplicates
      d += step;
    }
    lat.push(p.lat); lon.push(p.lon); dist.push(d); raw.push(p.ele);
    last = p;
  }
  // Fill missing elevations, then smooth by distance (±30 m).
  let lastE = raw.find((e) => e != null) ?? 0;
  const filled = raw.map((e) => (e == null ? lastE : (lastE = e)));
  const alt = new Array(filled.length);
  let a = 0, b = 0, sum = 0;
  for (let i = 0; i < filled.length; i++) {
    while (b < filled.length && dist[b] <= dist[i] + 30) sum += filled[b++];
    while (dist[a] < dist[i] - 30) sum -= filled[a++];
    alt[i] = sum / (b - a);
  }
  let climb = 0;
  for (let i = 1; i < alt.length; i++) if (alt[i] > alt[i - 1]) climb += alt[i] - alt[i - 1];
  return { name, lat, lon, dist, alt, length: d, climb };
}

/** Route from ride samples that carry positions (a FIT). */
export function routeFromSamples(samples, name = null) {
  return buildRoute(samples.filter((s) => s.lat != null && s.lon != null).map((s) => ({ lat: s.lat, lon: s.lon, ele: s.alt })), name);
}

/** Index of the last route point at or before distance d (binary search). */
export function indexAt(route, d) {
  let lo = 0, hi = route.dist.length - 1;
  if (d <= 0) return 0;
  if (d >= route.dist[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (route.dist[m] <= d) lo = m; else hi = m; }
  return lo;
}

/** Interpolated {lat, lon, alt} at distance d. */
export function pointAt(route, d) {
  const i = indexAt(route, d), j = Math.min(i + 1, route.dist.length - 1);
  const span = route.dist[j] - route.dist[i], f = span > 0 ? (d - route.dist[i]) / span : 0;
  const lerp = (arr) => arr[i] + (arr[j] - arr[i]) * f;
  return { lat: lerp(route.lat), lon: lerp(route.lon), alt: lerp(route.alt) };
}

/** Grade (%) around distance d, over ±half metres. */
export function gradeAt(route, d, half = 50) {
  const a = pointAt(route, Math.max(0, d - half)).alt, b = pointAt(route, Math.min(route.length, d + half)).alt;
  const span = Math.min(route.length, d + half) - Math.max(0, d - half);
  return span > 0 ? ((b - a) / span) * 100 : 0;
}

/** Steady-state speed (m/s) at power P on a grade, no wind. */
export function speedFor(P, gradePct, massKg, { cda = 0.32, crr = 0.005, rho = 1.2 } = {}) {
  const g = 9.81, th = Math.atan(gradePct / 100);
  const resist = (v) => v * massKg * g * (crr * Math.cos(th) + Math.sin(th)) + 0.5 * rho * cda * v ** 3;
  let lo = 0, hi = 30;
  if (resist(hi) < P) return hi;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (resist(m) < P) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/** Power needed (W) to hold speed v on a grade. */
export function powerFor(v, gradePct, massKg, { cda = 0.32, crr = 0.005, rho = 1.2 } = {}) {
  const th = Math.atan(gradePct / 100);
  return Math.max(0, v * massKg * 9.81 * (crr * Math.cos(th) + Math.sin(th)) + 0.5 * rho * cda * v ** 3);
}

/**
 * A virtual 1 Hz ride over the route, pacing to the plan: flat and climb ceilings (a little under),
 * coasting where it's downhill enough, and the lowest gear at min cadence when it's too steep.
 * @returns samples [{dist, alt, power, cad, hr, speed}]
 */
/** Rider/bike physics the virtual ride and the band check share. */
function physics(plan, { bikeKg = 9, maxDescentKmh = 50 } = {}) {
  const P = plan.params;
  const lowestDev = P.ring && P.cog ? (P.ring / P.cog) * ((P.wheel ?? 2155) / 1000) : null;
  return {
    mass: (P.kg ?? 75) + bikeKg,
    vMinGear: lowestDev ? (lowestDev * (P.minrpm ?? 60)) / 60 : 0,
    vMax: maxDescentKmh / 3.6,
  };
}

/**
 * Can a power band be held over a stretch of the route? Walks it in 25 m steps at the band's power.
 * A step can't be held when it is
 *  - downhill: grade <= the plan's descent grade (vi.desc, default -2%), where you'd coast, or
 *  - gear-limited: even the top of the band is too slow for your lowest gear at your minimum cadence.
 * What makes a band unholdable in practice is how often the terrain breaks it: each run of
 * unholdable ground (>= 75 m) is a break. Also reports the speed swing holding the band would take.
 * Verdict: ok, hard (>= 0.5 breaks/km or < 85% holdable), no (>= 1 break/km or < 60% holdable).
 */
export function bandFeasibility(route, plan, { d0, d1, lo, hi }, opts) {
  const { mass, vMinGear } = physics(plan, opts);
  const descG = plan.rules?.vi?.desc ?? -2;
  const step = 25, mid = (lo + hi) / 2;
  let tOk = 0, tDesc = 0, tGear = 0, gMin = Infinity, gMax = -Infinity, needW = 0;
  let breaks = 0, badRun = 0;
  const speeds = [];
  // Terrain ceilings the band sits above (by length, not counting descents where you'd coast anyway).
  const ceil = plan.rules?.ceil ?? {}, climbG = ceil.grade ?? 2;
  const above = { flat: 0, climb: 0 };
  for (let d = d0; d < d1; d += step) {
    const g = gradeAt(route, d), len = Math.min(step, d1 - d);
    gMin = Math.min(gMin, g); gMax = Math.max(gMax, g);
    if (g > descG) { const k = g >= climbG ? "climb" : "flat"; if (ceil[k] != null && lo > ceil[k]) above[k] += len; }
    let bad = true;
    if (g <= descG) tDesc += len / Math.max(1, speedFor(0, g, mass));
    else {
      const v = speedFor(hi, g, mass);
      if (vMinGear && v < vMinGear) { tGear += len / vMinGear; needW = Math.max(needW, powerFor(vMinGear, g, mass)); }
      else { const vm = speedFor(mid, g, mass); tOk += len / vm; speeds.push(vm * 3.6); bad = false; }
    }
    if (bad) { badRun += len; if (badRun >= 75 && badRun - len < 75) breaks++; } else badRun = 0;
  }
  const total = tOk + tDesc + tGear || 1, km = Math.max(0.1, (d1 - d0) / 1000);
  const okShare = tOk / total, perKm = breaks / km;
  speeds.sort((x, y) => x - y);
  const pct = (q) => speeds.length ? speeds[Math.floor(q * (speeds.length - 1))] : 0;
  return {
    okShare, descShare: tDesc / total, gearShare: tGear / total, breaks, breaksPerKm: perKm,
    gradeMin: gMin, gradeMax: gMax, minutes: total / 60, needW: Math.round(needW),
    speedLo: Math.round(pct(0.1)), speedHi: Math.round(pct(0.9)),
    above: ["flat", "climb"].filter((k) => above[k] >= 100).map((k) => ({ kind: k, w: ceil[k], km: above[k] / 1000 })),
    verdict: perKm >= 1 || okShare < 0.6 ? "no" : perKm >= 0.5 || okShare < 0.85 ? "hard" : "ok",
  };
}

/** Anything in bandFeasibility worth a warning: hard to hold, or above a terrain ceiling. */
export const feasWarn = (f) => !!f && (f.verdict !== "ok" || f.above.length > 0);

/** Plain-language summary of bandFeasibility. */
export function describeFeasibility(f, { lo, hi }) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const head = f.verdict === "ok" ? `Holdable at ${lo}–${hi} W.` : f.verdict === "hard" ? `Hard to hold at ${lo}–${hi} W.` : `Too variable for one band at ${lo}–${hi} W.`;
  const why = [];
  if (f.breaks) why.push(`The terrain breaks it ${f.breaks} time${f.breaks > 1 ? "s" : ""} (${f.breaksPerKm.toFixed(1)}/km)`);
  if (f.descShare >= 0.05) why.push(`${pct(f.descShare)} of the time is downhill (to ${f.gradeMin.toFixed(0)}%), where you'd coast`);
  if (f.gearShare >= 0.05) why.push(`${pct(f.gearShare)} is too steep for ${hi} W in your lowest gear (needs ~${f.needW} W)`);
  if (f.speedHi > 2 * f.speedLo && f.speedLo) why.push(`holding it means ${f.speedLo}–${f.speedHi} km/h`);
  const above = (f.above ?? []).map((a) => `your ${a.kind} ceiling (${a.w} W) for ${a.km.toFixed(1)} km`).join(" and ");
  const ceilNote = above ? `The band is above ${above}; on the ride the band wins there.` : "";
  return [head, why.join("; ") + (why.length ? "." : ""), ceilNote, `Grade ${f.gradeMin.toFixed(1)}% to ${f.gradeMax.toFixed(1)}%.`].filter(Boolean).join(" ");
}

export function virtualRide(route, plan, { bikeKg = 9, maxDescentKmh = 50 } = {}) {
  const coastG = plan.rules.vi?.desc ?? -2; // same descent grade the engine uses
  const P = plan.params, ceil = plan.rules.ceil ?? {};
  const mass = (P.kg ?? 75) + bikeKg;
  const ftp = P.ftp ?? P.cp ?? 200;
  const flatW = (ceil.flat ?? 0.7 * ftp) - 5, climbW = (ceil.climb ?? 0.8 * ftp) - 5;
  const climbG = ceil.grade ?? 2;
  const lowestDev = P.ring && P.cog ? (P.ring / P.cog) * ((P.wheel ?? 2155) / 1000) : null;
  const vMinGear = lowestDev ? (lowestDev * (P.minrpm ?? 60)) / 60 : 0;
  const vMax = maxDescentKmh / 3.6;
  const samples = [];
  let d = 0;
  while (d < route.length && samples.length < 7 * 24 * 3600) {
    const g = gradeAt(route, d);
    let power, v, cad = 85;
    if (g <= coastG) { power = 0; v = Math.min(vMax, speedFor(0, g, mass)); cad = 0; }
    else {
      power = g >= climbG ? climbW : flatW;
      v = speedFor(power, g, mass);
      if (vMinGear && v < vMinGear) { v = vMinGear; power = powerFor(v, g, mass); cad = P.minrpm ?? 60; } // gear-limited
      if (g < 0 && v > vMax) v = vMax;
    }
    v = Math.max(v, 1);
    d = Math.min(route.length, d + v);
    samples.push({ dist: d, alt: pointAt(route, d).alt, power: Math.round(power), cad, hr: null, speed: v });
  }
  return samples;
}
