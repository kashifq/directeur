// Draws what the Directeur field shows on an Edge 1040 (282 x 470), for one engine frame.
// The Monkey C renderer should follow this layout.

export const SCREEN_W = 282, SCREEN_H = 470;

const C = {
  bg: "#ffffff", ink: "#111111", dim: "#6b6b6b", line: "#d9d9d9",
  red: "#d62828", redBg: "#fde2e2", amber: "#e08a00", amberBg: "#fff1d6",
  green: "#1f8a4c", greenBg: "#e1f4e8", blue: "#1d6fd1", blueBg: "#e2eefc",
};

const fmtClock = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
};
const fmtMin = (s) => (s == null ? "–" : s < 60 ? "<1 min" : `${Math.round(s / 60)} min`);
const r0 = (v) => (v == null ? "–" : Math.round(v));

function text(ctx, s, x, y, size, color = C.ink, align = "left", weight = "600") {
  ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(s, x, y);
}

function hline(ctx, y) {
  ctx.fillStyle = C.line;
  ctx.fillRect(0, y, SCREEN_W, 1);
}

/**
 * @param ctx 2D context already scaled to SCREEN_W x SCREEN_H
 * @param fr engine frame
 * @param plan parsed plan
 * @param overlay most recent alert to show as a popup, or null
 */
