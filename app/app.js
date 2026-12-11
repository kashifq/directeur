// Directeur: one app, two modes over the same plan, engine and Edge screen.
//  Route plan:    a virtual ride over a route (GPX/FIT) - where ceilings, bands, events and prompts will land.
//  Replay a ride: a ride you've done (FIT) - what the field would have told you.
import { parseDP1, mergePlans } from "../engine/dp1.js";
import { compileYaml, jsonSchema } from "../engine/source.js";
import { runPlan } from "../engine/engine.js";
import { loadRide, isGzip } from "../engine/ride.js";
import { parseGpx, buildRoute, routeFromSamples, virtualRide, pointAt, gradeAt, indexAt, bandFeasibility, describeFeasibility, feasWarn } from "../engine/route.js";
import jsyaml from "js-yaml";
import { createYamlEditor } from "./editor.js";
import { loadPlans, savePlans, forgetLocal, localChanges, onOtherTabChange } from "./plans.js";
import { drawScreen, SCREEN_W, SCREEN_H } from "./screen.js";
import { buildTimeline, setupCanvas } from "./timeline.js";
import { buildProfile, TERRAIN_COL, TERRAIN_LABEL } from "./profile.js";

const $ = (id) => document.getElementById(id);
const POPUP_S = 8;
const EVENT_TYPE = { T: "note", E: "eat", D: "drink", C: "control", W: "water", X: "caution" };
const EVENT_ICON = { note: "✎", eat: "🍌", drink: "💧", control: "⏱", water: "🚰", caution: "⚠️" };
const KIND_COLOR = { fuel: "#e08a00", ate: "#1f8a4c", drink: "#1d6fd1", htfu: "#d62828", vispike: "#d62828", ceil: "#d62828", capw: "#d62828", caphr: "#d62828", bandhi: "#d62828", bandlo: "#1d6fd1", band: "#7b3fbf", event: "#7b3fbf" };

const fmtClock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const fmtHM = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`;
const msg = (el, text, cls) => { el.textContent = text; el.className = "msg " + (cls || ""); };
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Per mode: the 1 Hz samples the engine ran on, its result, and the cursor (index into frames).
const state = {
  mode: "route",
  plan: null,
  route: null,                                   // route mode input
  ride: null,                                    // replay mode input {samples, session, label}
  run: { route: null, replay: null },            // {samples, result}
  idx: { route: 0, replay: 0 },
  playing: false,
};
const cur = () => state.run[state.mode];

// ---------- plan: editors, shared with other tabs ----------
const schema = jsonSchema();
const editors = {};
let loading = false;
for (const [key, el] of [["rider", "edRider"], ["plan", "edPlan"]])
  editors[key] = createYamlEditor($(el), { doc: "", schema, compile: compileYaml, onChange: () => { save(); runSoon(); } });

function selectTab(which) {
  $("tabRider").setAttribute("aria-selected", which === "rider");
  $("tabPlan").setAttribute("aria-selected", which === "plan");
  $("edRider").hidden = which !== "rider";
  $("edPlan").hidden = which !== "plan";
}

const code = () => $("planCode").value.trim();
let published = null; // the repo's text as last loaded, when it was loaded from the repo
function save() {
  if (loading) return;
  // Unchanged from what was just loaded from the repo: nothing to keep.
  if (published && editors.rider.text === published.rider && editors.plan.text === published.plan) { forgetLocal(code()); $("localNote").hidden = true; return; }
  savePlans(code(), editors.rider.text, editors.plan.text);
  $("localNote").hidden = false;
}

async function loadPlanCode({ fromRepo = false } = {}) {
  try {
    const { rider, plan, local } = await loadPlans(code(), { fromRepo });
    published = local ? null : { rider, plan };
    loading = true;
    editors.rider.text = rider;
    editors.plan.text = plan;
    loading = false;
    $("localNote").hidden = !local;
    runAll();
  } catch (e) {
    msg($("planMsg"), `Could not load "${code()}": ${e.message}`, "err");
  }
}

let resetT = null;
onOtherTabChange(code, (which, text) => {
  if (text == null) { clearTimeout(resetT); resetT = setTimeout(() => loadPlanCode({ fromRepo: true }), 50); return; } // reset in another tab
  if (editors[which].text === text) return;
  loading = true;
  editors[which].text = text;
  loading = false;
  $("localNote").hidden = false;
  runAll();
});

// ---------- run the engine for both modes ----------
// Typing: re-run once you pause (both simulations take a moment on long rides).
let runT = null;
function runSoon() { clearTimeout(runT); runT = setTimeout(runAll, 350); }
function runAll() {
  const r = compileYaml(editors.rider.text), p = compileYaml(editors.plan.text);
  const errs = [...r.errors.map((e) => `rider.yaml: ${e}`), ...p.errors.map((e) => `current.yaml: ${e}`)];
  if (errs.length) { msg($("planMsg"), errs.map((e) => "✗ " + e).join("\n"), "err"); return; }
  $("compiled").textContent = `# rider.txt (${r.text.length} bytes)\n${r.text}\n# current.txt (${p.text.length} bytes)\n${p.text}`;
  const rp = parseDP1(r.text), pp = parseDP1(p.text);
  const warns = [...rp.warnings, ...pp.warnings];
  state.plan = mergePlans(rp.plan, pp.plan);
  state.planMsg = [warns.length ? warns.join("\n") : `✓ ${state.plan.name}: ${Object.keys(state.plan.rules).join(", ")}${state.plan.bands.some((b) => b.flag !== "f") ? ", bands" : ""}${state.plan.events.length ? `, ${state.plan.events.length} events` : ""}`, warns.length ? "warn" : "ok"];
  msg($("planMsg"), ...state.planMsg);

  if (state.route) {
    const samples = virtualRide(state.route, state.plan);
    state.run.route = { samples, result: runPlan(state.plan, samples, { autoAckS: 60 }) };
  }
  if (state.ride) {
    const ack = $("autoAck").value;
    state.run.replay = { samples: state.ride.samples, result: runPlan(state.plan, state.ride.samples, { autoAckS: ack === "" ? null : Number(ack) }) };
  }
  render();
}

