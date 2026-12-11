// Source format (YAML/JSON, what you edit) -> DP1 (terse lines, what the Edge reads).
// Descriptive names and friendly units live here; DP1 stays small and trivial to parse on the device.
import { load } from "js-yaml";
import { sealDP1 } from "./dp1.js";

const KMH = (v) => v / 3.6; // km/h -> m/s

// rule name in YAML -> DP1 code and key map. A key maps to a DP1 key, or [key, unit conversion].
export const RULES = {
  terrain_ceilings: {
    code: "ceil",
    keys: {
      flat_w: "flat", climb_w: "climb", long_climb_w: "long", long_climb_after_s: "longs",
      pitch_w: "pitch", pitch_max_s: "pitchs", pitch_grade_pct: "pitchg", climb_grade_pct: "grade",
      average_s: "avg", tolerance_w: "tol", alert_every_s: "cool", remind_every_s: "repeat",
    },
  },
  variability: {
    code: "vi",
    keys: {
      max_vi: "max", window_s: "win", surge_s: "spike", warmup_s: "warm", alert_every_s: "cool",
      coasting_below_w: "coast", downhill_grade_pct: "desc", grade_over_m: "gwin",
      stopped_below_kmh: ["stop", KMH], no_htfu_below_kmh: ["slow", KMH], braking_ms2: "brake",
      htfu_after_s: "nudge", htfu_every_s: "nudgecool",
    },
  },
  power_cap: { code: "cap", keys: { max_w: "w", max_hr: "hr", average_s: "avg", alert_every_s: "cool" } },
  fueling: { code: "fuel", keys: { carbs_g: "g", every_kj: "kj", every_s: "s", gulps_per_drink: "gulps", gulp_ml: "gulp", acknowledge: "ack", remind_every_s: "remind", hold_grade_pct: "holdg", hold_above_pct_ftp: "holdw", hold_max_s: "holdmax" } },
  drinking: { code: "drink", keys: { every_s: "s" } },
  band_alerts: {
    code: "band",
    keys: {
      tolerance_w: "tol", tolerance_other: "tolx", quiet_after_entry_s: "settle", outside_for_s: "sustain",
      above_alert_every_s: "hicool", above_remind_every_s: "hirepeat", below_alert_every_s: "locool", below_remind_every_s: "lorepeat",
      quiet_downhill: ["desc", (v) => (v ? 1 : 0)],
    },
  },
};

const PARAMS = {
  ftp_w: "ftp", lt1_w: "lt1", cp_w: "cp", w_prime_j: "wp", max_hr: "hrmax", weight_kg: "kg",
  lowest_gear_chainring: "ring", lowest_gear_cog: "cog", wheel_circumference_mm: "wheel", min_cadence_rpm: "minrpm",
};
const ANCHORS = { time: "time", distance: "dist", course: "course" };
const BAND_TYPES = { steady: "s", climb: "c", hard: "h", recover: "r", free: "f" };
const BAND_METRICS = { watts: "w", hr: "hr", pct_ftp: "pcp" };
const EVENT_TYPES = { note: "T", eat: "E", drink: "D", control: "C", shop: "S", caution: "X" };
const TOP = ["name", "anchor", "course_length_m", "rider", "rules", "carrying", "bands", "events"];

function editDistance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length];
}

function suggest(key, known) {
  const k = key.toLowerCase();
  let best = null, bestD = Infinity;
  for (const x of known) { const dd = editDistance(k, x.toLowerCase()); if (dd < bestD) { best = x; bestD = dd; } }
  return bestD <= Math.max(2, Math.floor(key.length / 4)) ? best : null;
}

function unknown(errors, path, key, known) {
  const s = suggest(key, known);
  errors.push(`${path}${key}: unknown${s ? ` (did you mean ${s}?)` : ""}`);
}

const fmt = (v) => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v));

function isNum(v) { return typeof v === "number" && Number.isFinite(v); }

/**
 * Compile a parsed source object to DP1 text.
 * @returns {{text: string|null, errors: string[]}}
 */
