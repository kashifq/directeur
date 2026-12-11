// Directeur reference engine. One tick = one second of timer time (paused time is not ticked).
// This is the behaviour the Connect IQ field must reproduce; keep it plain (arrays, numbers, no libs).

const DEFAULTS = {
  vi: { max: 1.2, win: 1200, spike: 30, warm: 600, cool: 60, coast: 10, desc: -2, gwin: 30, stop: 1.5, slow: 4.2, brake: 0.35, nudge: 8, nudgecool: 120 },
  cap: { avg: 10, cool: 60 },
  ceil: { grade: 2, longs: 300, pitchg: 8, pitchs: 120, avg: 30, tol: 5, cool: 60, repeat: 180 },
  fuel: { g: 30, ack: "lap", remind: 300, holdg: 5, holdw: 90, holdmax: 600 },
  drink: { s: 1200 },
  band: { tol: 5, tolx: 2, settle: 30, sustain: 15, hicool: 60, hirepeat: 180, locool: 120, lorepeat: 300, desc: 1 },
};

const MAX_W = 1500;

function ruleCfg(plan, kind) {
  const r = plan.rules[kind];
  return r && !r.off ? { ...DEFAULTS[kind], ...r } : null;
}

/** Mean of the last n entries of an array (fewer if not available). */
function tailMean(arr, n) {
  const k = Math.min(n, arr.length);
  if (k === 0) return 0;
  let s = 0;
  for (let i = arr.length - k; i < arr.length; i++) s += arr[i];
  return s / k;
}

/** Grade (%) over the last `win` metres of distance. */
class GradeTracker {
  constructor(win) { this.win = win; this.pts = []; }
  push(d, a) {
    if (a == null) return;
    this.pts.push({ d, a });
    while (this.pts.length > 2 && d - this.pts[1].d >= this.win) this.pts.shift();
  }
  grade(d) {
    const p = this.pts[0], last = this.pts[this.pts.length - 1];
    const dd = p ? d - p.d : 0;
    return p && dd > this.win / 3 ? ((last.a - p.a) / dd) * 100 : 0;
  }
}

/** Power history with NP/AP running sums (NP: 4th-power mean of the 30 s rolling average). */
class NPAcc {
  constructor() { this.p = []; this.r4 = []; this.sumP = 0; this.sumR4 = 0; this.nR4 = 0; }
  push(p) {
    this.p.push(p);
    let r4 = NaN;
    if (this.p.length >= 30) { r4 = tailMean(this.p, 30) ** 4; this.sumR4 += r4; this.nR4++; }
    this.r4.push(r4);
    this.sumP += p;
  }
  get ap() { return this.p.length ? this.sumP / this.p.length : 0; }
  get np() { return this.nR4 ? (this.sumR4 / this.nR4) ** 0.25 : null; }
  get vi() { const np = this.np, ap = this.ap; return np && ap > 0 ? np / ap : null; }
}