// ---------- rendering ----------
function render() {
  const c = cur();
  $("routeView").hidden = state.mode !== "route";
  $("replayView").hidden = state.mode !== "replay";
  $("statsTitle").textContent = state.mode === "route" ? "Estimate" : "Replay";
  $("alertsTitle").textContent = state.mode === "route" ? "Alerts the field will raise (estimated)" : "Alerts the field would have raised";
  if (!c) { $("stats").innerHTML = ""; $("alerts").innerHTML = ""; drawScreen(screenCtx, null, null, null); return; }
  state.idx[state.mode] = Math.min(state.idx[state.mode], c.result.frames.length - 1);
  $("scrub").max = c.result.frames.length - 1;
  renderStats();
  renderAlerts();
  if (state.mode === "route") renderRoute(); else renderTimeline();
  show(state.idx[state.mode]);
}

function renderStats() {
  const { result, samples } = cur(), s = result.stats, plan = state.plan;
  const r = (v, d = 0) => (v == null ? "–" : Number(v).toFixed(d));
  const dist = samples.at(-1)?.dist ?? 0;
  const rows = [
    ["Moving time", fmtHM(s.seconds)], ["Distance", `${(dist / 1000).toFixed(1)} km`],
  ];
  if (state.mode === "route") rows.push(["Climbing", `${Math.round(state.route.climb)} m`], ["Avg speed", `${(dist / s.seconds * 3.6).toFixed(1)} km/h`]);
  rows.push(
    ["AP / NP", `${r(s.rideAP)} / ${r(s.rideNP)} W`], ["Work", `${r(s.kj)} kJ`],
    ["VI (actionable)", r(s.rideVI, 2)],
  );
  if (state.mode === "replay") rows.push(["VI (TrainingPeaks)", r(s.tpVI, 2)]);
  rows.push(
    ["Ceiling alerts", s.ceilAlerts], ["Band alerts", s.bandAlerts], ["HTFU nudges", s.htfu],
    ["Fuel prompts", `${s.fuelPrompts} · ${s.carbsG} g · ${r(s.carbsG / (s.seconds / 3600))} g/h`],
    ...(s.carriedG != null ? [["Carbs carried / left", `${s.carriedG} g / ${s.leftG} g`]] : []),
    ...(s.outOfCarbsAt ? [["Out of carbs at", `${fmtHM(s.outOfCarbsAt)} · ${(samples[s.outOfCarbsAt - 1].dist / 1000).toFixed(1)} km`]] : []),
    ...(s.drinkPrompts ? [["Drink prompts", s.drinkPrompts]] : []),
    ["Gear-limited", fmtHM(result.frames.filter((f) => f.gearLimited).length)],
  );
  if (state.mode === "route") {
    const byKind = {};
    for (const f of result.frames) { const k = f.terrain?.kind ?? "flat"; byKind[k] = (byKind[k] || 0) + 1; }
    const ceil = plan.rules.ceil || {};
    for (const k of ["flat", "climb", "long", "pitch"]) if (byKind[k]) rows.push([`${TERRAIN_LABEL[k]}${ceil[k] ? ` ≤${ceil[k]}` : ""}`, fmtHM(byKind[k])]);
  } else {
    rows.push(["Eaten (LAP)", `${s.fuelEaten}${s.avgFuelDelayS != null ? ` · ${r(s.avgFuelDelayS / 60, 1)} min late` : ""}`]);
    if (state.ride.session?.np) rows.push(["Garmin NP / AP", `${state.ride.session.np} / ${state.ride.session.ap}`]);
  }
  $("stats").innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
}