export function compileSource(src) {
  const errors = [];
  if (!src || typeof src !== "object" || Array.isArray(src)) return { text: null, errors: ["expected a mapping at the top level"] };
  for (const k of Object.keys(src)) if (!TOP.includes(k)) unknown(errors, "", k, TOP);

  const out = [`DP1 ${String(src.name ?? "").replace(/\s+/g, " ").trim()}`];

  if (src.anchor !== undefined || src.course_length_m !== undefined) {
    const a = ANCHORS[src.anchor ?? "time"];
    if (!a) errors.push(`anchor: must be one of ${Object.keys(ANCHORS).join(", ")}`);
    else out.push(`@ ${a}${src.course_length_m ? ` len=${fmt(src.course_length_m)}` : ""}`);
  }

  if (src.rider) {
    const kv = [];
    for (const [k, v] of Object.entries(src.rider)) {
      if (!PARAMS[k]) {
        const home = Object.entries(RULES).find(([, r]) => r.keys[k]);
        if (home) errors.push(`rider.${k}: this goes under rules.${home[0]} now`);
        else unknown(errors, "rider.", k, Object.keys(PARAMS));
        continue;
      }
      if (!isNum(v)) { errors.push(`rider.${k}: must be a number`); continue; }
      kv.push(`${PARAMS[k]}=${fmt(v)}`);
    }
    if (kv.length) out.push(`P ${kv.join(" ")}`);
  }

  for (const [name, body] of Object.entries(src.rules ?? {})) {
    const r = RULES[name];
    if (!r) { unknown(errors, "rules.", name, Object.keys(RULES)); continue; }
    if (body === false || body === "off") { out.push(`R ${r.code} off=1`); continue; }
    if (body === true || body === null) { out.push(`R ${r.code}`); continue; }
    if (typeof body !== "object") { errors.push(`rules.${name}: expected settings, true, or off`); continue; }
    const kv = [];
    for (const [k, v] of Object.entries(body)) {
      const m = r.keys[k];
      if (!m) { unknown(errors, `rules.${name}.`, k, Object.keys(r.keys)); continue; }
      const [dk, conv] = Array.isArray(m) ? m : [m, null];
      if (typeof v === "boolean" && conv) kv.push(`${dk}=${fmt(conv(v))}`);
      else if (isNum(v)) kv.push(`${dk}=${fmt(conv ? conv(v) : v)}`);
      else if (typeof v === "string" && /^[a-z]+$/.test(v)) kv.push(`${dk}=${v}`);
      else errors.push(`rules.${name}.${k}: must be a number or a single word`);
    }
    out.push(`R ${r.code}${kv.length ? " " + kv.join(" ") : ""}`);
  }

  // What you're carrying to eat and drink: F l <g per litre> <ml> <count> <name> | F s <g> <count> <name>.
  if (src.carrying != null && !Array.isArray(src.carrying)) errors.push("carrying: must be a list");
  (Array.isArray(src.carrying) ? src.carrying : []).forEach((c, i) => {
    const p = `carrying[${i}].`;
    const name = String(c?.name ?? "").replace(/\s+/g, " ").trim();
    const count = c?.count ?? 1;
    if (!c || typeof c !== "object") return errors.push(`${p.slice(0, -1)}: expected { type: drink, name, carbs_g_per_l, ml } or { type: food, name, carbs_g }`);
    const KEYS = { drink: ["type", "name", "carbs_g_per_l", "ml", "count"], food: ["type", "name", "carbs_g", "count"] };
    if (!KEYS[c.type]) return errors.push(`${p.slice(0, -1)}: type must be drink or food`);
    for (const k of Object.keys(c)) if (!KEYS[c.type].includes(k)) {
      const other = c.type === "drink" ? "food" : "drink";
      if (KEYS[other].includes(k)) errors.push(`${p}${k}: that's for ${other}; a ${c.type} has ${KEYS[c.type].filter((x) => !["type", "name", "count"].includes(x)).join(" and ")}`);
      else unknown(errors, p, k, KEYS[c.type]);
    }
    if (!name) return errors.push(`${p.slice(0, -1)}: name is required`);
    if (!(Number.isInteger(count) && count > 0)) return errors.push(`${p.slice(0, -1)}: count must be a whole number > 0`);
    if (c.type === "drink") {
      if (!(c.carbs_g_per_l > 0)) return errors.push(`${p.slice(0, -1)}: a drink needs carbs_g_per_l > 0`);
      if (!(c.ml > 0)) return errors.push(`${p.slice(0, -1)}: a drink needs ml > 0 (one bottle)`);
      out.push(`F l ${fmt(c.carbs_g_per_l)} ${fmt(c.ml)} ${count} ${name}`);
    } else {
      if (!(c.carbs_g > 0)) return errors.push(`${p.slice(0, -1)}: food needs carbs_g > 0 (one piece)`);
      out.push(`F s ${fmt(c.carbs_g)} ${count} ${name}`);
    }
  });

  const byTime = (src.anchor ?? "time") === "time";
  // Bands come in two styles (not mixed in one plan):
  //  sequential: length_m / length_s, one after another from the start (terrain pacer's 100 m grid)
  //  placed:     from_km/to_km (or _m, or from_min/to_min for time plans) on parts of the ride, gaps left free
  // Either way they compile to contiguous B records; gaps become free bands ("B <len> 0 0 f").
  const srcBands = src.bands ?? [];
  const placed = srcBands.some((b) => ["from_km", "from_m", "from_min", "to_km", "to_m", "to_min"].some((k) => b[k] != null));
  const items = [];
  srcBands.forEach((b, i) => {
    const p = `bands[${i}].`;
    const type = BAND_TYPES[b.type ?? "steady"], metric = BAND_METRICS[b.metric ?? "watts"];
    const lo = b.low ?? b.low_w, hi = b.high ?? b.high_w;
    if (!isNum(lo) || !isNum(hi) || lo > hi) return errors.push(`${p}low/high must be numbers with low <= high`);
    if (!type || type === "f") return errors.push(`${p}type must be one of ${Object.keys(BAND_TYPES).filter((t) => t !== "free").join(", ")}`);
    if (!metric) return errors.push(`${p}metric must be one of ${Object.keys(BAND_METRICS).join(", ")}`);
    const label = b.label ? String(b.label).replace(/\s+/g, " ").trim() : "";
    if (placed) {
      const dist = b.from_km != null || b.to_km != null || b.from_m != null || b.to_m != null;
      if (dist && byTime) return errors.push(`${p}from_km/to_km need anchor: course or distance`);
      if (!dist && !byTime) return errors.push(`${p}from_min/to_min need anchor: time`);
      const from = b.from_km != null ? b.from_km * 1000 : b.from_m ?? (b.from_min != null ? b.from_min * 60 : undefined);
      const to = b.to_km != null ? b.to_km * 1000 : b.to_m ?? (b.to_min != null ? b.to_min * 60 : undefined);
      if (!isNum(from) || !isNum(to) || from < 0 || to <= from) return errors.push(`${p}needs from and to, with to > from`);
      items.push({ from, to, lo, hi, type, metric, label, p });
    } else {
      if (byTime && b.length_m != null) return errors.push(`${p}length_m needs anchor: course or distance (use length_s)`);
      if (!byTime && b.length_s != null) return errors.push(`${p}length_s needs anchor: time (use length_m)`);
      const len = b.length_m ?? b.length_s;
      if (!(len > 0)) return errors.push(`${p}length_m (or length_s) must be > 0`);
      items.push({ len, lo, hi, type, metric, label, p });
    }
  });
  let seq = items;
  if (placed) {
    seq = [];
    let at = 0;
    for (const b of [...items].sort((a, c) => a.from - c.from)) {
      if (b.from < at - 1e-6) { errors.push(`${b.p}overlaps the band before it`); continue; }
      if (b.from > at) seq.push({ len: b.from - at, lo: 0, hi: 0, type: "f", metric: "w", label: "" });
      seq.push({ ...b, len: b.to - b.from });
      at = b.to;
    }
  }
  // Run-length merge: neighbours with the same range, type and label become one.
  const bands = [];
  for (const b of seq) {
    const prev = bands[bands.length - 1];
    if (prev && prev.lo === b.lo && prev.hi === b.hi && prev.type === b.type && prev.metric === b.metric && prev.label === b.label) prev.len += b.len;
    else bands.push({ ...b });
  }
  for (const b of bands) {
    const tail = b.label ? ` ${b.type} ${b.metric} ${b.label}` : b.metric !== "w" ? ` ${b.type} ${b.metric}` : b.type !== "s" ? ` ${b.type}` : "";
    out.push(`B ${fmt(b.len)} ${fmt(b.lo)} ${fmt(b.hi)}${tail}`);
  }

  // Events carry their own position: d = metres along the course, t = seconds of moving time.
  (src.events ?? []).forEach((e, i) => {
    const p = `events[${i}].`;
    const dist = e.at_km != null ? e.at_km * 1000 : e.at_m;
    const time = e.at_min != null ? e.at_min * 60 : e.at_s;
    const type = EVENT_TYPES[e.type ?? "note"];
    if (dist != null && time != null) return errors.push(`${p}give a distance (at_km/at_m) or a time (at_min/at_s), not both`);
    const at = dist ?? time;
    if (!isNum(at) || at < 0) return errors.push(`${p}needs at_km, at_m, at_min or at_s`);
    if (!type) return errors.push(`${p}type must be one of ${Object.keys(EVENT_TYPES).join(", ")}`);
    if (!e.text) return errors.push(`${p}text is required`);
    out.push(`E ${dist != null ? "d" : "t"}${fmt(Math.round(at))} ${type} ${String(e.text).replace(/\s+/g, " ").trim()}`);
  });

  if (errors.length) return { text: null, errors };
  return { text: sealDP1(out.join("\n") + "\n"), errors };
}

