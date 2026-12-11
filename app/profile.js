// Elevation profile coloured by terrain class, with event pins and projected prompts. Hover and click by distance.

export const TERRAIN_COL = { flat: "#b9c9d9", climb: "#f0b45b", long: "#e07a3f", pitch: "#c0392b", down: "#cfe5d3" };
export const TERRAIN_LABEL = { flat: "flat / rolling", climb: "climb", long: "long climb", pitch: "steep pitch", down: "descent" };
const MARK_COL = { fuel: "#e08a00", drink: "#1d6fd1", ceil: "#d62828", htfu: "#d62828", event: "#7b3fbf" };

function setup(canvas, w, h) {
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = w + "px"; canvas.style.height = h + "px";
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/**
 * @param data {route, kindAt(d) -> terrain key, events: [{d, type, text}], prompts: [{d, kind}], bands: [{d0, d1, lo, hi, label}]}
 * @returns {paint(cursorD|null, selection [d0, d1]|null), distAt(cssX)}
 */
export function buildProfile(canvas, cssW, cssH, data) {
  const { route } = data;
  const ctx = setup(canvas, cssW, cssH);
  const off = document.createElement("canvas");
  const o = setup(off, cssW, cssH);
  const L = 44, R = 10, W = cssW - L - R;
  const top = 34, axisH = 20, H = cssH - top - axisH;
  const len = route.length;
  const lo = Math.min(...route.alt), hi = Math.max(...route.alt);
  const aLo = Math.floor(lo / 50) * 50, aHi = Math.max(aLo + 100, Math.ceil(hi / 50) * 50);
  const xOf = (d) => L + (d / len) * W;
  const yOf = (a) => top + H - ((a - aLo) / (aHi - aLo)) * H;
  const altAt = (d) => { // linear interpolation on the route
    let l = 0, h = route.dist.length - 1;
    while (h - l > 1) { const m = (l + h) >> 1; if (route.dist[m] <= d) l = m; else h = m; }
    const s = route.dist[h] - route.dist[l], f = s > 0 ? (d - route.dist[l]) / s : 0;
    return route.alt[l] + (route.alt[h] - route.alt[l]) * f;
  };

  o.fillStyle = "#fff"; o.fillRect(0, 0, cssW, cssH);
  o.font = "11px system-ui, sans-serif";
  // Grid and altitude labels.
  for (let a = aLo; a <= aHi; a += aHi - aLo > 400 ? 100 : 50) {
    o.fillStyle = "#f0f0f0"; o.fillRect(L, yOf(a), W, 1);
    o.fillStyle = "#999"; o.textAlign = "right"; o.fillText(`${a}`, L - 6, yOf(a) + 4);
  }
  // Terrain-coloured fill, one column per pixel.
  for (let x = 0; x < W; x++) {
    const d = ((x + 0.5) / W) * len;
    const y = yOf(altAt(d));
    o.fillStyle = TERRAIN_COL[data.kindAt(d)] || TERRAIN_COL.flat;
    o.fillRect(L + x, y, 1, top + H - y);
  }
  // Elevation line.
  o.beginPath(); o.strokeStyle = "#555"; o.lineWidth = 1.2;
  for (let x = 0; x <= W; x++) { const d = (x / W) * len, y = yOf(altAt(d)); x ? o.lineTo(L + x, y) : o.moveTo(L, y); }
  o.stroke();
  // Km axis.
  const stepKm = len > 300000 ? 50 : len > 120000 ? 20 : len > 40000 ? 10 : 5;
  o.textAlign = "center"; o.fillStyle = "#999";
  for (let k = 0; k * 1000 <= len; k += stepKm) { o.fillText(`${k}`, xOf(k * 1000), cssH - 5); o.fillStyle = "#e5e5e5"; o.fillRect(xOf(k * 1000), top, 1, H); o.fillStyle = "#999"; }
  o.textAlign = "left"; o.fillText("km", L + W - 14, cssH - 5);
  // Projected prompts on the top strip.
  for (const p of data.prompts) {
    o.fillStyle = MARK_COL[p.kind] || "#999";
    const row = p.kind === "fuel" ? 0 : p.kind === "drink" ? 1 : 2;
    o.fillRect(xOf(p.d) - 1, 4 + row * 7, 3, 5);
  }
  // Plan bands: shaded spans with their range and label.
  for (const b of data.bands || []) {
    const x0 = xOf(b.d0), x1 = xOf(b.d1);
    const rgb = b.feas?.verdict === "no" ? "214,40,40" : b.feas?.verdict === "hard" ? "224,138,0" : "123,63,191";
    o.fillStyle = `rgba(${rgb},0.13)`; o.fillRect(x0, top, x1 - x0, H);
    o.fillStyle = `rgba(${rgb},0.9)`; o.fillRect(x0, top, x1 - x0, 3);
    o.font = "600 11px system-ui, sans-serif"; o.textAlign = "left";
    const tag = `${b.feas && b.feas.verdict !== "ok" ? "⚠ " : ""}${b.label ? b.label + " " : ""}${b.lo}–${b.hi}`;
    if (o.measureText(tag).width < x1 - x0 + 40) o.fillText(tag, x0 + 2, top + 15);
    o.font = "11px system-ui, sans-serif";
  }
  // Plan events: pins through the profile.
  for (const e of data.events) {
    const x = xOf(e.d);
    o.fillStyle = "rgba(123,63,191,0.85)"; o.fillRect(x - 0.5, top - 6, 1.5, H + 6);
    o.beginPath(); o.arc(x, top - 8, 5, 0, Math.PI * 2); o.fill();
  }

  const paint = (cursorD, sel = null) => {
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(off, 0, 0, cssW, cssH);
    if (sel) {
      const a = xOf(Math.min(sel[0], sel[1])), b = xOf(Math.max(sel[0], sel[1]));
      ctx.fillStyle = "rgba(29,111,209,0.18)"; ctx.fillRect(a, top, b - a, H);
      ctx.fillStyle = "#1d6fd1"; ctx.font = "600 12px system-ui, sans-serif"; ctx.textAlign = "center";
      ctx.fillText(`${(Math.abs(sel[1] - sel[0]) / 1000).toFixed(1)} km`, (a + b) / 2, top + 30);
    }
    if (cursorD == null) return;
    const x = xOf(cursorD);
    ctx.fillStyle = "#1d6fd1"; ctx.fillRect(x - 0.5, top, 1.5, H);
    ctx.beginPath(); ctx.arc(x, yOf(altAt(cursorD)), 4, 0, Math.PI * 2); ctx.fill();
  };
  const distAt = (cssX) => Math.max(0, Math.min(len, ((cssX - L) / W) * len));
  return { paint, distAt };
}