export class Engine {
  constructor(plan) {
    this.plan = plan;
    this.vi = ruleCfg(plan, "vi");
    this.cap = ruleCfg(plan, "cap");
    this.ceil = ruleCfg(plan, "ceil");
    this.ftp = plan.params.ftp ?? plan.params.cp ?? null;
    // Lowest gear, as metres travelled per crank turn: ring/cog x wheel circumference.
    const P = plan.params;
    this.lowestDev = P.ring && P.cog ? (P.ring / P.cog) * ((P.wheel ?? 2155) / 1000) : null;
    this.minRpm = P.minrpm ?? 60;
    this.gearLimitedAt = -Infinity;
    this.fuel = ruleCfg(plan, "fuel");
    this.drink = ruleCfg(plan, "drink");
    this.band = { ...DEFAULTS.band, ...(plan.rules.band ?? {}) }; // band alerts: always on when there are bands

    this.t = 0;
    // Two power histories:
    //  all  - every second with power: NP/AP as Garmin and TrainingPeaks show them
    //  act  - "actionable" seconds only: moving, and not coasting downhill. The VI rule works on this,
    //         so unavoidable descent coasting (and stops) never count against you.
    this.all = new NPAcc();
    this.act = new NPAcc();
    this.p = this.all.p;  // shorthand: recent power for 3/10/30 s averages, fuel ETA, caps
    this.hr = [];
    this.kj = 0;
    this.gShort = new GradeTracker((this.vi ?? DEFAULTS.vi).gwin); // HTFU: is this a descent right now?
    this.gLong = new GradeTracker(100);                             // ceilings: are we on a climb?
    this.climb = { on: false, start: 0, below: 0, pitch: 0 };
    this.ceilArmed = true;   // alert on going over; re-armed once back under the ceiling
    this.distH = [];      // last 7 distances, for speed and deceleration
    this.coastRun = 0;    // seconds of continuous coasting where you should be pedalling
    this.htfu = 0;
    this.bandIdx = 0;
    this.bandEnteredAt = null;
    this.bandArmed = true;
    this.bandOut = 0;
    this.bandSide = 0;
    this.pending = plan.events.map((e) => ({ ...e, unit: e.unit ?? (plan.anchor === "time" ? "t" : "d") }));
    this.lastAlert = {};  // kind -> t of last alert

    this.gulp = this.fuel?.gulp ?? 20; // ml per gulp: drink prompts are counted in gulps
    this.fuelState = {
      sinceJ: 0, sinceS: 0, totJ: 0, due: false, dueAt: null, lastRemind: null, prompts: 0, eaten: 0, logged: 0, delays: [],
      dose: null, outAt: null, clearS: 15, waitS: 0,
      // Carrying mode: what's left of each supply (bottles pooled per drink).
      pools: plan.supplies?.length ? plan.supplies.map((x) => (x.kind === "l" ? { ...x, ml: x.ml * x.count } : { ...x, left: x.count })) : null,
    };
    this.drinkState = { sinceS: 0, prompts: 0 };
  }

  // Course position: metres along the loaded course (s.course), else elapsed distance.
  position(s) {
    return this.plan.anchor === "time" ? this.t : this.plan.anchor === "course" ? s.course ?? s.dist : s.dist;
  }

  cooled(kind, t, cool) {
    const last = this.lastAlert[kind];
    return last === undefined || t - last >= cool;
  }

  alert(alerts, kind, level, title, text) {
    this.lastAlert[kind] = this.t;
    alerts.push({ t: this.t, kind, level, title, text });
  }

