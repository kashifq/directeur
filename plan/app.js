import { parseDP1, mergePlans } from "../engine/dp1.js";
import { compileYaml, jsonSchema } from "../engine/source.js";
import { runPlan } from "../engine/engine.js";
import { loadRide, isGzip } from "../engine/ride.js";
import { parseGpx, buildRoute, routeFromSamples, virtualRide, pointAt, gradeAt, indexAt } from "../engine/route.js";
import { createYamlEditor } from "../sim/editor.js";
import { buildProfile, TERRAIN_COL, TERRAIN_LABEL } from "./profile.js";

const $ = (id) => document.getElementById(id);
const state = { route: null, plan: null, samples: null, result: null, profile: null, layers: null, hoverD: null };
const fmtClock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`;
const msg = (el, text, cls) => { el.textContent = text; el.className = "msg " + (cls || ""); };
const EVENT_TYPE = { T: "note", E: "eat", D: "drink", C: "control", W: "water" };
const EVENT_ICON = { note: "✎", eat: "🍌", drink: "💧", control: "⏱", water: "🚰" };

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- editors ----------
const schema = jsonSchema();
const editors = {};
for (const [key, el] of [["rider", "edRider"], ["plan", "edPlan"]])
  editors[key] = createYamlEditor($(el), { doc: "", schema, compile: compileYaml, onChange: () => { save(); run(); } });

function selectTab(which) {
  $("tabRider").setAttribute("aria-selected", which === "rider");
  $("tabPlan").setAttribute("aria-selected", which === "plan");
  $("edRider").hidden = which !== "rider";
  $("edPlan").hidden = which !== "plan";
}

const storeKey = (f) => `directeur:${$("planCode").value.trim()}:${f}`;
function save() {
  localStorage.setItem(storeKey("rider.yaml"), editors.rider.text);
  localStorage.setItem(storeKey("current.yaml"), editors.plan.text);
}

async function loadPlanCode(code, { preferLocal = true } = {}) {
  try {
    const get = async (f) => {
      const local = preferLocal && localStorage.getItem(`directeur:${code}:${f}`);
      if (local) return local;
      const res = await fetch(`../p/${encodeURIComponent(code)}/${f}?t=${Date.now()}`);
      if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
      return res.text();
    };
    const [rider, plan] = await Promise.all([get("rider.yaml"), get("current.yaml")]);
    editors.rider.text = rider;
    editors.plan.text = plan;
    run();
  } catch (e) {
    msg($("planMsg"), `Could not load "${code}": ${e.message}`, "err");
  }
}

// ---------- route ----------
async function loadRouteBytes(bytes, label) {
  try {
    let route;
    const raw = isGzip(bytes) ? await gunzip(bytes) : bytes;
    if (raw.length > 12 && String.fromCharCode(...raw.slice(8, 12)) === ".FIT") {
      const { samples } = await loadRide(raw, gunzip);
      route = routeFromSamples(samples, label);
    } else {
      const g = parseGpx(new TextDecoder().decode(raw));
      route = buildRoute(g.points, g.name || label);
    }
    if (route.dist.length < 2) throw new Error("no track points");
    state.route = route;
    msg($("routeMsg"), `${route.name || label}: ${(route.length / 1000).toFixed(1)} km, +${Math.round(route.climb)} m`, "ok");
    drawRouteBase();
    run();
  } catch (e) {
    msg($("routeMsg"), `Could not load route: ${e.message}`, "err");
  }
}

// ---------- run: compile, virtual ride, engine ----------
function run() {
  const r = compileYaml(editors.rider.text), p = compileYaml(editors.plan.text);
  const errs = [...r.errors.map((e) => `rider.yaml: ${e}`), ...p.errors.map((e) => `current.yaml: ${e}`)];
  if (errs.length) { msg($("planMsg"), errs.map((e) => "✗ " + e).join("\n"), "err"); return; }
  $("compiled").textContent = `# rider.txt (${r.text.length} bytes)\n${r.text}\n# current.txt (${p.text.length} bytes)\n${p.text}`;
  const plan = mergePlans(parseDP1(r.text).plan, parseDP1(p.text).plan);
  state.plan = plan;
  const anchorNote = plan.anchor === "time" ? " · events by time (estimated position)" : "";
  msg($("planMsg"), `✓ ${plan.name}: ${Object.keys(plan.rules).join(", ")}${anchorNote}`, "ok");
  if (!state.route) return;
  state.samples = virtualRide(state.route, plan);
  state.result = runPlan(plan, state.samples, { autoAckS: 60 });
  renderStats();
  renderOverlays();
}