function renderAlerts() {
  const { result, samples } = cur();
  const tb = $("alerts");
  tb.innerHTML = "";
  lastNear = null;
  for (const a of result.alerts) {
    const tr = document.createElement("tr");
    tr.dataset.t = a.t;
    tr.innerHTML = `<td class="t">${fmtHM(a.t)}</td><td class="km">${(samples[a.t - 1].dist / 1000).toFixed(1)} km</td><td class="k"><span class="dot" style="background:${KIND_COLOR[a.kind] || "#999"}"></span></td><td><b class="title"></b> <span class="text"></span></td>`;
    tr.querySelector(".title").textContent = a.title;
    tr.querySelector(".text").textContent = a.text;
    tr.addEventListener("click", () => { stop(); show(a.t - 1); });
    tb.appendChild(tr);
  }
}

// ----- Edge screen and cursor (shared) -----
const screenCtx = setupCanvas($("screen"), SCREEN_W, SCREEN_H);
let lastNear = null;

// Only alerts you act on or acknowledge pop up; corrections (over/under, ceilings, VI, HTFU) are the top block's colour
// and, on the Edge, a tone. Keep in step with POPUP_KINDS in ciq/source/View.mc.
const POPUP_KINDS = new Set(["band", "fuel", "ate", "event", "caution", "drink"]);
function popupAt(alerts, t) {
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i];
    if (!POPUP_KINDS.has(a.kind)) continue;
    if (a.t <= t && t - a.t < POPUP_S) return a;
    if (a.t < t - POPUP_S) break;
  }
  return null;
}

function show(idx) {
  const c = cur();
  if (!c) return;
  idx = Math.max(0, Math.min(c.result.frames.length - 1, idx));
  state.idx[state.mode] = idx;
  const fr = c.result.frames[idx], d = c.samples[idx].dist;
  $("scrub").value = idx;
  $("clock").textContent = `${fmtClock(fr.t)} · ${(d / 1000).toFixed(1)} km`;
  drawScreen(screenCtx, fr, state.plan, popupAt(c.result.alerts, fr.t));
  if (state.mode === "route") { routeUi.profile?.paint(d, routeUi.drag ? [routeUi.drag.d0, routeUi.drag.d1] : null); const p = pointAt(state.route, d); routeUi.marker.setLatLng([p.lat, p.lon]); }
  else replayUi.timeline?.paint(idx);
  const rows = $("alerts").children;
  let near = null;
  for (const r of rows) { if (Number(r.dataset.t) <= fr.t) near = r; else break; }
  if (near !== lastNear) { lastNear?.classList.remove("near"); near?.classList.add("near"); lastNear = near; }
}

// ---------- route mode ----------
const map = L.map("map");
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap contributors" }).addTo(map);
const routeUi = { layers: null, profile: null, marker: L.circleMarker([0, 0], { radius: 6, color: "#1d6fd1", weight: 2, fillColor: "#fff", fillOpacity: 1 }), drag: null, fitted: null };

const UNIT = { w: "W", hr: "bpm", pcp: "% FTP" };
/** A band's range in watts, for the terrain check: % FTP converts, heart rate can't. */
function bandWatts(b) {
  if (b.metric === "hr") return null;
  if (b.metric === "pcp") { const ftp = state.plan.params.ftp ?? state.plan.params.cp; return ftp ? { lo: Math.round((b.lo * ftp) / 100), hi: Math.round((b.hi * ftp) / 100) } : null; }
  return { lo: b.lo, hi: b.hi };
}

