// DP1 parser: the reference implementation of spec/DP1.md.
// Keep this simple and portable: the Connect IQ field must parse the same way.

const ANCHORS = new Set(["course", "dist", "time"]);
const FLAGS = new Set(["s", "c", "h", "r", "f"]);
const METRICS = new Set(["w", "hr", "pcp"]);
const EVENT_TYPES = new Set(["T", "E", "D", "C", "W", "X"]);
export const KNOWN_RULES = new Set(["vi", "cap", "fuel", "drink", "ceil", "band"]);

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), over UTF-8 bytes.
export function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

const hex4 = (n) => n.toString(16).padStart(4, "0");

function num(s) {
  if (s === undefined || s === "") return NaN;
  return Number(s);
}

function kv(tokens) {
  const out = {};
  for (const tok of tokens) {
    const i = tok.indexOf("=");
    if (i <= 0) return null;
    const k = tok.slice(0, i), v = tok.slice(i + 1);
    const n = Number(v);
    out[k] = v !== "" && !Number.isNaN(n) ? n : v;
  }
  return out;
}

/**
 * Parse a DP1 document.
 * @returns {{ok: boolean, plan: object, errors: string[], warnings: string[]}}
 */
export function parseDP1(text) {
  const plan = { name: "", anchor: "time", len: null, params: {}, bands: [], events: [], rules: {}, supplies: [] };
  const errors = [], warnings = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let header = false, ended = false, cursor = 0, charOffset = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineStart = charOffset;
    charOffset += raw.length + 1;
    const line = raw.trim();
    const where = `line ${i + 1}`;
    if (line === "" || line.startsWith("#")) continue;
    if (ended) { errors.push(`${where}: content after END`); continue; }

    const tok = line.split(/\s+/);
    const rec = tok[0];

    if (!header) {
      if (rec !== "DP1") { errors.push(`${where}: first line must be "DP1 <name>" (unsupported version or not a plan)`); return { ok: false, plan, errors, warnings }; }
      header = true;
      plan.name = line.slice(3).trim();
      continue;
    }

    switch (rec) {
      case "@": {
        if (!ANCHORS.has(tok[1])) { errors.push(`${where}: anchor must be course, dist or time`); break; }
        plan.anchor = tok[1];
        const o = kv(tok.slice(2));
        if (!o) { errors.push(`${where}: bad key=value`); break; }
        if (o.len !== undefined) plan.len = o.len;
        break;
      }
      case "P": {
        const o = kv(tok.slice(1));
        if (!o) { errors.push(`${where}: bad key=value`); break; }
        Object.assign(plan.params, o);
        break;
      }
      case "B": {
        const span = num(tok[1]), lo = num(tok[2]), hi = num(tok[3]);
        const flag = tok[4] ?? "s", metric = tok[5] ?? "w";
        if (!(span > 0) || Number.isNaN(lo) || Number.isNaN(hi) || lo > hi) { errors.push(`${where}: band needs <span>0> <lo> <hi> with lo<=hi`); break; }
        if (!FLAGS.has(flag)) { errors.push(`${where}: unknown band flag "${flag}"`); break; }
        if (!METRICS.has(metric)) { errors.push(`${where}: unknown band metric "${metric}"`); break; }
        // Optional label after the metric: "B 2300 150 160 c w Sally Gap".
        const label = tok.length > 6 ? raw.trim().replace(/^B(\s+\S+){5}\s*/, "") : "";
        plan.bands.push({ from: cursor, to: cursor + span, lo, hi, flag, metric, label });
        cursor += span;
        break;
      }
      case "E": {
        // Position: "d38000" (metres along the course) or "t6300" (seconds of moving time).
        // A bare number follows the plan's anchor (DP1 before per-event units).
        const pm = /^([dt]?)(\d+(?:\.\d+)?)$/.exec(tok[1] ?? "");
        const type = tok[2];
        if (!pm) { errors.push(`${where}: event needs a position like d38000 or t6300`); break; }
        const at = Number(pm[2]), unit = pm[1] || null;
        if (!EVENT_TYPES.has(type)) { errors.push(`${where}: unknown event type "${type}"`); break; }
        // Text keeps its original spacing (and may contain '#').
        const text = raw.trim().replace(/^E\s+\S+\s+\S+\s*/, "");
        plan.events.push({ at, unit, type, text });
        break;
      }
      case "F": {
        // What you carry: "F l 130 1000 2 Carb mix" (drink: g per litre, ml per bottle, bottles)
        //                 "F s 20 4 Dates"          (food: g per piece, pieces)
        const liquid = tok[1] === "l";
        if (tok[1] !== "l" && tok[1] !== "s") { errors.push(`${where}: supply needs F l <g/L> <ml> <count> <name> or F s <g> <count> <name>`); break; }
        const nums = tok.slice(2, liquid ? 5 : 4).map(num);
        const name = raw.trim().replace(liquid ? /^F(\s+\S+){4}\s*/ : /^F(\s+\S+){3}\s*/, "");
        if (nums.some((v) => !(v > 0)) || !name || name === raw.trim()) { errors.push(`${where}: supply needs positive numbers and a name`); break; }
        plan.supplies.push(liquid ? { kind: "l", gpl: nums[0], ml: nums[1], count: nums[2], name } : { kind: "s", g: nums[0], count: nums[1], name });
        break;
      }
      case "R": {
        const kind = tok[1];
        const o = kv(tok.slice(2));
        if (!kind || !o) { errors.push(`${where}: rule needs R <kind> key=value...`); break; }
        if (!KNOWN_RULES.has(kind)) { warnings.push(`${where}: unknown rule "${kind}" ignored`); break; }
        plan.rules[kind] = o;
        break;
      }
      case "END": {
        ended = true;
        const given = tok[1];
        if (given && given !== "0000") {
          const body = new TextEncoder().encode(text.replace(/\r\n?/g, "\n").slice(0, lineStart));
          const actual = hex4(crc16(body));
          if (actual !== given.toLowerCase()) errors.push(`${where}: checksum ${given} does not match content (${actual})`);
        }
        break;
      }
      default:
        warnings.push(`${where}: unknown record "${rec}" ignored`);
    }
  }

  for (const e of plan.events) if (!e.unit) e.unit = plan.anchor === "time" ? "t" : "d";
  if (!header) errors.push("empty plan");
  else if (!ended) errors.push("missing END line (plan truncated?)");
  plan.events.sort((a, b) => a.at - b.at);
  return { ok: errors.length === 0, plan, errors, warnings };
}

