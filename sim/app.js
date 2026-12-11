import { parseDP1 } from "../engine/dp1.js";
import { runPlan } from "../engine/engine.js";
import { loadRide } from "../engine/ride.js";
import { drawScreen, SCREEN_W, SCREEN_H } from "./screen.js";
import { buildTimeline, setupCanvas } from "./chart.js";

const $ = (id) => document.getElementById(id);
const POPUP_S = 8;

const state = { samples: null, session: null, plan: null, result: null, idx: 0, timeline: null, playing: false };

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const fmtClock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const msg = (el, text, cls) => { el.textContent = text; el.className = "msg " + (cls || ""); };

async function loadRideBytes(bytes, label) {
  try {
    const { samples, session } = await loadRide(bytes, gunzip);
    state.samples = samples;
    state.session = session;
    const km = (samples.at(-1).dist / 1000).toFixed(1);
    msg($("rideMsg"), `${label}: ${fmtClock(samples.length)} moving, ${km} km`, "ok");
    run();
  } catch (e) {
    msg($("rideMsg"), `Could not load ride: ${e.message}`, "err");
  }
}

async function loadPlanCode(code) {
  try {
    const res = await fetch(`../p/${encodeURIComponent(code)}/current.txt?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    $("planText").value = await res.text();
    run();
  } catch (e) {
    msg($("planMsg"), `Could not load plan "${code}": ${e.message}`, "err");
  }
}

function run() {
  const parsed = parseDP1($("planText").value);
  const lines = [...parsed.errors.map((e) => "✗ " + e), ...parsed.warnings.map((w) => "! " + w)];
  msg($("planMsg"), parsed.ok ? (lines.length ? lines.join("\n") : `✓ ${parsed.plan.name || "plan"} parsed`) : lines.join("\n"), parsed.ok ? (parsed.warnings.length ? "warn" : "ok") : "err");
  if (!parsed.ok || !state.samples) return;
  state.plan = parsed.plan;
  const ack = $("autoAck").value;
  state.result = runPlan(parsed.plan, state.samples, { autoAckS: ack === "" ? null : Number(ack) });
  state.idx = Math.min(state.idx, state.result.frames.length - 1);
  $("scrub").max = state.result.frames.length - 1;
  renderStats();
  renderAlerts();
  layoutTimeline();
  show(state.idx);
}

function renderStats() {
  const s = state.result.stats, ses = state.session;
  const r = (v, d = 0) => (v == null ? "–" : Number(v).toFixed(d));
  const rows = [
    ["Moving time", fmtClock(s.seconds)], ["Work", `${r(s.kj)} kJ`],
    ["NP", `${r(s.rideNP)} W`], ["AP", `${r(s.rideAP)} W`],
    ["VI (actionable)", r(s.rideVI, 2)], ["VI (TrainingPeaks)", r(s.tpVI, 2)],
    ["HTFU nudges", s.htfu], ["Surge alerts", s.surgeAlerts],
    ["Fuel prompts", s.fuelPrompts], ["Eaten (LAP)", `${s.fuelEaten} · ${s.carbsG} g`],
    ["Carbs / hour", `${r(s.carbsG / (s.seconds / 3600))} g`], ["Avg delay", s.avgFuelDelayS == null ? "–" : `${r(s.avgFuelDelayS / 60, 1)} min`],
    ["Drink prompts", s.drinkPrompts],
  ];
  if (ses?.np) rows.push(["Garmin NP / AP", `${ses.np} / ${ses.ap}`]);
  $("stats").innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
}

const KIND_COLOR = { fuel: "#e08a00", ate: "#1f8a4c", drink: "#1d6fd1", htfu: "#d62828", vispike: "#d62828", capw: "#d62828", caphr: "#d62828", event: "#7b3fbf" };

function renderAlerts() {
  const tb = $("alerts");
  tb.innerHTML = "";
  for (const a of state.result.alerts) {
    const tr = document.createElement("tr");
    tr.dataset.t = a.t;
    tr.innerHTML = `<td class="t">${fmtClock(a.t)}</td><td class="k"><span class="dot" style="background:${KIND_COLOR[a.kind] || "#999"}"></span></td><td><b class="title"></b> <span class="text"></span></td>`;
    tr.querySelector(".title").textContent = a.title;
    tr.querySelector(".text").textContent = a.text;
    tr.addEventListener("click", () => { stop(); show(a.t - 1); });
    tb.appendChild(tr);
  }
}

function layoutTimeline() {
  const wrap = $("timelineWrap");
  const w = Math.max(400, wrap.clientWidth - 20);
  state.timeline = buildTimeline($("timeline"), w, 320, state.samples, state.result, state.plan.rules.vi?.max ?? 1.2);
}

function popupAt(t) {
  const alerts = state.result.alerts;
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i];
    if (a.t <= t && t - a.t < POPUP_S) return a;
    if (a.t < t - POPUP_S) break;
  }
  return null;
}