/** Parse YAML (or JSON, which is YAML) source text and compile it. */
export function compileYaml(text) {
  let src;
  try { src = load(text); } catch (e) { return { text: null, errors: [`YAML: ${e.reason || e.message}${e.mark ? ` (line ${e.mark.line + 1})` : ""}`] }; }
  return compileSource(src ?? {});
}

// ---------- JSON Schema (for editors: the simulator's CodeMirror and VS Code's YAML extension) ----------

const DOCS = {
  name: "Shown in the field's header.",
  anchor: "What bands are positioned against: time (moving time), distance (elapsed distance) or course (distance along the loaded course). Events carry their own position (at_km or at_min).",
  course_length_m: "Course length in metres (course anchor).",
  "rider.ftp_w": "FTP in watts.", "rider.lt1_w": "LT1 (first lactate threshold) in watts.", "rider.cp_w": "Critical power in watts (if different from FTP).",
  "rider.w_prime_j": "W′ in joules.", "rider.max_hr": "Maximum heart rate.", "rider.weight_kg": "Rider weight in kg.",
  "rider.lowest_gear_chainring": "Teeth on the chainring of your lowest gear. With the cog and wheel size, lets the field tell when you're in your lowest gear (from speed and cadence) and stop ceiling alerts when you can't go easier.",
  "rider.lowest_gear_cog": "Teeth on the largest cog.",
  "rider.wheel_circumference_mm": "Wheel circumference in mm (700x32c is about 2155).",
  "rider.min_cadence_rpm": "The cadence you won't go below. In the lowest gear at or under this (+5), you're gear-limited: no ceiling alerts. Default 60.",
  "terrain_ceilings": "Coach's power ceilings by terrain. Alerts when the average power goes over the ceiling for the terrain you're on.",
  "terrain_ceilings.flat_w": "Ceiling on flat and rolling terrain (W).",
  "terrain_ceilings.climb_w": "Ceiling on climbs (W).",
  "terrain_ceilings.long_climb_w": "Ceiling once a climb has lasted long_climb_after_s (W).",
  "terrain_ceilings.long_climb_after_s": "When a climb becomes a long climb (s). Default 300.",
  "terrain_ceilings.pitch_w": "Allowance on steep pitches where gearing forces more power (W).",
  "terrain_ceilings.pitch_max_s": "How long the pitch allowance lasts per pitch (s). Default 120.",
  "terrain_ceilings.pitch_grade_pct": "Grade that counts as a steep pitch (%). Default 8.",
  "terrain_ceilings.climb_grade_pct": "Grade over 100 m that counts as a climb (%). Default 2.",
  "terrain_ceilings.average_s": "Power averaging compared with the ceiling (s). Default 30.",
  "terrain_ceilings.tolerance_w": "Leeway before alerting (W). The screen still turns red at the ceiling. Default 5.",
  "terrain_ceilings.alert_every_s": "At most one 'over' alert per this many seconds. Default 60.",
  "terrain_ceilings.remind_every_s": "While you stay over, remind this often (s). Default 180.",
  "variability": "Keeps the actionable VI (descents and stops excluded) under max_vi, and nudges HTFU! when you coast where you should pedal.",
  "variability.max_vi": "Target VI. Default 1.2.",
  "variability.window_s": "Rolling window for the surge ceiling (s). Default 1200.",
  "variability.surge_s": "Surge length the ceiling is worked out for (s). Default 30.",
  "variability.warmup_s": "No surge ceiling before this much riding (s). Default 600.",
  "variability.alert_every_s": "At most one surge alert per this many seconds. Default 60.",
  "variability.coasting_below_w": "Power below this counts as coasting (W). Default 10.",
  "variability.downhill_grade_pct": "Grade at or below this is downhill: coasting is fine (%). Default -2.",
  "variability.grade_over_m": "Distance the downhill grade is measured over (m). Default 30.",
  "variability.stopped_below_kmh": "Slower than this counts as stopped (km/h). Default 5.4.",
  "variability.no_htfu_below_kmh": "No HTFU below this speed, e.g. approaching a junction (km/h). Default 15.",
  "variability.braking_ms2": "No HTFU while slowing faster than this (m/s²). Default 0.35.",
  "variability.htfu_after_s": "Seconds of coasting before HTFU!. Default 8.",
  "variability.htfu_every_s": "At most one HTFU! per this many seconds. Default 120.",
  "power_cap": "Hard ceilings regardless of terrain.",
  "power_cap.max_w": "Power ceiling (W).", "power_cap.max_hr": "Heart-rate ceiling (bpm).",
  "power_cap.average_s": "Averaging (s). Default 10.", "power_cap.alert_every_s": "At most one alert per this many seconds. Default 60.",
  "fueling": "Carb prompts by work done (every_kj) or time (every_s). Press LAP when you've eaten.",
  "fueling.carbs_g": "Grams per prompt.", "fueling.every_kj": "Prompt every this many kJ.", "fueling.every_s": "Prompt every this many seconds (instead of kJ).",
  "fueling.acknowledge": "lap: prompt stays until you press LAP. none: prompt and move on.", "fueling.remind_every_s": "Repeat an unacknowledged prompt (s). Default 300.",
  "fueling.hold_grade_pct": "Hold prompts while the grade is this steep, up or down (%). Default 5.",
  "fueling.hold_above_pct_ftp": "Hold prompts while 30 s power is over this % of FTP. Default 90.",
  "fueling.hold_max_s": "A prompt held this long goes out anyway (s). Default 600.",
  carrying: "What you carry to eat and drink. With this, fueling prompts name what to take next (drink carbs or a food) and pace it from your work. Drinks: { type: drink, name, carbs_g_per_l, ml, count }. Food: { type: food, name, carbs_g, count }.",
  "carrying.type": "drink (a carb mix, in bottles) or food (pieces).",
  "carrying.name": "Shown in the prompt, e.g. Dates.", "carrying.carbs_g": "Carbs in one piece of food, g.",
  "carrying.carbs_g_per_l": "Carbs per litre of a drink mix, g.", "carrying.ml": "Volume of one bottle, ml.", "carrying.count": "How many (pieces or bottles). Default 1.",
  "fueling.gulp_ml": "One gulp, ml: drink prompts are counted in gulps. Default 20. Measure it: weigh a bottle, take 10 gulps, weigh again, divide by 10.",
  "fueling.gulps_per_drink": "Gulps at each drink prompt. Sets how often you're prompted: the carbs target decides the total. Default 6.",
  "drinking": "Drink prompts on a timer.", "drinking.every_s": "Prompt every this many seconds.",
  "band_alerts": "How firmly power bands are enforced. Always on when the plan has bands; set keys to change the defaults.",
  "band_alerts.tolerance_w": "Leeway beyond a watts band before it counts as out (W). Default 5.",
  "band_alerts.tolerance_other": "Leeway for heart-rate (bpm) and % FTP bands. Default 2.",
  "band_alerts.quiet_after_entry_s": "No out-of-band alerts this long after entering a band, while the 30 s average catches up (s). Default 30.",
  "band_alerts.outside_for_s": "Seconds in a row outside the band (on the same side) before alerting. Default 15.",
  "band_alerts.above_alert_every_s": "First 'above' alert at most this often (s). Default 60.",
  "band_alerts.above_remind_every_s": "While still above, remind this often (s). Default 180.",
  "band_alerts.below_alert_every_s": "First 'below' alert at most this often (s). Default 120.",
  "band_alerts.below_remind_every_s": "While still below, remind this often (s). Default 300.",
  "band_alerts.quiet_downhill": "No 'below' alerts on descents (grade at or under variability.downhill_grade_pct). Default true.",
};