/** Distance for a position: metres as-is, or seconds of moving time via the virtual ride. */
function distOf(at, time) {
  if (!time) return at;
  const s = state.samples[Math.min(state.samples.length - 1, Math.max(0, Math.round(at) - 1))];
  return s ? s.dist : 0;
}

/** Index into the virtual ride at distance d. */
function tickAt(d) {
  const s = state.samples;
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m].dist <= d) lo = m; else hi = m; }
  return lo;
}

function kindAt(d) {
  const f = state.result.frames[tickAt(d)];
  if (gradeAt(state.route, d) <= -3) return "down";
  return f?.terrain?.kind ?? "flat";
}

function renderStats() {
  const s = state.result.stats, route = state.route, plan = state.plan;
  const byKind = {};
  for (const f of state.result.frames) { const k = f.terrain?.kind ?? "flat"; byKind[k] = (byKind[k] || 0) + 1; }
  const ceil = plan.rules.ceil || {};
  const rows = [
    ["Distance", `${(route.length / 1000).toFixed(1)} km`], ["Climbing", `${Math.round(route.climb)} m`],
    ["Moving time", fmtClock(s.seconds)], ["Avg speed", `${(route.length / s.seconds * 3.6).toFixed(1)} km/h`],
    ["AP / NP", `${Math.round(s.rideAP)} / ${Math.round(s.rideNP)} W`], ["Work", `${Math.round(s.kj)} kJ`],
    ["Fuel prompts", `${s.fuelPrompts} · ${s.carbsG} g`], ["Drink prompts", s.drinkPrompts],
    ...["flat", "climb", "long", "pitch"].filter((k) => byKind[k]).map((k) => [`${TERRAIN_LABEL[k]}${ceil[k] ? ` ≤${ceil[k]}` : ""}`, fmtClock(byKind[k])]),
    ["Gear-limited", fmtClock(state.result.frames.filter((f) => f.gearLimited).length)],
  ];
  $("stats").innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
}

// ---------- map ----------
const map = L.map("map", { zoomControl: true });
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap contributors" }).addTo(map);
const hoverMarker = L.circleMarker([0, 0], { radius: 6, color: "#1d6fd1", weight: 2, fillColor: "#fff", fillOpacity: 1 });

function drawRouteBase() {
  const r = state.route;
  const latlngs = r.lat.map((la, i) => [la, r.lon[i]]);
  map.fitBounds(L.latLngBounds(latlngs).pad(0.05));
}