  /**
   * Advance one second.
   * @param {{dist:number, power:number|null, hr:number|null, lap?:boolean}} s
   */
  tick(s) {
    this.t += 1;
    const t = this.t;
    const missing = s.power == null; // power-meter dropout: excluded from AP/NP/VI, like Garmin
    const p = missing ? null : s.power;
    const alerts = [];

    // --- terrain: speed and grade ---
    const vc = this.vi ?? DEFAULTS.vi;
    const D = this.distH;
    D.push(s.dist);
    if (D.length > 7) D.shift();
    const n = D.length;
    // speed over the last 2 s; deceleration = drop vs. the 2 s ending 3 s earlier
    const speed = n > 2 ? (D[n - 1] - D[n - 3]) / 2 : n > 1 ? D[n - 1] - D[n - 2] : 0;
    const speedBefore = n === 7 ? (D[3] - D[1]) / 2 : speed;
    const decel = (speedBefore - speed) / 3;
    this.gShort.push(s.dist, s.alt);
    this.gLong.push(s.dist, s.alt);
    const grade = this.gShort.grade(s.dist);

    const moving = speed >= vc.stop;
    const coasting = !missing && p < vc.coast;
    const downhill = grade <= vc.desc;

    // --- power histories ---
    if (!missing) {
      this.all.push(p);
      this.kj += p / 1000;
      if (moving && !(coasting && downhill)) this.act.push(p);
    }
    if (s.hr != null) this.hr.push(s.hr);

    // Gear-limited: in the lowest gear (speed / cadence ~ lowest development) at low cadence:
    // you can't ride any easier, so ceilings must not nag. Held for 10 s to cover the 30 s average's lag.
    const cad = s.cad ?? null;
    if (this.lowestDev && cad > 20 && speed > 0.5 && speed / (cad / 60) <= this.lowestDev * 1.06 && cad <= this.minRpm + 5) this.gearLimitedAt = t;
    const gearLimited = t - this.gearLimitedAt <= 10;

    // Coasting where you should be pedalling: moving at speed, not downhill, not braking for something.
    const braking = decel > vc.brake || speed < vc.slow;
    this.coastRun = moving && coasting && !downhill && !braking ? this.coastRun + 1 : 0;

    const p3 = tailMean(this.p, 3);
    const p10 = tailMean(this.p, 10);
    const p30 = tailMean(this.p, 30);
    const rideAP = this.all.ap, rideNP = this.all.np;
    const rideVI = this.act.vi;   // the actionable VI: the one the field shows
    const tpVI = this.all.vi;     // what TrainingPeaks will show; for the simulator's summary only

    const frame = {
      t, clock: s.clock ?? null, pos: this.position(s), dist: s.dist, power: p, powerMissing: missing, p3, p10, p30, hr: s.hr ?? null,
      kj: this.kj, rideAP, rideNP, rideVI, tpVI, winVI: null, ceiling: null, viState: "off",
      grade, speed, cad, gearLimited, coastRun: this.coastRun, htfuNow: false, htfu: this.htfu,
      band: null, bandState: null, fuel: null, drink: null, nextEvent: null, lap: !!s.lap, alerts,
    };

    // --- VI rule ---
    // --- cap rule ---
    if (this.cap) {
      const c = this.cap, pa = tailMean(this.p, c.avg);
      if (c.w && pa > c.w && this.cooled("capw", t, c.cool)) this.alert(alerts, "capw", "warn", `Over ${c.w} W`, `${Math.round(pa)} W (${c.avg}s)`);
      if (c.hr && s.hr != null && tailMean(this.hr, c.avg) > c.hr && this.cooled("caphr", t, c.cool))
        this.alert(alerts, "caphr", "warn", `HR over ${c.hr}`, `${s.hr} bpm`);
      frame.capW = c.w ?? null;
      frame.capHR = c.hr ?? null;
    }

    // Inside a band, the band is the instruction: terrain and VI ceilings stand down until it ends.
    this.inBandNow = this.bandCovering(frame.pos) !== null;

    // --- terrain ceilings (coach's caps by terrain) ---
    if (this.ceil) this.evalCeil(frame, alerts, grade);

    // --- VI rule (after ceilings: the VI surge ceiling only shows when it's tighter) ---
    if (this.vi) {
      if (!missing) this.evalVI(frame, alerts);
      else frame.viState = "nopower";
      // HTFU: coasting on the flat or uphill.
      const c = this.vi;
      frame.htfuNow = this.coastRun >= c.nudge;
      if (frame.htfuNow && this.cooled("htfu", t, c.nudgecool)) {
        this.htfu++;
        this.alert(alerts, "htfu", "warn", "HTFU!", `Under ${c.coast} W for ${this.coastRun} s at ${Math.round(speed * 3.6)} km/h`);
      }
      frame.htfu = this.htfu;
    }

    // --- fuel rule (lap = "I ate") ---
    if (this.fuel) this.evalFuel(frame, alerts, s.lap);

    // --- drink rule ---
    if (this.drink) {
      const d = this.drinkState;
      d.sinceS += 1;
      if (d.sinceS >= this.drink.s) {
        d.sinceS = 0; d.prompts += 1;
        this.alert(alerts, "drink", "info", "Drink", "Take a few sips");
      }
      frame.drink = { inS: this.drink.s - d.sinceS, prompts: d.prompts };
    }

    // --- bands ---
    if (this.plan.bands.length) this.evalBands(frame, alerts, s);

    // --- one-off events: each by its own position (d = along the course, t = moving time) ---
    const dpos = s.course ?? s.dist;
    const pos = (e) => (e.unit === "t" ? t : dpos);
    for (const e of this.pending) {
      if (e.fired || pos(e) < e.at) continue;
      e.fired = true;
      if (e.type === "X") this.alert(alerts, "caution", "warn", "Caution", e.text);
      else this.alert(alerts, "event", "info", { T: "Note", E: "Eat", D: "Drink", C: "Control", S: "Shop" }[e.type], e.text);
    }
    this.pending = this.pending.filter((e) => !e.fired);
    // Next event: the soonest, comparing distances via the average speed so far.
    const avgV = t > 60 && s.dist > 0 ? s.dist / t : 6;
    let best = null, bestS = Infinity;
    for (const e of this.pending) {
      const inS = e.unit === "t" ? e.at - t : (e.at - dpos) / avgV;
      if (inS < bestS) { bestS = inS; best = e; }
    }
    if (best) frame.nextEvent = { ...best, in: best.at - pos(best) };

    return frame;
  }

