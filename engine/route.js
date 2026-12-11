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
export function virtualRide(route, plan, { bikeKg = 9, maxDescentKmh = 50 } = {}) {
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
    if (g <= -3) { power = 0; v = Math.min(vMax, speedFor(0, g, mass)); cad = 0; }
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