function renderOverlays() {
  const r = state.route;
  if (state.layers) state.layers.remove();
  state.layers = L.layerGroup().addTo(map);
  // Route, coloured in runs of the same terrain class.
  let run = null;
  const flush = () => { if (run && run.pts.length > 1) L.polyline(run.pts, { color: TERRAIN_COL[run.kind] === TERRAIN_COL.flat ? "#6f8db0" : TERRAIN_COL[run.kind], weight: 5, opacity: 0.9 }).addTo(state.layers); };
  for (let i = 0; i < r.dist.length; i++) {
    const k = kindAt(r.dist[i]), pt = [r.lat[i], r.lon[i]];
    if (!run || run.kind !== k) { flush(); run = { kind: k, pts: run ? [run.pts[run.pts.length - 1], pt] : [pt] }; }
    else run.pts.push(pt);
  }
  flush();
  // Clicking the route adds an event at the nearest point.
  const hit = L.polyline(r.lat.map((la, i) => [la, r.lon[i]]), { weight: 18, opacity: 0 }).addTo(state.layers);
  hit.on("click", (e) => openAdd(nearestDist(e.latlng)));
  hit.on("mousemove", (e) => setHover(nearestDist(e.latlng)));
  // Start / finish.
  L.circleMarker([r.lat[0], r.lon[0]], { radius: 6, color: "#1f8a4c", fillOpacity: 1 }).bindTooltip("Start").addTo(state.layers);
  L.circleMarker([r.lat.at(-1), r.lon.at(-1)], { radius: 6, color: "#111", fillOpacity: 1 }).bindTooltip("Finish").addTo(state.layers);
  // Plan events as labelled pins.
  const events = state.plan.events.map((e) => ({ d: distOf(e.at, e.unit === "t"), type: EVENT_TYPE[e.type], text: e.text, time: e.unit === "t" }));
  const bands = state.plan.bands.filter((b) => b.flag !== "f").map((b) => ({
    d0: distOf(b.from, state.plan.anchor === "time"), d1: distOf(b.to, state.plan.anchor === "time"), lo: b.lo, hi: b.hi, label: b.label,
  }));
  for (const b of bands) {
    const i0 = indexAt(r, b.d0), i1 = indexAt(r, b.d1);
    L.polyline(r.lat.slice(i0, i1 + 2).map((la, k) => [la, r.lon[i0 + k]]), { color: "#7b3fbf", weight: 12, opacity: 0.3 })
      .bindTooltip(`${b.label ? b.label + " · " : ""}${b.lo}–${b.hi} W · km ${(b.d0 / 1000).toFixed(1)}–${(b.d1 / 1000).toFixed(1)}`).addTo(state.layers);
  }
  for (const e of events) {
    const p = pointAt(r, e.d);
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: `<span class="pin">${EVENT_ICON[e.type] || ""} ${escapeHtml(e.text)}</span>`, iconAnchor: [0, 10] }) })
      .bindTooltip(`${(e.d / 1000).toFixed(1)} km${e.time ? " (by time, estimated)" : ""} · ${e.type}`).addTo(state.layers);
  }
  // Projected prompts as small dots.
  const prompts = state.result.alerts.filter((a) => ["fuel", "drink", "ceil", "htfu", "bandhi", "bandlo"].includes(a.kind)).map((a) => ({ d: state.samples[a.t - 1].dist, kind: a.kind, a }));
  for (const p of prompts.filter((x) => x.kind === "fuel" || x.kind === "drink")) {
    const pt = pointAt(r, p.d);
    L.circleMarker([pt.lat, pt.lon], { radius: 4, color: p.kind === "fuel" ? "#e08a00" : "#1d6fd1", fillOpacity: 1, weight: 1 })
      .bindTooltip(`${(p.d / 1000).toFixed(1)} km · ${fmtClock(p.a.t)} · ${p.a.title}`).addTo(state.layers);
  }
  hoverMarker.addTo(state.layers);
  // Profile.
  const w = Math.max(500, $("profileWrap").clientWidth - 30);
  state.profile = buildProfile($("profile"), w, 230, { route: r, kindAt, events, prompts, bands });
  state.profile.paint(state.hoverD);
  $("legend").innerHTML = ["flat", "climb", "long", "pitch", "down"].map((k) => `<span><i style="background:${TERRAIN_COL[k]}"></i>${TERRAIN_LABEL[k]}</span>`).join("") +
    `<span><i style="background:rgba(123,63,191,.35)"></i>power band</span><span><i style="background:#7b3fbf"></i>event</span><span><i style="background:#e08a00"></i>fuel prompt</span><span><i style="background:#1d6fd1"></i>drink prompt</span><span><i style="background:#d62828"></i>ceiling / HTFU alert</span>`;
}