export function drawScreen(ctx, fr, plan, overlay) {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  if (!fr) { text(ctx, "No data", SCREEN_W / 2, SCREEN_H / 2, 18, C.dim, "center"); return; }

  // Header: plan name and time of day (when the ride has a clock: replays do, a virtual ride doesn't).
  ctx.fillStyle = "#222";
  ctx.fillRect(0, 0, SCREEN_W, 26);
  const name = plan?.name || "Directeur";
  text(ctx, name.length > 24 ? name.slice(0, 23) + "…" : name, 8, 18, 13, "#fff", "left", "600");
  if (fr.clock != null) {
    const d = new Date(fr.clock);
    text(ctx, `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`, SCREEN_W - 8, 18, 13, "#fff", "right", "600");
  }

  // Power block.
  let y = 26;
  const spike = fr.viState === "spike" || (fr.capW && fr.p10 > fr.capW) || fr.htfuNow || fr.overCeil;
  const pbg = fr.powerMissing ? "#eee" : spike ? C.redBg : C.bg;
  ctx.fillStyle = pbg;
  ctx.fillRect(0, y, SCREEN_W, 124);
  text(ctx, "3s POWER", 10, y + 20, 12, C.dim);
  if (fr.powerMissing) {
    text(ctx, "––", 10, y + 92, 72, C.dim, "left", "700");
    text(ctx, "no power", SCREEN_W - 10, y + 60, 15, C.dim, "right");
  } else {
    // Big number: 3 s power, to ride by. Ceilings, bands and alerts judge the 30 s average, shown small.
    text(ctx, String(r0(fr.p3)), 10, y + 92, 76, spike ? C.red : C.ink, "left", "700");
    ctx.font = `700 76px system-ui, sans-serif`;
    const w = ctx.measureText(String(r0(fr.p3))).width;
    text(ctx, "W", 14 + w, y + 92, 22, C.dim);
    text(ctx, `30s ${r0(fr.p30)}`, 10, y + 114, 13, spike ? C.red : C.dim, "left", "600");
    // Right column: ceiling or VI status.
    const rx = SCREEN_W - 10;
    if (fr.htfuNow) {
      text(ctx, "HTFU!", rx, y + 70, 30, C.red, "right", "800");
    } else if (fr.gearLimited && fr.terrain && fr.p30 > fr.terrain.w) {
      text(ctx, "lowest gear", rx, y + 42, 12, C.dim, "right");
      text(ctx, `≤ ${fr.terrain.w}`, rx, y + 70, 28, C.dim, "right", "700");
      text(ctx, "can't go easier", rx, y + 92, 12, C.dim, "right");
    } else if (fr.terrain || fr.ceiling != null) {
      // The lower of the coach's terrain ceiling and the VI surge ceiling.
      const tw = fr.terrain?.w ?? Infinity, vw = fr.ceiling ?? Infinity;
      const w = Math.min(tw, vw);
      const label = vw < tw ? "VI ceiling" : { flat: "flat", climb: "climb", long: "long climb", pitch: "steep pitch" }[fr.terrain.kind];
      text(ctx, label, rx, y + 42, 12, C.dim, "right");
      text(ctx, `≤ ${w}`, rx, y + 70, 28, spike ? C.red : C.ink, "right", "700");
    } else if (fr.viState === "over") {
      text(ctx, "ride", rx, y + 52, 18, C.amber, "right", "700");
      text(ctx, "steady", rx, y + 74, 18, C.amber, "right", "700");
    } else if (fr.viState === "warm") {
      text(ctx, "warming up", rx, y + 60, 14, C.dim, "right");
    }
    if (fr.capW) text(ctx, `cap ${fr.capW}`, rx, y + 112, 13, C.dim, "right");
  }
  y += 124;
  hline(ctx, y);

  // VI row: one VI (the actionable one) and the HTFU count.
  const viMax = plan?.rules?.vi?.max ?? 1.2;
  text(ctx, "VI", 10, y + 22, 12, C.dim);
  // Ride VI is noise until the warm-up has passed (the first minute can even read below 1): no number until then.
  const vi = fr.viState === "warm" ? null : fr.rideVI;
  text(ctx, vi == null ? "–" : vi.toFixed(2), 10, y + 50, 30, vi == null ? C.dim : vi > viMax ? C.amber : C.green, "left", "700");
  text(ctx, fr.viState === "warm" ? `target ≤ ${viMax} · settling` : `target ≤ ${viMax}`, 92, y + 48, 13, C.dim);
  text(ctx, "HTFU", SCREEN_W - 10, y + 22, 12, C.dim, "right");
  text(ctx, String(fr.htfu ?? 0), SCREEN_W - 10, y + 50, 30, fr.htfu ? C.red : C.ink, "right", "700");
  y += 60;
  hline(ctx, y);

  // Fuel block.
  if (fr.fuel?.mode === "carry") {
    // One block for all fueling, drink or food: what's next, or what to take now.
    const f = fr.fuel, d = f.dose;
    const what = d ? (d.kind === "l" ? `DRINK ${d.gulps} gulps` : `EAT ${d.name}`) : "";
    if (f.due && d) {
      ctx.fillStyle = C.amber;
      ctx.fillRect(0, y, SCREEN_W, 84);
      text(ctx, what.slice(0, 16), 10, y + 44, 32, "#fff", "left", "800");
      text(ctx, `${d.g} g · LAP = yes · ${fmtMin(f.overdueS)}`, 10, y + 72, 15, "#fff", "left", "600");
    } else if (f.out) {
      ctx.fillStyle = C.amber;
      ctx.fillRect(0, y, SCREEN_W, 84);
      text(ctx, "OUT OF CARBS", 10, y + 44, 28, "#fff", "left", "800");
      text(ctx, `${Math.max(0, Math.round(f.behind))} g behind`, 10, y + 72, 15, "#fff", "left", "600");
    } else {
      text(ctx, `FUEL · next ${d.kind === "l" ? `${d.gulps} gulps` : d.name.toLowerCase()}`.slice(0, 30), 10, y + 22, 12, C.dim);
      const togo = f.unit === "kJ" ? `${Math.max(0, Math.round(f.toGo))} kJ` : fmtMin(f.toGo);
      text(ctx, `in ${togo}`, 10, y + 56, 30, C.ink, "left", "700");
      if (f.unit === "kJ") text(ctx, `~${fmtMin(f.eta)}`, SCREEN_W - 10, y + 56, 18, C.dim, "right");
      text(ctx, `${Math.round(f.leftG)} g left`, SCREEN_W - 10, y + 22, 12, C.dim, "right");
    }
    y += 84;
    hline(ctx, y);
  } else if (fr.fuel) {
    const f = fr.fuel;
    if (f.due) {
      ctx.fillStyle = C.amber;
      ctx.fillRect(0, y, SCREEN_W, 84);
      text(ctx, `EAT ${f.g} g`, 10, y + 44, 36, "#fff", "left", "800");
      text(ctx, `press LAP · ${fmtMin(f.overdueS)}`, 10, y + 72, 15, "#fff", "left", "600");
    } else {
      text(ctx, "CARBS", 10, y + 22, 12, C.dim);
      const togo = f.unit === "kJ" ? `${Math.max(0, Math.round(f.toGo))} kJ` : fmtMin(f.toGo);
      text(ctx, `in ${togo}`, 10, y + 56, 30, C.ink, "left", "700");
      if (f.unit === "kJ") text(ctx, `~${fmtMin(f.eta)}`, SCREEN_W - 10, y + 56, 18, C.dim, "right");
      text(ctx, `${f.eaten} eaten`, SCREEN_W - 10, y + 22, 12, C.dim, "right");
    }
    y += 84;
    hline(ctx, y);
  }

  // Drink row.
  if (fr.drink) {
    const soon = fr.drink.inS < 60;
    text(ctx, "DRINK", 10, y + 30, 12, C.dim);
    text(ctx, `in ${fmtMin(fr.drink.inS)}`, 70, y + 31, 20, soon ? C.blue : C.ink, "left", "700");
    y += 44;
    hline(ctx, y);
  }

  // Band (current or coming up), then next event.
  const unitW = (m) => (m === "hr" ? "bpm" : m === "pcp" ? "%FTP" : "W");
  const inPos = (v, time) => (time ? fmtMin(v) : `${(v / 1000).toFixed(1)} km`);
  if (fr.band) {
    const b = fr.band, st = fr.bandState;
    const col = st === "over" ? C.red : st === "under" ? C.blue : C.green;
    const left = inPos(b.to - fr.pos, plan.anchor === "time");
    text(ctx, `${(b.label || { s: "steady", c: "climb", h: "hard", r: "recover" }[b.flag]).toUpperCase().slice(0, 22)} · ${left} left`, 10, y + 22, 12, C.dim);
    text(ctx, `${b.lo}–${b.hi} ${unitW(b.metric)}`, 10, y + 50, 26, col, "left", "700");
    if (st === "over" || st === "under") text(ctx, st === "over" ? "ease" : "lift", SCREEN_W - 10, y + 50, 18, col, "right", "700");
    y += 60;
    hline(ctx, y);
  } else if (fr.nextBand && (plan.anchor === "time" ? fr.nextBand.in < 600 : fr.nextBand.in < 3000)) {
    const b = fr.nextBand;
    text(ctx, `NEXT BAND · in ${inPos(b.in, plan.anchor === "time")}`, 10, y + 22, 12, C.dim);
    text(ctx, `${(b.label || "").slice(0, 14)} ${b.lo}–${b.hi} ${unitW(b.metric)}`.trim(), 10, y + 46, 18, C.ink, "left", "700");
    y += 56;
    hline(ctx, y);
  } else if (fr.nextEvent) {
    const e = fr.nextEvent;
    const inTxt = inPos(e.in, e.unit === "t");
    text(ctx, `NEXT · in ${inTxt}`, 10, y + 22, 12, C.dim);
    text(ctx, e.text.length > 26 ? e.text.slice(0, 25) + "…" : e.text, 10, y + 46, 17, C.ink, "left", "600");
    y += 56;
    hline(ctx, y);
  }

  // Two rows at the bottom: what is happening now, and the ride so far (always shown).
  const grid = (cells, top, size) => {
    const cw = SCREEN_W / cells.length;
    hline(ctx, top);
    cells.forEach(([k, v], i) => {
      text(ctx, k, i * cw + cw / 2, top + 18, 12, C.dim, "center");
      text(ctx, String(v), i * cw + cw / 2, top + 46, size, C.ink, "center", "700");
    });
  };
  if (y + 4 <= SCREEN_H - 120) {
    grid([["km/h", (fr.speed * 3.6).toFixed(1)], ["grade", `${Math.round(fr.grade)}%`], ["rpm", r0(fr.cad)], ["HR", r0(fr.hr)]], SCREEN_H - 120, 24);
  }
  const ftp = plan?.params?.ftp ?? plan?.params?.cp;
  const tss = ftp && fr.rideNP ? (fr.t * fr.rideNP * fr.rideNP) / (ftp * ftp * 36) : null;
  const ridden = `${Math.floor(fr.t / 3600)}:${String(Math.floor(fr.t / 60) % 60).padStart(2, "0")}`;
  grid([["ridden", ridden], ["km", (fr.dist / 1000).toFixed(1)], ["NP", r0(fr.rideNP)], ["TSS", r0(tss)], ["kJ", r0(fr.kj)]], Math.max(y + 4, SCREEN_H - 60), 20);

  // Alert popup (on the device this is DataField.showAlert).
  if (overlay) {
    const col = overlay.kind === "ate" ? C.green : overlay.kind === "drink" ? C.blue : overlay.level === "warn" ? C.amber : C.ink;
    const bx = 14, by = 150, bw = SCREEN_W - 28, bh = 130;
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    ctx.fillStyle = "#fff";
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = col;
    ctx.fillRect(bx, by, bw, 8);
    text(ctx, overlay.title, SCREEN_W / 2, by + 56, 28, col, "center", "800");
    wrap(ctx, overlay.text || "", SCREEN_W / 2, by + 86, bw - 20, 15, C.ink);
  }
}

function wrap(ctx, s, x, y, maxW, size, color) {
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  const words = s.split(" ");
  let line = "", yy = y;
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxW && line) { text(ctx, line, x, yy, size, color, "center"); line = w; yy += size + 4; }
    else line = test;
  }
  if (line) text(ctx, line, x, yy, size, color, "center");
}