  evalVI(frame, alerts) {
    const c = this.vi, t = this.t;
    const P = this.act.p, R4 = this.act.r4;
    const n = P.length;
    const winStart = Math.max(0, n - c.win);

    // Rolling-window actionable VI (for the simulator's chart).
    let sp = 0, s4 = 0, k4 = 0;
    for (let i = winStart; i < n; i++) { sp += P[i]; if (!Number.isNaN(R4[i])) { s4 += R4[i]; k4++; } }
    const wn = n - winStart;
    frame.winVI = k4 && sp > 0 ? (s4 / k4) ** 0.25 / (sp / wn) : null;

    if (n < c.warm) { frame.viState = "warm"; return; }
    if (this.inBandNow) { frame.viState = "band"; return; }

    // Forward-looking ceiling: the highest steady power for the next `spike` seconds
    // that keeps the window VI (after those seconds) at or below max.
    const keepStart = Math.max(0, n - (c.win - c.spike));
    let ksp = 0, ks4 = 0, kk4 = 0;
    for (let i = keepStart; i < n; i++) { ksp += P[i]; if (!Number.isNaN(R4[i])) { ks4 += R4[i]; kk4++; } }
    const keepN = n - keepStart;
    const last = P.slice(-29);
    const suf = new Array(last.length + 1).fill(0);
    for (let i = last.length - 1; i >= 0; i--) suf[i] = suf[i + 1] + last[i];
    const spike = c.spike;
    const viAt = (W) => {
      let s4h = ks4, kh = kk4;
      for (let k = 1; k <= spike; k++) {
        // 30 s window at hypothetical second k: last (30-k) actual seconds + k seconds at W.
        const actualN = Math.min(Math.max(0, 30 - k), last.length);
        const r = (suf[last.length - actualN] + k * W) / (actualN + k);
        s4h += r ** 4; kh++;
      }
      const ap = (ksp + spike * W) / (keepN + spike);
      return ap > 0 ? (s4h / kh) ** 0.25 / ap : Infinity;
    };

    // VI(W) is roughly U-shaped: find its minimum, then the largest W to the right that stays <= max.
    let a = 0, b = MAX_W;
    const g = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 30; i++) {
      const x1 = b - g * (b - a), x2 = a + g * (b - a);
      if (viAt(x1) < viAt(x2)) b = x2; else a = x1;
    }
    const wMin = (a + b) / 2;
    if (viAt(wMin) > c.max) {
      // Already over and no 30 s effort fixes it: no ceiling, never "push harder". Just ride steady.
      frame.viState = "over";
      return;
    }
    let lo = wMin, hi = MAX_W;
    if (viAt(hi) <= c.max) { frame.viState = "ok"; return; }
    for (let i = 0; i < 25; i++) { const m = (lo + hi) / 2; if (viAt(m) <= c.max) lo = m; else hi = m; }
    // Only a ceiling you could actually hit is worth showing: at or below CP (or the cap rule).
    const limit = Math.min(this.cap?.w ?? Infinity, frame.terrain?.w ?? Infinity, this.ftp ?? Infinity);
    const ceil = Math.floor(lo);
    if (ceil > limit || !Number.isFinite(limit) && ceil > 2.5 * this.act.ap) { frame.viState = "ok"; return; }
    frame.ceiling = ceil;
    frame.viState = frame.p30 > frame.ceiling && !frame.gearLimited ? "spike" : "ok";
    if (frame.viState === "spike" && this.cooled("vispike", t, c.cool))
      this.alert(alerts, "vispike", "warn", "Ease off", `Keep 30s under ${frame.ceiling} W`);
  }

  // The band covering pos (not free riding), or null. Doesn't move the band pointer.
  bandCovering(pos) {
    const bands = this.plan.bands;
    let i = this.bandIdx;
    while (i < bands.length - 1 && pos > bands[i].to) i++;
    const b = bands[i];
    return b && pos > b.from && pos <= b.to && b.flag !== "f" ? b : null;
  }

  evalBands(frame, alerts, s) {
    const bands = this.plan.bands, t = this.t, pos = frame.pos;
    const prevIdx = this.bandIdx;
    // A band covers (from, to]: pos is the position after this tick (the first tick is t = 1).
    while (this.bandIdx < bands.length - 1 && pos > bands[this.bandIdx].to) this.bandIdx++;
    const b = bands[this.bandIdx];
    const inBand = pos > b.from && pos <= b.to && b.flag !== "f";
    const unitLen = (len) => (this.plan.anchor === "time" ? `${Math.round(len / 60)} min` : `${(len / 1000).toFixed(1)} km`);
    const unitW = (m) => (m === "hr" ? "bpm" : m === "pcp" ? "% FTP" : "W");
    if (inBand) {
      frame.band = b;
      if (this.bandEnteredAt === null || this.bandIdx !== prevIdx) {
        this.bandEnteredAt = t;
        this.bandArmed = true;
        this.alert(alerts, "band", "info", b.label || { s: "Steady", c: "Climb", h: "Hard", r: "Recover" }[b.flag], `${b.lo}–${b.hi} ${unitW(b.metric)} for ${unitLen(b.to - b.from)}`);
      }
      // 30 s power (or HR) against the band; no out-of-band alerts in the first 30 s (the average is still catching up).
      const v = b.metric === "hr" ? s.hr : b.metric === "pcp" ? (this.ftp ? (frame.p30 / this.ftp) * 100 : null) : frame.p30;
      frame.bandState = v == null || frame.powerMissing ? null : v < b.lo ? "under" : v > b.hi ? (frame.gearLimited ? "in" : "over") : "in";
      if (frame.bandState === "in") this.bandArmed = true;
      const bc = this.band, settled = t - this.bandEnteredAt >= bc.settle, tol = b.metric === "w" ? bc.tol : bc.tolx;
      // Only a sustained miss counts: `sustain` s in a row beyond the leeway on the same side.
      // Never "above" when gear-limited; never "below" while HTFU is showing, or downhill (unless desc=0).
      const downhill = frame.grade <= (this.vi ?? DEFAULTS.vi).desc;
      const side = v == null || frame.powerMissing ? 0 : v > b.hi + tol && !frame.gearLimited ? 1 : v < b.lo - tol && !frame.htfuNow && !(bc.desc && downhill) ? -1 : 0;
      this.bandOut = side !== 0 && side === this.bandSide ? this.bandOut + 1 : side !== 0 ? 1 : 0;
      this.bandSide = side;
      if (settled && this.bandOut >= bc.sustain) {
        if (side === 1 && this.cooled("bandhi", t, this.bandArmed ? bc.hicool : bc.hirepeat)) {
          this.bandArmed = false;
          this.alert(alerts, "bandhi", "warn", `Above ${b.hi} ${unitW(b.metric)}`, `${b.label ? b.label + " · " : ""}${Math.round(v)} now`);
        } else if (side === -1 && this.cooled("bandlo", t, this.bandArmed ? bc.locool : bc.lorepeat)) {
          this.bandArmed = false;
          this.alert(alerts, "bandlo", "warn", `Below ${b.lo} ${unitW(b.metric)}`, `${b.label ? b.label + " · " : ""}${Math.round(v)} now`);
        }
      }
    } else {
      this.bandEnteredAt = null;
    }
    // Next band ahead (not free), to show "in 1.2 km: Sally Gap 150–160".
    for (let i = inBand ? this.bandIdx + 1 : this.bandIdx; i < bands.length; i++) {
      if (bands[i].flag === "f" || bands[i].from < pos) continue;
      frame.nextBand = { ...bands[i], in: bands[i].from - pos };
      break;
    }
  }

  evalCeil(frame, alerts, shortGrade) {
    const c = this.ceil, t = this.t, cl = this.climb;
    const g = this.gLong.grade(frame.dist);
    // Climb detection with hysteresis: on at >= grade %, off after 15 s below (grade - 1) %.
    if (!cl.on && g >= c.grade) { cl.on = true; cl.start = t; cl.below = 0; }
    else if (cl.on) { cl.below = g < c.grade - 1 ? cl.below + 1 : 0; if (cl.below >= 15) cl.on = false; }
    // Steep pitch allowance: up to `pitchs` seconds per pitch at `pitchg` % or steeper.
    cl.pitch = cl.on && shortGrade >= c.pitchg ? cl.pitch + 1 : 0;
    const kind = !cl.on ? "flat" : c.pitch && cl.pitch > 0 && cl.pitch <= c.pitchs ? "pitch" : t - cl.start >= c.longs && c.long ? "long" : "climb";
    // long and pitch fall back to the climb ceiling; flat and climb stand alone (no ceiling if unset).
    const w = kind === "long" || kind === "pitch" ? c[kind] ?? c.climb : c[kind];
    if (w == null || this.inBandNow) return;
    frame.terrain = { kind, w, grade: g };
    const pa = tailMean(this.p, c.avg);
    frame.overCeil = !frame.powerMissing && pa > w && !frame.gearLimited;
    if (frame.gearLimited && pa > w) this.gearLimitedOver = (this.gearLimitedOver ?? 0) + 1;
    if (!frame.powerMissing && pa <= w) this.ceilArmed = true;
    const over = frame.overCeil && pa > w + c.tol;
    // Alert once on going over; while still over, remind every `repeat` s. The screen stays red meanwhile.
    if (over && (this.ceilArmed ? this.cooled("ceil", t, c.cool) : this.cooled("ceil", t, c.repeat))) {
      this.ceilArmed = false;
      const label = { flat: "flat", climb: "climb", long: "long climb", pitch: "steep pitch" }[kind];
      this.alert(alerts, "ceil", "warn", `Over ${w} W`, `${label} ceiling · ${Math.round(pa)} W (${c.avg}s)`);
    }
  }

  /**
   * Fueling. Two modes:
   *  - chunks (no supplies): "Eat g g" every `kj` kJ (or `s` ticks).
   *  - carrying (the plan lists supplies): one carb balance, target = g per kJ (or per tick) of work so far,
   *    minus what you've logged. The next dose comes from whatever you have the most carbs left in:
   *    a drink of `gulps` gulps (`gulp` ml each), or one piece of food.
   *    It is prompted once you're 80% of that dose behind.
   * Either way LAP means "yes": it logs the prompt that is due. LAP with nothing due does nothing.
   */
  evalFuel(frame, alerts, lap) {
    const c = this.fuel, f = this.fuelState, t = this.t;
    // Whole joules (no float drift). During a dropout, estimate from the last 600 samples.
    const j = frame.powerMissing ? Math.round(tailMean(this.p, 600)) : frame.power;
    f.sinceJ += j; f.totJ += j;
    f.sinceS += 1;
    const byKj = c.kj !== undefined;
    const ack = c.ack === "lap";
    // Hold prompts while you're busy (steep up or down, or working hard); prompt 15 s after it eases.
    // A prompt held `holdmax` s goes out anyway (a long steep climb still needs fuel).
    const busy = Math.abs(frame.grade) >= c.holdg || (this.ftp != null && !frame.powerMissing && frame.p30 > (c.holdw / 100) * this.ftp);
    f.clearS = busy ? 0 : f.clearS + 1;
    const gate = (wanted) => {
      if (!wanted) return false;
      if (f.clearS >= 15 || f.waitS >= c.holdmax) { f.waitS = 0; return true; }
      f.waitS += 1;
      return false;
    };

    if (lap && ack && f.due) {
      f.eaten += 1;
      f.delays.push(t - f.dueAt);
      const d = f.dose;
      if (d) {
        f.logged += d.g;
        if (d.src.kind === "l") d.src.ml -= d.gulps * this.gulp; else d.src.left -= 1;
      } else f.logged += c.g;
      f.sinceJ = 0; f.sinceS = 0; f.due = false; f.dueAt = null; f.lastRemind = null; f.waitS = 0;
      alerts.push({ t, kind: "ate", level: "info", title: "Logged", text: d ? `${Math.round(d.g)} g · ${d.src.name}` : `${c.g} g carbs` });
    }

    const pw = tailMean(this.p, 600), etaOk = this.p.length >= 120 && pw > 5;
    const promptText = (d) => (d.src.kind === "l" ? `${d.gulps} gulps · ${Math.round(d.g)} g` : `${Math.round(d.g)} g`);
    const promptTitle = (d) => (d.src.kind === "l" ? "Drink carbs" : `Eat ${d.src.name}`);

    if (f.pools) {
      // ---- carrying mode ----
      const rate = byKj ? c.g / (c.kj * 1000) : c.g / (c.s ?? 3600); // g per joule, or g per tick
      const target = rate * (byKj ? f.totJ : t);
      const behind = target - f.logged;
      if (!f.due) {
        // Next dose: from the supply with the most carbs left.
        let best = null, bestG = 0;
        for (const src of f.pools) {
          const left = src.kind === "l" ? (src.ml >= this.gulp ? (src.ml * src.gpl) / 1000 : 0) : src.left * src.g;
          if (left > bestG) { bestG = left; best = src; }
        }
        if (best?.kind === "l") {
          const perGulp = (this.gulp * best.gpl) / 1000;
          const gulps = Math.max(1, Math.min(Math.floor(best.ml / this.gulp), c.gulps ?? 6));
          f.dose = { src: best, gulps, g: gulps * perGulp };
        } else f.dose = best ? { src: best, gulps: 0, g: best.g } : null;
        if (gate(f.dose && behind >= 0.8 * f.dose.g)) {
          f.prompts += 1;
          if (ack) { f.due = true; f.dueAt = t; f.lastRemind = t; }
          this.alert(alerts, "fuel", "warn", promptTitle(f.dose), promptText(f.dose));
          if (!ack) { // no acknowledgement: count it as taken
            f.eaten += 1; f.logged += f.dose.g;
            if (f.dose.src.kind === "l") f.dose.src.ml -= f.dose.gulps * this.gulp; else f.dose.src.left -= 1;
            f.due = false;
          }
        } else if (gate(!f.dose && behind >= 15 && !f.outAt)) {
          f.outAt = t;
          this.alert(alerts, "fuel", "warn", "Out of carbs", `${Math.round(behind)} g behind`);
        }
      } else if (gate(t - f.lastRemind >= c.remind)) {
        f.lastRemind = t;
        this.alert(alerts, "fuel", "warn", promptTitle(f.dose), `Overdue ${Math.round((t - f.dueAt) / 60)} min · ${promptText(f.dose)}`);
      }
      const leftG = f.pools.reduce((a, p) => a + (p.kind === "l" ? (p.ml * p.gpl) / 1000 : p.left * p.g), 0);
      let toGo = null, eta = null;
      if (!f.due && f.dose) {
        const need = Math.max(0, 0.8 * f.dose.g - behind);
        if (byKj) { toGo = need / rate / 1000; eta = etaOk ? (toGo * 1000) / pw : null; } else { toGo = need / rate; eta = toGo; }
      }
      frame.fuel = {
        mode: "carry", due: f.due, overdueS: f.due ? t - f.dueAt : 0, dose: f.dose && { name: f.dose.src.name, kind: f.dose.src.kind, gulps: f.dose.gulps, g: Math.round(f.dose.g) },
        toGo, unit: byKj ? "kJ" : "s", eta, behind, logged: f.logged, leftG, out: !f.dose, prompts: f.prompts, eaten: f.eaten,
      };
      return;
    }

    // ---- chunks mode ----
    const reached = byKj ? f.sinceJ >= c.kj * 1000 : f.sinceS >= c.s;
    if (!f.due && gate(reached)) {
      f.prompts += 1;
      if (ack) { f.due = true; f.dueAt = t; f.lastRemind = t; }
      else { f.sinceJ = 0; f.sinceS = 0; f.eaten += 1; f.logged += c.g; }
      this.alert(alerts, "fuel", "warn", `Eat ${c.g} g`, ack ? "Press LAP when done" : "");
    } else if (f.due && gate(t - f.lastRemind >= c.remind)) {
      f.lastRemind = t;
      this.alert(alerts, "fuel", "warn", `Eat ${c.g} g`, `Overdue ${Math.round((t - f.dueAt) / 60)} min, press LAP when done`);
    }
    let eta = null, toGo = null;
    if (!f.due) {
      if (byKj) { toGo = c.kj - f.sinceJ / 1000; eta = etaOk ? (toGo * 1000) / pw : null; }
      else { toGo = c.s - f.sinceS; eta = toGo; }
    }
    frame.fuel = { mode: "chunks", due: f.due, overdueS: f.due ? t - f.dueAt : 0, toGo, unit: byKj ? "kJ" : "s", eta, g: c.g, logged: f.logged, prompts: f.prompts, eaten: f.eaten };
  }

  stats() {
    const f = this.fuelState;
    return {
      fuelPrompts: f.prompts, fuelEaten: f.eaten, carbsG: Math.round(f.logged),
      carriedG: f.pools ? Math.round((this.plan.supplies ?? []).reduce((a, x) => a + (x.kind === "l" ? (x.gpl * x.ml * x.count) / 1000 : x.g * x.count), 0)) : null,
      leftG: f.pools ? Math.round(f.pools.reduce((a, p) => a + (p.kind === "l" ? (p.ml * p.gpl) / 1000 : p.left * p.g), 0)) : null,
      outOfCarbsAt: f.outAt,
      avgFuelDelayS: f.delays.length ? f.delays.reduce((a, b) => a + b, 0) / f.delays.length : null,
      drinkPrompts: this.drinkState.prompts,
    };
  }
}