/** Index into the route-mode virtual ride at distance d. */
function tickAt(d) {
  const s = state.run.route.samples;
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m].dist <= d) lo = m; else hi = m; }
  return lo;
}
const distOfTime = (t) => state.run.route.samples[Math.min(state.run.route.samples.length - 1, Math.max(0, Math.round(t) - 1))].dist;
function kindAt(d) {
  if (gradeAt(state.route, d) <= (state.plan.rules.vi?.desc ?? -2)) return "down";
  return state.run.route.result.frames[tickAt(d)]?.terrain?.kind ?? "flat";
}

function renderRoute() {
  const r = state.route;
  if (routeUi.fitted !== r) { map.invalidateSize(); map.fitBounds(L.latLngBounds(r.lat.map((la, i) => [la, r.lon[i]])).pad(0.05)); routeUi.fitted = r; }
  if (routeUi.layers) routeUi.layers.remove();
  routeUi.layers = L.layerGroup().addTo(map);
  // Route in runs of the same terrain class.
  let run = null;
  const flush = () => { if (run && run.pts.length > 1) L.polyline(run.pts, { color: run.kind === "flat" ? "#6f8db0" : TERRAIN_COL[run.kind], weight: 5, opacity: 0.9 }).addTo(routeUi.layers); };
  for (let i = 0; i < r.dist.length; i++) {
    const k = kindAt(r.dist[i]), pt = [r.lat[i], r.lon[i]];
    if (!run || run.kind !== k) { flush(); run = { kind: k, pts: run ? [run.pts[run.pts.length - 1], pt] : [pt] }; }
    else run.pts.push(pt);
  }
  flush();
  const hit = L.polyline(r.lat.map((la, i) => [la, r.lon[i]]), { weight: 18, opacity: 0 }).addTo(routeUi.layers);
  hit.on("click", (e) => openAdd(nearestDist(e.latlng)));
  hit.on("mousemove", (e) => { stop(); show(tickAt(nearestDist(e.latlng))); });
  L.circleMarker([r.lat[0], r.lon[0]], { radius: 6, color: "#1f8a4c", fillOpacity: 1 }).bindTooltip("Start").addTo(routeUi.layers);
  L.circleMarker([r.lat.at(-1), r.lon.at(-1)], { radius: 6, color: "#111", fillOpacity: 1 }).bindTooltip("Finish").addTo(routeUi.layers);

  const plan = state.plan, { result, samples } = state.run.route;
  const byTime = plan.anchor === "time";
  const bands = plan.bands.filter((b) => b.flag !== "f").map((b) => ({
    d0: byTime ? distOfTime(b.from) : b.from, d1: byTime ? distOfTime(b.to) : b.to, lo: b.lo, hi: b.hi, label: b.label, metric: b.metric,
  }));
  for (const b of bands) {
    const w = bandWatts(b);
    if (w && b.d1 > b.d0) { b.feas = bandFeasibility(r, plan, { ...b, ...w }); b.note = describeFeasibility(b.feas, w); }
  }
  const bad = bands.filter((b) => feasWarn(b.feas));
  // Fuel check: what's carried against what this ride needs at the target rate. Reports only.
  const st = result.stats, fc = plan.rules.fuel;
  let fuelNote = "";
  if (st.carriedG != null && fc) {
    const need = Math.round(fc.kj ? (fc.g / fc.kj) * st.kj : (fc.g / (fc.s ?? 3600)) * st.seconds);
    fuelNote = st.outOfCarbsAt
      ? `\n⚠ fuel: this ride needs ~${need} g at your target; you're carrying ${st.carriedG} g. You'd run out at ~km ${(samples[st.outOfCarbsAt - 1].dist / 1000).toFixed(0)} (${fmtHM(st.outOfCarbsAt)} in).`
      : `\n✓ fuel: this ride needs ~${need} g at your target; you're carrying ${st.carriedG} g.`;
  }
  const warn = bad.length || st.outOfCarbsAt;
  msg($("planMsg"), state.planMsg[0] + bad.map((b) => `\n⚠ band km ${(b.d0 / 1000).toFixed(1)}–${(b.d1 / 1000).toFixed(1)}${b.label ? ` (${b.label})` : ""}: ${b.note}`).join("") + fuelNote, warn ? "warn" : state.planMsg[1]);
  for (const b of bands) {
    const i0 = indexAt(r, b.d0), i1 = indexAt(r, b.d1);
    L.polyline(r.lat.slice(i0, i1 + 2).map((la, k) => [la, r.lon[i0 + k]]), { color: b.feas?.verdict === "no" ? "#d62828" : feasWarn(b.feas) ? "#e08a00" : "#7b3fbf", weight: 12, opacity: 0.3 })
      .bindTooltip(`${b.label ? escapeHtml(b.label) + " · " : ""}${b.lo}–${b.hi} ${UNIT[b.metric] ?? "W"} · km ${(b.d0 / 1000).toFixed(1)}–${(b.d1 / 1000).toFixed(1)}${b.note ? "<br>" + escapeHtml(b.note) : ""}`).addTo(routeUi.layers);
  }
  const events = plan.events.map((e) => ({ d: e.unit === "t" ? distOfTime(e.at) : e.at, type: EVENT_TYPE[e.type], text: e.text, time: e.unit === "t" }));
  for (const e of events) {
    const p = pointAt(r, e.d);
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: `<span class="pin">${EVENT_ICON[e.type] || ""} ${escapeHtml(e.text)}</span>`, iconAnchor: [0, 10] }) })
      .bindTooltip(`${(e.d / 1000).toFixed(1)} km${e.time ? " (by time, estimated)" : ""} · ${e.type}`).addTo(routeUi.layers);
  }
  const prompts = result.alerts.filter((a) => ["fuel", "drink", "ceil", "htfu", "bandhi", "bandlo"].includes(a.kind)).map((a) => ({ d: samples[a.t - 1].dist, kind: a.kind, a }));
  for (const p of prompts.filter((x) => x.kind === "fuel" || x.kind === "drink")) {
    const pt = pointAt(r, p.d);
    L.circleMarker([pt.lat, pt.lon], { radius: 4, color: p.kind === "fuel" ? "#e08a00" : "#1d6fd1", fillOpacity: 1, weight: 1 })
      .bindTooltip(`${(p.d / 1000).toFixed(1)} km · ${fmtHM(p.a.t)} · ${escapeHtml(p.a.title)}`).addTo(routeUi.layers);
  }
  routeUi.marker.addTo(routeUi.layers);
  routeUi.bands = bands;
  const w = Math.max(500, $("profileWrap").clientWidth - 30);
  routeUi.profile = buildProfile($("profile"), w, 230, { route: r, kindAt, events, prompts, bands });
  $("profileLegend").innerHTML = ["flat", "climb", "long", "pitch", "down"].map((k) => `<span><i style="background:${TERRAIN_COL[k]}"></i>${TERRAIN_LABEL[k]}</span>`).join("") +
    `<span><i style="background:rgba(123,63,191,.35)"></i>power band</span><span><i style="background:#7b3fbf"></i>event</span><span><i style="background:#e08a00"></i>fuel</span><span><i style="background:#1d6fd1"></i>drink</span><span><i style="background:#d62828"></i>alert</span>`;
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