/** Add or refresh the END checksum of a DP1 document. */
export function sealDP1(text) {
  const body = text.replace(/\r\n?/g, "\n").replace(/\n?END[^\n]*\n?\s*$/, "").replace(/\n*$/, "\n");
  return body + "END " + hex4(crc16(new TextEncoder().encode(body))) + "\n";
}

/**
 * Layer a plan over the rider file: plan values win, key by key within each rule.
 * A rule set to off=1 (in either layer, plan last) is removed.
 */
export function mergePlans(rider, plan) {
  const rules = {};
  for (const k of new Set([...Object.keys(rider.rules), ...Object.keys(plan.rules)])) {
    const r = { ...(rider.rules[k] || {}), ...(plan.rules[k] || {}) };
    if (plan.rules[k]?.off) continue;
    if (!plan.rules[k] && rider.rules[k]?.off) continue;
    delete r.off;
    rules[k] = r;
  }
  return {
    name: plan.name || rider.name,
    // Bands are a whole sequence: the plan's if it has any, else the rider file's; the anchor goes with them.
    ...(plan.bands.length || !rider.bands.length
      ? { anchor: plan.anchor, len: plan.len ?? rider.len, bands: plan.bands }
      : { anchor: rider.anchor, len: rider.len ?? plan.len, bands: rider.bands }),
    params: { ...rider.params, ...plan.params },
    rules,
    // What you carry: the plan's list if it has one, else the rider file's.
    supplies: plan.supplies.length ? plan.supplies : rider.supplies ?? [],
    events: [...rider.events, ...plan.events].sort((a, b) => a.at - b.at),
  };
}