/**
 * Run a whole ride through a plan.
 * @param plan parsed DP1 plan
 * @param samples [{dist, power, hr, alt, lap}] one per timer second
 * @param opts.autoAckS if set, simulate pressing LAP this many seconds after each fuel prompt
 */
export function runPlan(plan, samples, opts = {}) {
  const eng = new Engine(plan);
  const frames = [], alerts = [];
  let pendingAck = null;
  for (const s of samples) {
    let lap = !!s.lap;
    if (pendingAck !== null && eng.t + 1 >= pendingAck) { lap = true; pendingAck = null; }
    const fr = eng.tick({ ...s, lap });
    for (const a of fr.alerts) {
      alerts.push(a);
      if (a.kind === "fuel" && opts.autoAckS != null && pendingAck === null && eng.fuelState.due) pendingAck = eng.t + opts.autoAckS;
    }
    frames.push(fr);
  }
  const last = frames[frames.length - 1];
  return {
    frames, alerts,
    stats: {
      seconds: eng.t, kj: eng.kj, rideAP: last?.rideAP ?? 0, rideNP: last?.rideNP ?? null,
      rideVI: last?.rideVI ?? null, tpVI: last?.tpVI ?? null,
      surgeAlerts: alerts.filter((a) => a.kind === "vispike").length, htfu: eng.htfu,
      ceilAlerts: alerts.filter((a) => a.kind === "ceil").length,
      bandAlerts: alerts.filter((a) => a.kind === "bandhi" || a.kind === "bandlo").length,
      gearLimitedOverS: eng.gearLimitedOver ?? 0,
      ...eng.stats(),
    },
  };
}