function nearestDist(latlng) {
  const r = state.route;
  let best = 0, bd = Infinity;
  for (let i = 0; i < r.lat.length; i++) {
    const dy = r.lat[i] - latlng.lat, dx = (r.lon[i] - latlng.lng) * Math.cos((latlng.lat * Math.PI) / 180);
    const dd = dx * dx + dy * dy;
    if (dd < bd) { bd = dd; best = i; }
  }
  return r.dist[best];
}

function escapeHtml(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }

// ---------- hover ----------
function setHover(d) {
  if (!state.route || !state.result) return;
  state.hoverD = d;
  const p = pointAt(state.route, d);
  hoverMarker.setLatLng([p.lat, p.lon]);
  state.profile?.paint(d);
}

function tipText(d) {
  const f = state.result.frames[tickAt(d)];
  const g = gradeAt(state.route, d);
  const k = kindAt(d);
  const b = f?.band;
  const parts = [`${(d / 1000).toFixed(1)} km · ${Math.round(pointAt(state.route, d).alt)} m · ${g.toFixed(1)}%`, `${TERRAIN_LABEL[k]}${f?.terrain && k !== "down" ? ` · ceiling ${f.terrain.w} W` : ""}`];
  if (b) parts.push(`band ${b.label ? b.label + " " : ""}${b.lo}–${b.hi} W`);
  if (f) parts.push(`~${fmtClock(f.t)} in · ${f.power} W${f.gearLimited ? " · lowest gear" : ""}`);
  return parts.join("<br>");
}

let drag = null; // {d0, d1} while the mouse is down on the profile
const profD = (e) => state.profile.distAt(e.clientX - $("profile").getBoundingClientRect().left);

$("profile").addEventListener("mousedown", (e) => { if (state.profile) { drag = { d0: profD(e), d1: profD(e) }; e.preventDefault(); } });
window.addEventListener("mouseup", (e) => {
  if (!drag) return;
  const { d0, d1 } = drag;
  drag = null;
  state.profile.paint(state.hoverD);
  if (Math.abs(d1 - d0) >= 200) openBand(Math.min(d0, d1), Math.max(d0, d1));
  else if (e.target === $("profile")) openAdd(d0);
});
$("profile").addEventListener("mousemove", (e) => {
  if (!state.profile) return;
  const d = profD(e);
  if (drag) drag.d1 = d;
  setHover(d);
  if (drag) state.profile.paint(d, [drag.d0, drag.d1]);
  const tip = $("tip");
  tip.innerHTML = drag ? `${(Math.min(drag.d0, d) / 1000).toFixed(1)}–${(Math.max(drag.d0, d) / 1000).toFixed(1)} km · release to add a power band` : tipText(d);
  tip.style.display = "block";
  const x = e.clientX - $("profileWrap").getBoundingClientRect().left;
  tip.style.left = Math.min(x + 12, $("profileWrap").clientWidth - tip.offsetWidth - 8) + "px";
  tip.style.top = "6px";
});
$("profile").addEventListener("mouseleave", () => { $("tip").style.display = "none"; });

// ---------- add band ----------
function openBand(d0, d1) {
  const r = state.route;
  const a0 = pointAt(r, d0).alt, a1 = pointAt(r, d1).alt;
  const grade = ((a1 - a0) / (d1 - d0)) * 100;
  const f0 = state.result.frames[tickAt(d0)], f1 = state.result.frames[tickAt(d1)];
  const ceil = state.plan.rules.ceil || {};
  const climb = grade >= 2;
  const top = climb ? ceil.climb ?? 160 : ceil.flat ?? 145;
  $("bandFrom").value = (d0 / 1000).toFixed(1);
  $("bandTo").value = (d1 / 1000).toFixed(1);
  $("bandLow").value = top - 10;
  $("bandHigh").value = top;
  $("bandType").value = climb ? "climb" : "steady";
  $("bandLabel").value = "";
  $("bandInfo").textContent = `${((d1 - d0) / 1000).toFixed(1)} km at ${grade.toFixed(1)}% avg, ~${Math.max(1, Math.round((f1.t - f0.t) / 60))} min. Ceiling there: ${top} W.`;
  $("bandDlg").showModal();
  $("bandLabel").focus();
}