function tipText(d) {
  const f = state.run.route.result.frames[tickAt(d)];
  const k = kindAt(d);
  const parts = [`${(d / 1000).toFixed(1)} km · ${Math.round(pointAt(state.route, d).alt)} m · ${gradeAt(state.route, d).toFixed(1)}%`, `${TERRAIN_LABEL[k]}${f?.terrain && k !== "down" ? ` · ceiling ${f.terrain.w} W` : ""}`];
  if (f?.band) parts.push(`band ${f.band.label ? escapeHtml(f.band.label) + " " : ""}${f.band.lo}–${f.band.hi} ${UNIT[f.band.metric] ?? "W"}`);
  const hb = routeUi.bands?.find((b) => d >= b.d0 && d < b.d1 && feasWarn(b.feas));
  if (hb && hb.feas.verdict !== "ok") parts.push(`<span style="color:#ffb3b3">⚠ ${hb.feas.verdict === "no" ? "too variable for this band" : "hard to hold this band"} (${Math.round(hb.feas.okShare * 100)}% holdable)</span>`);
  if (hb && hb.feas.above.length) parts.push(`<span style="color:#ffb3b3">⚠ band above your ${hb.feas.above.map((a) => `${a.kind} ceiling (${a.w} W)`).join(" and ")}</span>`);
  if (f) parts.push(`~${fmtHM(f.t)} in · ${f.power} W${f.gearLimited ? " · lowest gear" : ""}`);
  return parts.join("<br>");
}

function showTip(e, html) {
  const tip = $("tip");
  tip.innerHTML = html;
  tip.style.display = "block";
  tip.style.left = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8) + "px";
  tip.style.top = e.clientY + 14 + window.scrollY + "px";
}