const num = (path) => ({ type: "number", description: DOCS[path] });

export function jsonSchema() {
  const rules = {};
  for (const [name, r] of Object.entries(RULES)) {
    const props = {};
    for (const k of Object.keys(r.keys)) props[k] = k === "acknowledge" ? { enum: ["lap", "none"], description: DOCS[`${name}.${k}`] }
      : k === "quiet_downhill" ? { type: "boolean", description: DOCS[`${name}.${k}`] } : num(`${name}.${k}`);
    rules[name] = { description: DOCS[name], oneOf: [{ type: "object", additionalProperties: false, properties: props }, { const: "off" }, { const: false }, { const: true }] };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://kashifq.github.io/directeur/spec/directeur.schema.json",
    title: "Directeur rider file or ride plan",
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", description: DOCS.name },
      anchor: { enum: Object.keys(ANCHORS), description: DOCS.anchor },
      course_length_m: num("course_length_m"),
      rider: { type: "object", additionalProperties: false, properties: Object.fromEntries(Object.keys(PARAMS).map((k) => [k, num(`rider.${k}`)])) },
      rules: { type: "object", additionalProperties: false, properties: rules },
      carrying: {
        type: "array", description: DOCS.carrying,
        items: {
          type: "object", additionalProperties: false, required: ["type", "name"],
          properties: {
            type: { enum: ["drink", "food"], description: DOCS["carrying.type"] },
            name: { type: "string", description: DOCS["carrying.name"] },
            carbs_g: num("carrying.carbs_g"), carbs_g_per_l: num("carrying.carbs_g_per_l"),
            ml: num("carrying.ml"), count: { type: "integer", minimum: 1, description: DOCS["carrying.count"] },
          },
        },
      },
      bands: {
        type: "array", description: "Target ranges, one after another. Neighbours with the same range and type are merged when compiled.",
        items: {
          type: "object", additionalProperties: false,
          properties: {
            from_km: { type: "number", description: "Start of the band, km along the course (course or distance anchor)." },
            to_km: { type: "number", description: "End of the band, km along the course." },
            from_m: { type: "number" }, to_m: { type: "number" },
            from_min: { type: "number", description: "Start, minutes of moving time (time anchor)." },
            to_min: { type: "number", description: "End, minutes of moving time (time anchor)." },
            length_m: { type: "number", description: "Sequential bands: length in metres, one after another from the start (course or distance anchor)." },
            length_s: { type: "number", description: "Sequential bands: length in seconds (time anchor)." },
            label: { type: "string", description: "Name shown on the Edge when you reach the band, e.g. a climb's name." },
            low: { type: "number", description: "Lower bound (W, bpm or % FTP)." }, high: { type: "number", description: "Upper bound." },
            type: { enum: Object.keys(BAND_TYPES).filter((t) => t !== "free"), description: "steady, climb, hard or recover." },
            metric: { enum: Object.keys(BAND_METRICS), description: "watts (default), hr or pct_ftp." },
          },
          required: ["low", "high"],
        },
      },
      events: {
        type: "array", description: "One-off alerts at a point in the ride.",
        items: {
          type: "object", additionalProperties: false,
          properties: {
            at_km: { type: "number", description: "A place: km along the course (elapsed distance if no course is loaded)." },
            at_m: { type: "number", description: "A place: metres along the course." },
            at_min: { type: "number", description: "A time: minutes of moving time." },
            at_s: { type: "number", description: "A time: seconds of moving time." },
            type: { enum: Object.keys(EVENT_TYPES) }, text: { type: "string" },
          },
          required: ["text"],
        },
      },
    },
  };
}