$("bandDlg").addEventListener("close", () => {
  if ($("bandDlg").returnValue !== "ok") return;
  const from = Number($("bandFrom").value), to = Number($("bandTo").value);
  const lo = Number($("bandLow").value), hi = Number($("bandHigh").value);
  if (!(to > from) || !(hi >= lo)) return;
  const label = $("bandLabel").value.trim();
  const item = `{ from_km: ${from}, to_km: ${to}, low: ${lo}, high: ${hi}, type: ${$("bandType").value}${label ? `, label: ${JSON.stringify(label)}` : ""} }`;
  let text = insertListItem(editors.plan.text, "bands", item);
  // Placed bands are by distance along the course: switch a time plan over (events keep their own positions).
  if (/^anchor:\s*time\b/m.test(text)) text = text.replace(/^anchor:\s*time\b.*$/m, "anchor: course   # bands are placed along the route");
  else if (!/^anchor:/m.test(text)) text = text.replace(/^(name:.*)$/m, "$1\nanchor: course");
  editors.plan.text = text;
  selectTab("plan");
  save();
  run();
});

// ---------- add event ----------
let addD = 0;
function openAdd(d) {
  addD = d;
  $("addKm").value = (d / 1000).toFixed(1);
  const f = state.result.frames[tickAt(d)];
  $("addWhen").textContent = f ? `~${fmtClock(f.t)} into the ride` : "";
  $("addText").value = "";
  $("addDlg").showModal();
  $("addText").focus();
}

$("addDlg").addEventListener("close", () => {
  if ($("addDlg").returnValue !== "ok") return;
  const text = $("addText").value.trim();
  if (!text) return;
  const d = Number($("addKm").value) * 1000;
  const type = $("addType").value;
  // A place on the route: always by distance, whatever the plan's anchor.
  editors.plan.text = insertListItem(editors.plan.text, "events", `{ at_km: ${(d / 1000).toFixed(1)}, type: ${type}, text: ${JSON.stringify(text)} }`);
  selectTab("plan");
  save();
  run();
});

/** Append "  - <item>" to a top-level list (events, bands), keeping everything else (comments included) as it is. */
function insertListItem(text, key, item) {
  const lines = text.replace(/\s+$/, "").split("\n");
  const i = lines.findIndex((l) => new RegExp(`^${key}:\\s*(\\[\\s*\\])?\\s*(#.*)?$`).test(l));
  if (i < 0) return lines.join("\n") + `\n${key}:\n  - ${item}\n`;
  lines[i] = `${key}:`;
  let j = i + 1;
  while (j < lines.length && (/^\s/.test(lines[j]) || lines[j].startsWith("-") || lines[j].trim() === "")) j++;
  while (j > i + 1 && lines[j - 1].trim() === "") j--;
  lines.splice(j, 0, `  - ${item}`);
  return lines.join("\n") + "\n";
}

// ---------- downloads ----------
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/yaml" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
$("dlPlan").addEventListener("click", () => download("current.yaml", editors.plan.text));
$("dlRider").addEventListener("click", () => download("rider.yaml", editors.rider.text));

// ---------- wiring ----------
$("tabRider").addEventListener("click", () => selectTab("rider"));
$("tabPlan").addEventListener("click", () => selectTab("plan"));
$("planFetch").addEventListener("click", () => loadPlanCode($("planCode").value.trim(), { preferLocal: false }));
$("routeSelect").addEventListener("change", async (e) => {
  const res = await fetch(e.target.value);
  loadRouteBytes(new Uint8Array(await res.arrayBuffer()), e.target.selectedOptions[0].textContent);
});
$("routeFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (f) loadRouteBytes(new Uint8Array(await f.arrayBuffer()), f.name.replace(/\.(gpx|fit|gz)+$/i, ""));
});
let rt = null;
window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => state.result && renderOverlays(), 150); });

await loadPlanCode($("planCode").value.trim());
$("routeSelect").dispatchEvent(new Event("change"));