const profD = (e) => routeUi.profile.distAt(e.clientX - $("profile").getBoundingClientRect().left);
$("profile").addEventListener("mousedown", (e) => { if (routeUi.profile) { stop(); routeUi.drag = { d0: profD(e), d1: profD(e) }; e.preventDefault(); } });
window.addEventListener("mouseup", (e) => {
  if (!routeUi.drag) return;
  const { d0, d1 } = routeUi.drag;
  routeUi.drag = null;
  show(state.idx.route);
  if (Math.abs(d1 - d0) >= 200) openBand(Math.min(d0, d1), Math.max(d0, d1));
  else if (e.target === $("profile")) openAdd(d0);
});
$("profile").addEventListener("mousemove", (e) => {
  if (!routeUi.profile || !state.run.route) return;
  const d = profD(e);
  if (routeUi.drag) routeUi.drag.d1 = d;
  else stop();
  show(tickAt(d));
  showTip(e, routeUi.drag ? `${(Math.min(routeUi.drag.d0, d) / 1000).toFixed(1)}–${(Math.max(routeUi.drag.d0, d) / 1000).toFixed(1)} km · release to add a power band` : tipText(d));
});
$("profile").addEventListener("mouseleave", () => { $("tip").style.display = "none"; });

// Add event (a place: always by km).
let addD = 0;
function openAdd(d) {
  addD = d;
  $("addKm").value = (d / 1000).toFixed(1);
  const f = state.run.route.result.frames[tickAt(d)];
  $("addWhen").textContent = f ? `~${fmtHM(f.t)} into the ride` : "";
  $("addText").value = "";
  $("addDlg").showModal();
  $("addText").focus();
}
$("addDlg").addEventListener("close", () => {
  if ($("addDlg").returnValue !== "ok") return;
  const text = $("addText").value.trim();
  if (!text) return;
  const t2 = insertListItem(editors.plan.text, "events", `{ at_km: ${Number($("addKm").value).toFixed(1)}, type: ${$("addType").value}, text: ${JSON.stringify(text)} }`);
  if (t2 == null) return;
  editors.plan.text = t2;
  selectTab("plan");
});

// Add band (placed along the route).
function openBand(d0, d1) {
  const r = state.route;
  const grade = ((pointAt(r, d1).alt - pointAt(r, d0).alt) / (d1 - d0)) * 100;
  const f0 = state.run.route.result.frames[tickAt(d0)], f1 = state.run.route.result.frames[tickAt(d1)];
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
  checkBand();
  $("bandDlg").showModal();
  $("bandLabel").focus();
}
function checkBand() {
  const b = { d0: Number($("bandFrom").value) * 1000, d1: Number($("bandTo").value) * 1000, lo: Number($("bandLow").value), hi: Number($("bandHigh").value) };
  const el = $("bandCheck");
  if (!(b.d1 > b.d0) || !(b.hi >= b.lo)) { el.textContent = ""; return; }
  const f = bandFeasibility(state.route, state.plan, b);
  el.textContent = (feasWarn(f) ? "⚠ " : "✓ ") + describeFeasibility(f, b);
  el.className = "msg " + (f.verdict === "no" ? "err" : feasWarn(f) ? "warn" : "ok");
}
for (const id of ["bandFrom", "bandTo", "bandLow", "bandHigh"]) $(id).addEventListener("input", checkBand);

