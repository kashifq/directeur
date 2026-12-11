// Ride timeline: altitude, 30 s power, VI ceiling, rolling VI, and alert markers.

const COL = {
  alt: "#ececec", power: "#333", ceiling: "#d62828", vi: "#e08a00", viLine: "#999",
  fuel: "#e08a00", ate: "#1f8a4c", drink: "#1d6fd1", vi_alert: "#d62828", event: "#7b3fbf", cursor: "#1d6fd1",
};
const MARK = { fuel: "fuel", ate: "ate", drink: "drink", htfu: "vi_alert", vispike: "vi_alert", ceil: "vi_alert", capw: "vi_alert", caphr: "vi_alert", event: "event" };

export function setupCanvas(canvas, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** Downsample a per-tick series to one value per pixel column (mean of non-null values). */
function columns(n, width, get) {
  const out = new Array(width).fill(null);
  for (let x = 0; x < width; x++) {
    const a = Math.floor((x * n) / width), b = Math.max(a + 1, Math.floor(((x + 1) * n) / width));
    let s = 0, k = 0;
    for (let i = a; i < b && i < n; i++) { const v = get(i); if (v != null && !Number.isNaN(v)) { s += v; k++; } }
    out[x] = k ? s / k : null;
  }
  return out;
}

function path(ctx, vals, toY, color, width = 1.5, dash = null) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash || []);
  let pen = false;
  vals.forEach((v, x) => {
    if (v == null) { pen = false; return; }
    const y = toY(v);
    if (!pen) { ctx.moveTo(x + 0.5, y); pen = true; } else ctx.lineTo(x + 0.5, y);
  });
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Draws the static part once into an offscreen canvas; returns a function that paints it plus a cursor. */
export function buildTimeline(canvas, cssW, cssH, samples, result, viMax) {
  const ctx = setupCanvas(canvas, cssW, cssH);
  const off = document.createElement("canvas");
  const octx = setupCanvas(off, cssW, cssH);
  const frames = result.frames, n = frames.length;
  const L = 44, R = 8, W = cssW - L - R;
  const markTop = 4, markH = 22, mainTop = markTop + markH + 4, mainH = cssH - mainTop - 96, viTop = mainTop + mainH + 18, viH = 56;

  octx.fillStyle = "#fff";
  octx.fillRect(0, 0, cssW, cssH);
  octx.save();
  octx.translate(L, 0);

  // Altitude backdrop.
  const alt = columns(n, W, (i) => samples[i]?.alt);
  const av = alt.filter((v) => v != null);
  if (av.length) {
    const lo = Math.min(...av), hi = Math.max(...av), span = Math.max(1, hi - lo);
    octx.fillStyle = COL.alt;
    alt.forEach((v, x) => { if (v == null) return; const h = ((v - lo) / span) * mainH * 0.8; octx.fillRect(x, mainTop + mainH - h, 1, h); });
  }

  // Power axis.
  const p30 = columns(n, W, (i) => (frames[i].powerMissing ? null : frames[i].p30));
  const ceil = columns(n, W, (i) => { const f = frames[i]; const a = f.terrain?.w ?? null, b = f.ceiling; return a == null ? b : b == null ? a : Math.min(a, b); });
  const pMax = Math.max(100, ...p30.filter((v) => v != null)) * 1.1;
  const py = (v) => mainTop + mainH - (Math.min(v, pMax) / pMax) * mainH;
  octx.fillStyle = "#999";
  octx.font = "11px system-ui, sans-serif";
  octx.textAlign = "right";
  for (let w = 0; w <= pMax; w += 100) {
    octx.fillStyle = "#f2f2f2";
    octx.fillRect(0, py(w), W, 1);
    octx.fillStyle = "#999";
    octx.fillText(`${w}`, -6, py(w) + 4);
  }
  path(octx, p30, py, COL.power, 1);
  path(octx, ceil, py, COL.ceiling, 1.2, [4, 3]);

  // Rolling VI strip.
  const vi = columns(n, W, (i) => frames[i].winVI);
  const viLo = 0.9, viHi = 2.0;
  const vy = (v) => viTop + viH - ((Math.max(viLo, Math.min(v, viHi)) - viLo) / (viHi - viLo)) * viH;
  octx.fillStyle = "#fafafa";
  octx.fillRect(0, viTop, W, viH);
  octx.fillStyle = "#fde2e2";
  octx.fillRect(0, vy(viHi), W, vy(viMax) - vy(viHi));
  path(octx, [...Array(W)].map(() => viMax), vy, COL.viLine, 1, [3, 3]);
  path(octx, vi, vy, COL.vi, 1.5);
  octx.fillStyle = "#999";
  octx.fillText("VI", -6, viTop + 12);
  octx.fillText(viMax.toFixed(1), -6, vy(viMax) + 4);

  // Hour ticks.
  octx.textAlign = "center";
  for (let h = 1; h * 3600 < n; h++) {
    const x = (h * 3600 * W) / n;
    octx.fillStyle = "#e5e5e5";
    octx.fillRect(x, mainTop, 1, viTop + viH - mainTop);
    octx.fillStyle = "#999";
    octx.fillText(`${h}h`, x, cssH - 4);
  }

  // Alert markers on the top strip.
  const rows = { fuel: 0, ate: 0, drink: 1, vi_alert: 2, event: 1 };
  for (const a of result.alerts) {
    const k = MARK[a.kind];
    if (!k) continue;
    const x = ((a.t - 1) * W) / n;
    octx.fillStyle = COL[k];
    const yy = markTop + rows[k] * 7;
    if (k === "ate") { octx.beginPath(); octx.arc(x, yy + 3, 3, 0, Math.PI * 2); octx.fill(); }
    else octx.fillRect(x - 1, yy, 3, 6);
  }
  octx.restore();

  const toIdx = (cssX) => Math.max(0, Math.min(n - 1, Math.round(((cssX - L) / W) * n)));
  const paint = (idx) => {
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(off, 0, 0, cssW, cssH);
    const x = L + (idx * W) / n;
    ctx.fillStyle = COL.cursor;
    ctx.fillRect(x, markTop, 1.5, cssH - markTop - 14);
  };
  return { paint, toIdx };
}