const screenCtx = setupCanvas($("screen"), SCREEN_W, SCREEN_H);
let lastNear = null;

function show(idx) {
  if (!state.result) return;
  state.idx = idx;
  const fr = state.result.frames[idx];
  $("scrub").value = idx;
  $("clock").textContent = fmtClock(fr.t);
  state.timeline?.paint(idx);
  drawScreen(screenCtx, fr, state.plan, popupAt(fr.t));
  // Highlight the most recent alert in the table.
  const rows = $("alerts").children;
  let near = null;
  for (const r of rows) { if (Number(r.dataset.t) <= fr.t) near = r; else break; }
  if (near !== lastNear) { lastNear?.classList.remove("near"); near?.classList.add("near"); lastNear = near; }
}

// Playback.
let raf = null, lastTs = null, carry = 0;
function step(ts) {
  if (!state.playing) return;
  if (lastTs != null) {
    carry += ((ts - lastTs) / 1000) * Number($("speed").value);
    const adv = Math.floor(carry);
    carry -= adv;
    const next = Math.min(state.result.frames.length - 1, state.idx + adv);
    show(next);
    if (next >= state.result.frames.length - 1) { stop(); return; }
  }
  lastTs = ts;
  raf = requestAnimationFrame(step);
}
function play() { if (!state.result) return; state.playing = true; lastTs = null; carry = 0; $("play").textContent = "❚❚ Pause"; raf = requestAnimationFrame(step); }
function stop() { state.playing = false; if (raf) cancelAnimationFrame(raf); $("play").textContent = "▶ Play"; }

// Wiring.
$("play").addEventListener("click", () => (state.playing ? stop() : play()));
$("scrub").addEventListener("input", (e) => { stop(); show(Number(e.target.value)); });
$("timeline").addEventListener("click", (e) => {
  if (!state.timeline) return;
  stop();
  show(state.timeline.toIdx(e.clientX - e.target.getBoundingClientRect().left));
});
let deb = null;
$("planText").addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(run, 400); });
$("autoAck").addEventListener("change", run);
$("planFetch").addEventListener("click", () => loadPlanCode($("planCode").value.trim()));
$("rideSelect").addEventListener("change", async (e) => {
  const res = await fetch(e.target.value);
  loadRideBytes(new Uint8Array(await res.arrayBuffer()), e.target.selectedOptions[0].textContent);
});
$("rideFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (f) loadRideBytes(new Uint8Array(await f.arrayBuffer()), f.name);
});
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") return;
  if (e.key === " ") { e.preventDefault(); state.playing ? stop() : play(); }
  if (e.key === "ArrowRight") show(Math.min(state.result.frames.length - 1, state.idx + (e.shiftKey ? 600 : 60)));
  if (e.key === "ArrowLeft") show(Math.max(0, state.idx - (e.shiftKey ? 600 : 60)));
});
let rt = null;
window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (state.result) { layoutTimeline(); show(state.idx); } }, 150); });

// Start: default plan + sample ride.
drawScreen(screenCtx, null, null, null);
await loadPlanCode($("planCode").value.trim());
$("rideSelect").dispatchEvent(new Event("change"));