$("bandDlg").addEventListener("close", () => {
  if ($("bandDlg").returnValue !== "ok") return;
  const from = Number($("bandFrom").value), to = Number($("bandTo").value);
  const lo = Number($("bandLow").value), hi = Number($("bandHigh").value);
  if (!(to > from) || !(hi >= lo)) return;
  const label = $("bandLabel").value.trim();
  const before = editors.plan.text;
  if (state.plan.anchor === "time" && state.plan.bands.some((b) => b.flag !== "f")) {
    msg($("planMsg"), "✗ This plan's bands are placed by time; a band placed along the route can't be added to it. Add it by hand with from_min/to_min, or remove the time bands first.", "err");
    return;
  }
  let text = insertListItem(before, "bands", `{ from_km: ${from}, to_km: ${to}, low: ${lo}, high: ${hi}, type: ${$("bandType").value}${label ? `, label: ${JSON.stringify(label)}` : ""} }`);
  // Placed bands are by distance along the course: switch a time plan over (events keep their own positions).
  if (text == null) return;
  const anchorRe = /^anchor:[ \t]*["']?time["']?([ \t].*)?$/m;
  if (anchorRe.test(text)) text = text.replace(anchorRe, "anchor: course   # bands are placed along the route");
  else if (!/^anchor:/m.test(text)) text = /^name:.*$/m.test(text) ? text.replace(/^(name:.*)$/m, "$1\nanchor: course") : `anchor: course\n${text}`;
  editors.plan.text = text;
  selectTab("plan");
});

/**
 * Add "- <item>" to a top-level block list (events, bands), keeping everything else (comments included).
 * Matches the existing items' indentation. Refuses (returns null, with a message) when the list is
 * written in flow style or the result wouldn't parse to the same document plus one item.
 */
function insertListItem(text, key, item) {
  const fail = (why) => { msg($("planMsg"), `✗ Couldn't add to ${key}: ${why}. Add it by hand: - ${item}`, "err"); return null; };
  let doc;
  try { doc = jsyaml.load(text) ?? {}; } catch { return fail("the YAML doesn't parse"); }
  const lines = text.replace(/\s+$/, "").split("\n");
  const i = lines.findIndex((l) => new RegExp(`^${key}:(\\s|$)`).test(l));
  let out;
  if (i < 0) out = lines.join("\n") + `\n${key}:\n  - ${item}\n`;
  else {
    const rest = lines[i].slice(key.length + 1).replace(/#.*$/, "").trim();
    if (rest && rest !== "[]") return fail("it's written in [flow, style]");
    lines[i] = `${key}:` + (lines[i].match(/\s#.*$/)?.[0] ?? "");
    let j = i + 1, indent = null;
    while (j < lines.length && (/^\s/.test(lines[j]) || lines[j].startsWith("-") || lines[j].trim() === "")) {
      if (indent == null) indent = lines[j].match(/^(\s*)- /)?.[1] ?? null;
      j++;
    }
    while (j > i + 1 && lines[j - 1].trim() === "") j--;
    lines.splice(j, 0, `${indent ?? "  "}- ${item}`);
    out = lines.join("\n") + "\n";
  }
  try {
    const after = jsyaml.load(out);
    if ((after?.[key]?.length ?? 0) !== (doc[key]?.length ?? 0) + 1) return fail("the list's layout is unusual");
  } catch { return fail("the result wouldn't parse"); }
  return out;
}

async function loadRouteBytes(bytes, label) {
  try {
    const raw = isGzip(bytes) ? await gunzip(bytes) : bytes;
    let route;
    if (raw.length > 12 && String.fromCharCode(...raw.slice(8, 12)) === ".FIT") route = routeFromSamples((await loadRide(raw, gunzip)).samples, label);
    else { const g = parseGpx(new TextDecoder().decode(raw)); route = buildRoute(g.points, g.name || label); }
    if (route.dist.length < 2) throw new Error("no track points");
    state.route = route;
    state.idx.route = 0;
    msg($("routeMsg"), `${route.name || label}: ${(route.length / 1000).toFixed(1)} km, +${Math.round(route.climb)} m`, "ok");
    runAll();
  } catch (e) {
    msg($("routeMsg"), `Could not load route: ${e.message}`, "err");
  }
}

// ---------- replay mode ----------
const replayUi = { timeline: null };
function renderTimeline() {
  const w = Math.max(400, $("timelineWrap").clientWidth - 30);
  replayUi.timeline = buildTimeline($("timeline"), w, 320, state.run.replay.samples, state.run.replay.result, state.plan.rules.vi?.max ?? 1.2);
}
// Click or drag anywhere on the timeline to move the cursor.
let scrubbing = false;
const timelineIdx = (e) => replayUi.timeline.toIdx(e.clientX - $("timeline").getBoundingClientRect().left);
$("timeline").addEventListener("mousedown", (e) => { if (!replayUi.timeline) return; scrubbing = true; stop(); show(timelineIdx(e)); e.preventDefault(); });
window.addEventListener("mousemove", (e) => { if (scrubbing) show(timelineIdx(e)); });
window.addEventListener("mouseup", () => { scrubbing = false; });

async function loadRideBytes(bytes, label) {
  try {
    const { samples, session } = await loadRide(bytes, gunzip);
    if (!samples || samples.length < 60) throw new Error("less than a minute of riding in it");
    state.ride = { samples, session, label };
    state.idx.replay = 0;
    msg($("rideMsg"), `${label}: ${fmtClock(samples.length)} moving, ${(samples.at(-1).dist / 1000).toFixed(1)} km`, "ok");
    runAll();
  } catch (e) {
    msg($("rideMsg"), `Could not load ride: ${e.message}`, "err");
  }
}

// ---------- playback (both modes) ----------
let raf = null, lastTs = null, carry = 0;
function step(ts) {
  if (!state.playing) return;
  if (lastTs != null) {
    carry += ((ts - lastTs) / 1000) * Number($("speed").value);
    const adv = Math.floor(carry);
    carry -= adv;
    const end = cur().result.frames.length - 1, next = Math.min(end, state.idx[state.mode] + adv);
    show(next);
    if (next >= end) { stop(); return; }
  }
  lastTs = ts;
  raf = requestAnimationFrame(step);
}
function play() { if (!cur()) return; state.playing = true; lastTs = null; carry = 0; $("play").textContent = "❚❚ Pause"; raf = requestAnimationFrame(step); }
function stop() { if (!state.playing) return; state.playing = false; if (raf) cancelAnimationFrame(raf); $("play").textContent = "▶ Play"; }

// ---------- mode switching ----------
function setMode(m) {
  stop();
  state.mode = m;
  $("modeRoute").setAttribute("aria-selected", m === "route");
  $("modeReplay").setAttribute("aria-selected", m === "replay");
  if (location.hash !== "#" + m) history.replaceState(null, "", "#" + m);
  render();
}

// ---------- downloads ----------
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/yaml" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- wiring ----------
$("modeRoute").addEventListener("click", () => setMode("route"));
$("modeReplay").addEventListener("click", () => setMode("replay"));
$("tabRider").addEventListener("click", () => selectTab("rider"));
$("tabPlan").addEventListener("click", () => selectTab("plan"));
// Load: the published plan for this code. Edits in this browser that differ from it are discarded, after asking.
async function loadFromRepo() {
  const c = code();
  if (!c) return;
  let changed;
  try { changed = await localChanges(c); } catch (e) { msg($("planMsg"), `Could not load "${c}": ${e.message}`, "err"); return; }
  if (changed.length && !confirm(`Loading "${c}" replaces your unpublished edits to ${changed.join(" and ")} in this browser.\n\nLoad anyway?`)) return;
  forgetLocal(c);
  loadPlanCode({ fromRepo: true });
}
$("planLoad").addEventListener("click", loadFromRepo);
$("planCode").addEventListener("keydown", (e) => { if (e.key === "Enter") loadFromRepo(); });
$("dlPlan").addEventListener("click", () => download("current.yaml", editors.plan.text));
$("dlRider").addEventListener("click", () => download("rider.yaml", editors.rider.text));
$("play").addEventListener("click", () => (state.playing ? stop() : play()));
$("scrub").addEventListener("input", (e) => { stop(); show(Number(e.target.value)); });
$("autoAck").addEventListener("change", runAll);
$("routeSelect").addEventListener("change", async (e) => loadRouteBytes(new Uint8Array(await (await fetch(e.target.value)).arrayBuffer()), e.target.selectedOptions[0].textContent));
$("routeFile").addEventListener("change", async (e) => { const f = e.target.files[0]; if (f) loadRouteBytes(new Uint8Array(await f.arrayBuffer()), f.name.replace(/\.(gpx|fit|gz)+$/i, "")); });
$("rideSelect").addEventListener("change", async (e) => loadRideBytes(new Uint8Array(await (await fetch(e.target.value)).arrayBuffer()), e.target.selectedOptions[0].textContent));
$("rideFile").addEventListener("change", async (e) => { const f = e.target.files[0]; if (f) loadRideBytes(new Uint8Array(await f.arrayBuffer()), f.name); });
window.addEventListener("keydown", (e) => {
  if (["TEXTAREA", "INPUT", "SELECT"].includes(e.target.tagName) || e.target.closest?.(".cm-editor")) return;
  if (e.key === " ") { e.preventDefault(); state.playing ? stop() : play(); }
  if (e.key === "ArrowRight") show(state.idx[state.mode] + (e.shiftKey ? 600 : 60));
  if (e.key === "ArrowLeft") show(state.idx[state.mode] - (e.shiftKey ? 600 : 60));
});
let rt = null;
window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(render, 150); });

// Start: plan, then both inputs (the sample route and the sample ride are the same ride).
state.mode = location.hash === "#replay" ? "replay" : "route";
setMode(state.mode);
drawScreen(screenCtx, null, null, null);
await loadPlanCode(); // on opening the page: your edits in this browser, if any
$("routeSelect").dispatchEvent(new Event("change"));
$("rideSelect").dispatchEvent(new Event("change"));
