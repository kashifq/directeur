// The Directeur engine: a port of engine/engine.js (the reference), one tick per second of timer time.
// Differences are only in how history is kept: fixed-size rings with running sums instead of growing arrays,
// so memory stays flat on a 20-hour ride. The numbers are the same (sums kept as Doubles).
import Toybox.Lang;
import Toybox.Math;

// Mean of the last `size` values pushed (fewer while filling).
class Avg {
    var buf as Array;
    var size as Number;
    var n as Number = 0;
    var i as Number = 0;
    var sum = 0.0d;

    function initialize(size as Number) {
        self.size = size < 1 ? 1 : size;
        buf = new [self.size];
    }

    function push(v as Numeric) as Void {
        if (n == size) { sum -= buf[i]; } else { n++; }
        buf[i] = v;
        sum += v;
        i = (i + 1) % size;
    }

    function mean() as Double {
        return n == 0 ? 0.0d : sum / n;
    }
}

// NP / AP accumulator. NP: 4th-power mean of the 30-sample rolling mean, from the 30th sample on.
class NPAcc {
    var n as Number = 0;
    var sumP = 0.0d;
    var sumR4 = 0.0d;
    var nR4 as Number = 0;
    var r30 as Avg;

    function initialize() {
        r30 = new Avg(30);
    }

    // Returns this sample's r^4, or -1 before 30 samples.
    function push(p as Numeric) as Double {
        n++;
        sumP += p;
        r30.push(p);
        if (n < 30) { return -1.0d; }
        var m = r30.mean();
        var r4 = m * m * m * m;
        sumR4 += r4;
        nR4++;
        return r4;
    }

    function ap() as Double { return n > 0 ? sumP / n : 0.0d; }
    function np() as Double or Null { return nR4 > 0 ? Math.pow(sumR4 / nR4, 0.25d) as Double : null; }
    function vi() as Double or Null {
        var npv = np(), apv = ap();
        return npv != null && apv > 0 ? npv / apv : null;
    }
}

// The last `win` actionable samples (power and r^4), with running sums over the last `win`
// and over the last `keep` = win - spike: what the VI surge ceiling needs.
class ActWindow {
    var win as Number;
    var keep as Number;
    var pa as Array;
    var ra as Array;
    var n as Number = 0;
    var sp = 0.0d; var s4 = 0.0d; var k4 as Number = 0;
    var ksp = 0.0d; var ks4 = 0.0d; var kk4 as Number = 0;

    function initialize(win as Number, spike as Number) {
        self.win = win;
        keep = win - spike;
        pa = new [win];
        ra = new [win];
    }

    function push(p as Numeric, r4 as Double) as Void {
        var idx = n % win;
        if (n >= win) {
            sp -= pa[idx];
            if (ra[idx] >= 0) { s4 -= ra[idx]; k4--; }
        }
        if (n >= keep) {
            var j = (n - keep) % win;
            ksp -= pa[j];
            if (ra[j] >= 0) { ks4 -= ra[j]; kk4--; }
        }
        pa[idx] = p;
        ra[idx] = r4;
        sp += p; ksp += p;
        if (r4 >= 0) { s4 += r4; k4++; ks4 += r4; kk4++; }
        n++;
    }

    // Sum of the last k samples (k <= 29).
    function tailSum(k as Number) as Double {
        var s = 0.0d;
        for (var j = 1; j <= k; j++) { s += pa[(n - j) % win]; }
        return s;
    }
}

// Grade (%) over the last `win` metres. Keeps at most 256 points (a long stop with the timer running).
class GradeTracker {
    var win as Numeric;
    var d as Array; var a as Array;
    var head as Number = 0; var cnt as Number = 0;
    const CAP = 256;

    function initialize(win as Numeric) {
        self.win = win;
        d = new [CAP]; a = new [CAP];
    }

    function at(k as Number) as Number { return (head + k) % CAP; }

    function push(dist as Numeric, alt as Numeric or Null) as Void {
        if (alt == null) { return; }
        if (cnt == CAP) { head = (head + 1) % CAP; cnt--; }
        var j = at(cnt);
        d[j] = dist; a[j] = alt;
        cnt++;
        while (cnt > 2 && dist - d[at(1)] >= win) { head = (head + 1) % CAP; cnt--; }
    }

    function grade(dist as Numeric) as Float {
        if (cnt == 0) { return 0.0; }
        var p0 = at(0), pl = at(cnt - 1);
        var dd = dist - d[p0];
        return dd > win / 3.0 ? (((a[pl] - a[p0]).toDouble() / dd) * 100).toFloat() : 0.0;
    }
}

class Engine {
    // Defaults, as engine/engine.js DEFAULTS.
    static const DEF_VI = { "max" => 1.2, "win" => 1200, "spike" => 30, "warm" => 600, "cool" => 60, "coast" => 10, "desc" => -2, "gwin" => 30, "stop" => 1.5, "slow" => 4.2, "brake" => 0.35, "nudge" => 8, "nudgecool" => 120 };
    static const DEF_CAP = { "avg" => 10, "cool" => 60 };
    static const DEF_CEIL = { "grade" => 2, "longs" => 300, "pitchg" => 8, "pitchs" => 120, "avg" => 30, "tol" => 5, "cool" => 60, "repeat" => 180 };
    static const DEF_FUEL = { "g" => 30, "ack" => "lap", "remind" => 300, "holdg" => 5, "holdw" => 90, "holdmax" => 600 };
    static const DEF_DRINK = { "s" => 1200 };
    static const DEF_BAND = { "tol" => 5, "tolx" => 2, "settle" => 30, "sustain" => 15, "hicool" => 60, "hirepeat" => 180, "locool" => 120, "lorepeat" => 300, "desc" => 1 };
    const MAX_W = 1500.0;

    var plan as Dictionary;
    var vi, cap, ceil, fuel, drink, band;
    var ftp, lowestDev, minRpm;
    var t as Number = 0;
    var all as NPAcc; var act as NPAcc;
    var actWin;
    var a3, a10, a30, a600, aCeil, aCap, aHR;
    var kj = 0.0d;
    var gShort as GradeTracker; var gLong as GradeTracker;
    var climbOn = false, climbStart = 0, climbBelow = 0, climbPitch = 0;
    var ceilArmed = true;
    var distH as Array = [];
    var coastRun = 0, htfu = 0;
    var gearLimitedAt = -1000000;
    var bandIdx = 0, bandEnteredAt = null, bandArmed = true, bandOut = 0, bandSide = 0;
    var pending as Array;
    var lastAlert as Dictionary = {};
    // fuel
    var gulp;
    var fSinceJ = 0, fSinceS = 0, fTotJ = 0, fDue = false, fDueAt = null, fLastRemind = null, fPrompts = 0, fEaten = 0, fLogged = 0.0d;
    var fDose = null, fOutAt = null, pools = null, fClearS = 15, fWaitS = 0;
    var drinkSince = 0, drinkPrompts = 0;
    var alerts as Array = [];
    var inBandNow = false;

    function cfg(kind as String, defs as Dictionary) as Dictionary or Null {
        var r = (plan["rules"] as Dictionary)[kind] as Dictionary?;
        if (r == null || r["off"] != null) { return null; }
        var out = {} as Dictionary;
        var ks = defs.keys();
        for (var i = 0; i < ks.size(); i++) { out[ks[i]] = defs[ks[i]]; }
        ks = r.keys();
        for (var i = 0; i < ks.size(); i++) { out[ks[i]] = r[ks[i]]; }
        return out;
    }

    function initialize(plan as Dictionary) {
        self.plan = plan;
        vi = cfg("vi", DEF_VI);
        cap = cfg("cap", DEF_CAP);
        ceil = cfg("ceil", DEF_CEIL);
        fuel = cfg("fuel", DEF_FUEL);
        drink = cfg("drink", DEF_DRINK);
        var b = cfg("band", DEF_BAND);
        band = b != null ? b : DEF_BAND;
        var P = plan["params"] as Dictionary;
        ftp = P["ftp"] != null ? P["ftp"] : P["cp"];
        lowestDev = P["ring"] != null && P["cog"] != null ? (P["ring"].toFloat() / P["cog"]) * ((P["wheel"] != null ? P["wheel"] : 2155) / 1000.0) : null;
        minRpm = P["minrpm"] != null ? P["minrpm"] : 60;

        all = new NPAcc();
        act = new NPAcc();
        var vc = vi != null ? vi : DEF_VI;
        actWin = vi != null ? new ActWindow(vi["win"].toNumber(), vi["spike"].toNumber()) : null;
        a3 = new Avg(3); a10 = new Avg(10); a30 = new Avg(30); a600 = new Avg(600);
        aCeil = new Avg(ceil != null ? ceil["avg"].toNumber() : 30);
        aCap = new Avg(cap != null ? cap["avg"].toNumber() : 10);
        aHR = new Avg(cap != null ? cap["avg"].toNumber() : 10);
        gShort = new GradeTracker(vc["gwin"]);
        gLong = new GradeTracker(100);

        pending = [];
        var evs = plan["events"] as Array;
        for (var i = 0; i < evs.size(); i++) { pending.add(evs[i]); }

        gulp = fuel != null && fuel["gulp"] != null ? fuel["gulp"] : 20;
        var sup = plan["supplies"] as Array;
        if (sup.size() > 0) {
            pools = [];
            for (var i = 0; i < sup.size(); i++) {
                var x = sup[i];
                if (x["kind"].equals("l")) {
                    pools.add({ "kind" => "l", "gpl" => x["gpl"], "ml" => x["ml"] * x["count"], "name" => x["name"] });
                } else {
                    pools.add({ "kind" => "s", "g" => x["g"], "left" => x["count"], "name" => x["name"] });
                }
            }
        }
    }

    function cooled(kind as String, cool as Numeric) as Boolean {
        var last = lastAlert[kind];
        return last == null || t - last >= cool;
    }

    function alert(kind as String, level as String, title as String, text as String) as Void {
        lastAlert[kind] = t;
        alerts.add({ "t" => t, "kind" => kind, "level" => level, "title" => title, "text" => text });
    }

    function position(s as Dictionary) as Numeric {
        var a = plan["anchor"];
        if (a.equals("time")) { return t; }
        if (a.equals("course") && s["course"] != null) { return s["course"]; }
        return s["dist"];
    }

    // One second. s: { dist, alt, power (null = dropout), hr, cad, lap, course (metres along the course, or null) }.
    // Returns the frame the screen draws; frame["alerts"] holds this tick's alerts.
    function tick(s as Dictionary) as Dictionary {
        t++;
        alerts = [];
        var missing = s["power"] == null;
        var p = missing ? null : s["power"];
        var vc = vi != null ? vi : DEF_VI;

        // Speed over the last 2 s; deceleration = drop vs. the 2 s ending 3 s earlier.
        distH.add(s["dist"]);
        if (distH.size() > 7) { distH = distH.slice(1, null); }
        var n = distH.size();
        var speed = n > 2 ? (distH[n - 1] - distH[n - 3]) / 2.0 : n > 1 ? (distH[n - 1] - distH[n - 2]).toFloat() : 0.0;
        var speedBefore = n == 7 ? (distH[3] - distH[1]) / 2.0 : speed;
        var decel = (speedBefore - speed) / 3.0;
        gShort.push(s["dist"], s["alt"]);
        gLong.push(s["dist"], s["alt"]);
        var grade = gShort.grade(s["dist"]);

        var moving = speed >= vc["stop"];
        var coasting = !missing && p < vc["coast"];
        var downhill = grade <= vc["desc"];

        if (!missing) {
            all.push(p);
            a3.push(p); a10.push(p); a30.push(p); a600.push(p); aCeil.push(p); aCap.push(p);
            kj += p / 1000.0d;
            if (moving && !(coasting && downhill)) {
                var r4 = act.push(p);
                if (actWin != null) { actWin.push(p, r4); }
            }
        }
        if (s["hr"] != null) { aHR.push(s["hr"]); }

        var cad = s["cad"];
        if (lowestDev != null && cad != null && cad > 20 && speed > 0.5 && speed / (cad / 60.0) <= lowestDev * 1.06 && cad <= minRpm + 5) { gearLimitedAt = t; }
        var gearLimited = t - gearLimitedAt <= 10;

        var braking = decel > vc["brake"] || speed < vc["slow"];
        coastRun = moving && coasting && !downhill && !braking ? coastRun + 1 : 0;

        var frame = {
            "t" => t, "pos" => position(s), "dist" => s["dist"], "power" => p, "powerMissing" => missing,
            "p3" => a3.mean(), "p10" => a10.mean(), "p30" => a30.mean(), "hr" => s["hr"],
            "kj" => kj, "rideAP" => all.ap(), "rideNP" => all.np(), "rideVI" => act.vi(),
            "ceiling" => null, "viState" => "off", "grade" => grade, "speed" => speed, "cad" => cad,
            "gearLimited" => gearLimited, "coastRun" => coastRun, "htfuNow" => false, "htfu" => htfu,
            "terrain" => null, "overCeil" => false, "band" => null, "bandState" => null, "nextBand" => null,
            "fuel" => null, "drink" => null, "nextEvent" => null, "capW" => null
        } as Dictionary;

        if (cap != null) {
            var pa = aCap.mean();
            if (cap["w"] != null && pa > cap["w"] && cooled("capw", cap["cool"])) { alert("capw", "warn", "Over " + cap["w"] + " W", rnd(pa) + " W (" + cap["avg"] + "s)"); }
            if (cap["hr"] != null && s["hr"] != null && aHR.mean() > cap["hr"] && cooled("caphr", cap["cool"])) { alert("caphr", "warn", "HR over " + cap["hr"], s["hr"] + " bpm"); }
            frame["capW"] = cap["w"];
        }

        // Inside a band, the band is the instruction: terrain and VI ceilings stand down until it ends.
        inBandNow = bandCovering(frame["pos"]) != null;

        if (ceil != null) { evalCeil(frame, grade); }

        if (vi != null) {
            if (!missing) { evalVI(frame); } else { frame["viState"] = "nopower"; }
            frame["htfuNow"] = coastRun >= vi["nudge"];
            if (frame["htfuNow"] && cooled("htfu", vi["nudgecool"])) {
                htfu++;
                alert("htfu", "warn", "HTFU!", "Under " + vi["coast"] + " W for " + coastRun + " s at " + rnd(speed * 3.6) + " km/h");
            }
            frame["htfu"] = htfu;
        }

        if (fuel != null) { evalFuel(frame, s["lap"] == true); }

        if (drink != null) {
            drinkSince++;
            if (drinkSince >= drink["s"]) {
                drinkSince = 0; drinkPrompts++;
                alert("drink", "info", "Drink", "Take a few sips");
            }
            frame["drink"] = { "inS" => drink["s"] - drinkSince };
        }

        if ((plan["bands"] as Array).size() > 0) { evalBands(frame, s); }

        // Events: d = course position (elapsed distance without a course), t = timer seconds.
        var dpos = s["course"] != null ? s["course"] : s["dist"];
        var keep = [];
        for (var i = 0; i < pending.size(); i++) {
            var e = pending[i];
            var at = e["unit"].equals("t") ? t : dpos;
            if (at >= e["at"]) {
                var tt = e["type"];
                var title = tt.equals("E") ? "Eat" : tt.equals("D") ? "Drink" : tt.equals("C") ? "Control" : tt.equals("S") ? "Shop" : "Note";
                if (tt.equals("X")) { alert("caution", "warn", "Caution", e["text"]); } else { alert("event", "info", title, e["text"]); }
            } else {
                keep.add(e);
            }
        }
        pending = keep;
        var avgV = t > 60 && s["dist"] > 0 ? s["dist"] / t.toFloat() : 6.0;
        var best = null, bestS = 0.0;
        for (var i = 0; i < pending.size(); i++) {
            var e = pending[i];
            var inS = e["unit"].equals("t") ? e["at"] - t : (e["at"] - dpos) / avgV;
            if (best == null || inS < bestS) { bestS = inS; best = e; }
        }
        if (best != null) {
            frame["nextEvent"] = { "type" => best["type"], "text" => best["text"], "unit" => best["unit"], "in" => best["at"] - (best["unit"].equals("t") ? t : dpos) };
        }

        frame["alerts"] = alerts;
        return frame;
    }

    function evalVI(frame as Dictionary) as Void {
        var c = vi;
        var n = act.n;
        if (n < c["warm"]) { frame["viState"] = "warm"; return; }
        if (inBandNow) { frame["viState"] = "band"; return; }
        var w = actWin;
        var spike = c["spike"].toNumber();
        var keepN = n < w.keep ? n : w.keep;
        var ksp = w.ksp, ks4 = w.ks4, kk4 = w.kk4;
        var lastLen = n < 29 ? n : 29;
        // Per hypothetical second k: the 30 s window holds the last actualN real samples + k at W.
        var A = new [spike + 1], B = new [spike + 1];
        for (var k = 1; k <= spike; k++) {
            var actualN = 30 - k;
            if (actualN < 0) { actualN = 0; }
            if (actualN > lastLen) { actualN = lastLen; }
            A[k] = w.tailSum(actualN);
            B[k] = actualN + k;
        }
        var maxVi = c["max"];

        // VI after `spike` seconds at W.
        // (Inline closures aren't available; viAt is a method taking the precomputed terms.)
        var a = 0.0d, b = MAX_W.toDouble();
        var g = (Math.sqrt(5) - 1) / 2;
        for (var i = 0; i < 30; i++) {
            var x1 = b - g * (b - a), x2 = a + g * (b - a);
            if (viAt(x1, A, B, spike, ksp, ks4, kk4, keepN) < viAt(x2, A, B, spike, ksp, ks4, kk4, keepN)) { b = x2; } else { a = x1; }
        }
        var wMin = (a + b) / 2;
        if (viAt(wMin, A, B, spike, ksp, ks4, kk4, keepN) > maxVi) { frame["viState"] = "over"; return; }
        var lo = wMin, hi = MAX_W.toDouble();
        if (viAt(hi, A, B, spike, ksp, ks4, kk4, keepN) <= maxVi) { frame["viState"] = "ok"; return; }
        for (var i = 0; i < 25; i++) {
            var m = (lo + hi) / 2;
            if (viAt(m, A, B, spike, ksp, ks4, kk4, keepN) <= maxVi) { lo = m; } else { hi = m; }
        }
        // Only a ceiling you could actually hit is worth showing: at or below the cap, terrain ceiling and FTP.
        var limit = null;
        if (cap != null && cap["w"] != null) { limit = cap["w"]; }
        var tr = frame["terrain"];
        if (tr != null && (limit == null || tr["w"] < limit)) { limit = tr["w"]; }
        if (ftp != null && (limit == null || ftp < limit)) { limit = ftp; }
        var cl = Math.floor(lo).toNumber();
        if ((limit != null && cl > limit) || (limit == null && cl > 2.5 * act.ap())) { frame["viState"] = "ok"; return; }
        frame["ceiling"] = cl;
        frame["viState"] = frame["p30"] > cl && !frame["gearLimited"] ? "spike" : "ok";
        if (frame["viState"].equals("spike") && cooled("vispike", c["cool"])) {
            alert("vispike", "warn", "Ease off", "Keep 30s under " + cl + " W");
        }
    }

    function viAt(W as Double, A as Array, B as Array, spike as Number, ksp as Double, ks4 as Double, kk4 as Number, keepN as Number) as Double {
        var s4h = ks4, kh = kk4;
        for (var k = 1; k <= spike; k++) {
            var r = (A[k] + k * W) / B[k];
            s4h += r * r * r * r;
            kh++;
        }
        var ap = (ksp + spike * W) / (keepN + spike);
        return ap > 0 ? (Math.pow(s4h / kh, 0.25d) as Double) / ap : 1.0e9d;
    }

    // The band covering pos (not free riding), or null. Doesn't move the band pointer.
    function bandCovering(pos) {
        var bands = plan["bands"] as Array;
        if (bands.size() == 0) { return null; }
        var i = bandIdx;
        while (i < bands.size() - 1 && pos > bands[i]["to"]) { i++; }
        var b = bands[i];
        return pos > b["from"] && pos <= b["to"] && !b["flag"].equals("f") ? b : null;
    }

    function evalBands(frame as Dictionary, s as Dictionary) as Void {
        var bands = plan["bands"] as Array, pos = frame["pos"];
        var prevIdx = bandIdx;
        // A band covers (from, to]: pos is the position after this tick (the first tick is t = 1).
        while (bandIdx < bands.size() - 1 && pos > bands[bandIdx]["to"]) { bandIdx++; }
        var b = bands[bandIdx];
        var inBand = pos > b["from"] && pos <= b["to"] && !b["flag"].equals("f");
        var byTime = plan["anchor"].equals("time");
        if (inBand) {
            frame["band"] = b;
            if (bandEnteredAt == null || bandIdx != prevIdx) {
                bandEnteredAt = t;
                bandArmed = true;
                var len = b["to"] - b["from"];
                var title = (b["label"] as String).length() > 0 ? b["label"] : flagName(b["flag"]);
                alert("band", "info", title, b["lo"] + "-" + b["hi"] + " " + unitW(b["metric"]) + " for " + (byTime ? rnd(len / 60.0) + " min" : (len / 1000.0).format("%.1f") + " km"));
            }
            var v = null;
            if (b["metric"].equals("hr")) { v = s["hr"]; }
            else if (b["metric"].equals("pcp")) { v = ftp != null ? (frame["p30"] / ftp) * 100 : null; }
            else { v = frame["p30"]; }
            if (v == null || frame["powerMissing"]) { frame["bandState"] = null; }
            else if (v < b["lo"]) { frame["bandState"] = "under"; }
            else if (v > b["hi"]) { frame["bandState"] = frame["gearLimited"] ? "in" : "over"; }
            else { frame["bandState"] = "in"; }
            if ("in".equals(frame["bandState"])) { bandArmed = true; }
            var bc = band;
            var settled = t - bandEnteredAt >= bc["settle"];
            var tol = b["metric"].equals("w") ? bc["tol"] : bc["tolx"];
            var vc = vi != null ? vi : DEF_VI;
            var down = frame["grade"] <= vc["desc"];
            var side = 0;
            if (v != null && !frame["powerMissing"]) {
                if (v > b["hi"] + tol && !frame["gearLimited"]) { side = 1; }
                else if (v < b["lo"] - tol && !frame["htfuNow"] && !(bc["desc"] != 0 && down)) { side = -1; }
            }
            bandOut = side != 0 && side == bandSide ? bandOut + 1 : side != 0 ? 1 : 0;
            bandSide = side;
            if (settled && bandOut >= bc["sustain"]) {
                var lbl = (b["label"] as String).length() > 0 ? b["label"] + " · " : "";
                if (side == 1 && cooled("bandhi", bandArmed ? bc["hicool"] : bc["hirepeat"])) {
                    bandArmed = false;
                    alert("bandhi", "warn", "Above " + b["hi"] + " " + unitW(b["metric"]), lbl + rnd(v) + " now");
                } else if (side == -1 && cooled("bandlo", bandArmed ? bc["locool"] : bc["lorepeat"])) {
                    bandArmed = false;
                    alert("bandlo", "warn", "Below " + b["lo"] + " " + unitW(b["metric"]), lbl + rnd(v) + " now");
                }
            }
        } else {
            bandEnteredAt = null;
        }
        for (var i = inBand ? bandIdx + 1 : bandIdx; i < bands.size(); i++) {
            var nb = bands[i];
            if (nb["flag"].equals("f") || nb["from"] < pos) { continue; }
            frame["nextBand"] = { "lo" => nb["lo"], "hi" => nb["hi"], "metric" => nb["metric"], "label" => nb["label"], "in" => nb["from"] - pos };
            break;
        }
    }

    function flagName(f as String) as String {
        return f.equals("c") ? "Climb" : f.equals("h") ? "Hard" : f.equals("r") ? "Recover" : "Steady";
    }

    function unitW(m as String) as String {
        return m.equals("hr") ? "bpm" : m.equals("pcp") ? "% FTP" : "W";
    }

    function evalCeil(frame as Dictionary, shortGrade as Float) as Void {
        var c = ceil;
        var g = gLong.grade(frame["dist"]);
        // Climb detection with hysteresis: on at >= grade %, off after 15 s below (grade - 1) %.
        if (!climbOn && g >= c["grade"]) { climbOn = true; climbStart = t; climbBelow = 0; }
        else if (climbOn) { climbBelow = g < c["grade"] - 1 ? climbBelow + 1 : 0; if (climbBelow >= 15) { climbOn = false; } }
        climbPitch = climbOn && shortGrade >= c["pitchg"] ? climbPitch + 1 : 0;
        var kind;
        if (!climbOn) { kind = "flat"; }
        else if (c["pitch"] != null && climbPitch > 0 && climbPitch <= c["pitchs"]) { kind = "pitch"; }
        else if (t - climbStart >= c["longs"] && c["long"] != null) { kind = "long"; }
        else { kind = "climb"; }
        // long and pitch fall back to the climb ceiling; flat and climb stand alone.
        var w = c[kind];
        if (w == null && (kind.equals("long") || kind.equals("pitch"))) { w = c["climb"]; }
        if (w == null || inBandNow) { return; }
        frame["terrain"] = { "kind" => kind, "w" => w, "grade" => g };
        var pa = aCeil.mean();
        frame["overCeil"] = !frame["powerMissing"] && pa > w && !frame["gearLimited"];
        if (!frame["powerMissing"] && pa <= w) { ceilArmed = true; }
        var over = frame["overCeil"] && pa > w + c["tol"];
        if (over && cooled("ceil", ceilArmed ? c["cool"] : c["repeat"])) {
            ceilArmed = false;
            var label = kind.equals("flat") ? "flat" : kind.equals("climb") ? "climb" : kind.equals("long") ? "long climb" : "steep pitch";
            alert("ceil", "warn", "Over " + w + " W", label + " ceiling · " + rnd(pa) + " W (" + c["avg"] + "s)");
        }
    }

    // Fueling: chunks (no supplies) or carrying (one carb balance over what you carry). LAP = yes.
    function evalFuel(frame as Dictionary, lap as Boolean) as Void {
        var c = fuel;
        var j = frame["powerMissing"] ? Math.round(a600.mean()).toNumber() : frame["power"];
        fSinceJ += j; fTotJ += j; fSinceS++;
        var byKj = c["kj"] != null;
        var ack = "lap".equals(c["ack"]);
        // Hold prompts while you're busy (steep up or down, or working hard); prompt 15 s after it eases.
        // A prompt held `holdmax` s goes out anyway (a long steep climb still needs fuel).
        var gr = frame["grade"];
        var busy = (gr >= c["holdg"] || gr <= -c["holdg"]) || (ftp != null && !frame["powerMissing"] && frame["p30"] > (c["holdw"] / 100.0) * ftp);
        fClearS = busy ? 0 : fClearS + 1;

        if (lap && ack && fDue) {
            fEaten++;
            var d = fDose;
            if (d != null) {
                fLogged += d["g"];
                take(d);
            } else {
                fLogged += c["g"];
            }
            fSinceJ = 0; fSinceS = 0; fDue = false; fDueAt = null; fLastRemind = null; fWaitS = 0;
            alerts.add({ "t" => t, "kind" => "ate", "level" => "info", "title" => "Logged", "text" => d != null ? Math.round(d["g"]).toNumber() + " g · " + d["src"]["name"] : c["g"] + " g carbs" });
        }

        var pw = a600.mean();
        var etaOk = all.n >= 120 && pw > 5;

        if (pools != null) {
            var rate = byKj ? c["g"].toDouble() / (c["kj"] * 1000.0d) : c["g"].toDouble() / (c["s"] != null ? c["s"] : 3600);
            var target = rate * (byKj ? fTotJ : t);
            var behind = target - fLogged;
            if (!fDue) {
                var best = null, bestG = 0.0;
                for (var i = 0; i < pools.size(); i++) {
                    var src = pools[i];
                    var left = src["kind"].equals("l") ? (src["ml"] >= gulp ? (src["ml"] * src["gpl"]) / 1000.0 : 0.0) : (src["left"] * src["g"]).toFloat();
                    if (left > bestG) { bestG = left; best = src; }
                }
                if (best != null && best["kind"].equals("l")) {
                    var perGulp = (gulp * best["gpl"]) / 1000.0d;
                    var gulps = c["gulps"] != null ? c["gulps"] : 6;
                    var most = (best["ml"] / gulp).toNumber();
                    if (gulps > most) { gulps = most; }
                    if (gulps < 1) { gulps = 1; }
                    fDose = { "src" => best, "gulps" => gulps, "g" => gulps * perGulp };
                } else if (best != null) {
                    fDose = { "src" => best, "gulps" => 0, "g" => best["g"] };
                } else {
                    fDose = null;
                }
                if (gate(fDose != null && behind >= 0.8 * fDose["g"])) {
                    fPrompts++;
                    if (ack) { fDue = true; fDueAt = t; fLastRemind = t; }
                    alert("fuel", "warn", promptTitle(fDose), promptText(fDose));
                    if (!ack) { fEaten++; fLogged += fDose["g"]; take(fDose); }
                } else if (gate(fDose == null && behind >= 15 && fOutAt == null)) {
                    fOutAt = t;
                    alert("fuel", "warn", "Out of carbs", rnd(behind) + " g behind");
                }
            } else if (gate(t - fLastRemind >= c["remind"])) {
                fLastRemind = t;
                alert("fuel", "warn", promptTitle(fDose), "Overdue " + rnd((t - fDueAt) / 60.0) + " min · " + promptText(fDose));
            }
            var leftG = 0.0;
            for (var i = 0; i < pools.size(); i++) {
                var src = pools[i];
                leftG += src["kind"].equals("l") ? (src["ml"] * src["gpl"]) / 1000.0 : src["left"] * src["g"];
            }
            var toGo = null, eta = null;
            if (!fDue && fDose != null) {
                var need = 0.8 * fDose["g"] - behind;
                if (need < 0) { need = 0; }
                if (byKj) { toGo = need / rate / 1000.0; eta = etaOk ? (toGo * 1000.0) / pw : null; } else { toGo = need / rate; eta = toGo; }
            }
            frame["fuel"] = {
                "mode" => "carry", "due" => fDue, "overdueS" => fDue ? t - fDueAt : 0,
                "dose" => fDose != null ? { "name" => fDose["src"]["name"], "kind" => fDose["src"]["kind"], "gulps" => fDose["gulps"], "g" => Math.round(fDose["g"]).toNumber() } : null,
                "toGo" => toGo, "unit" => byKj ? "kJ" : "s", "eta" => eta, "behind" => behind, "logged" => fLogged, "leftG" => leftG,
                "out" => fDose == null, "eaten" => fEaten
            };
            return;
        }

        // Chunks.
        var reached = byKj ? fSinceJ >= c["kj"] * 1000 : fSinceS >= c["s"];
        if (!fDue && gate(reached)) {
            fPrompts++;
            if (ack) { fDue = true; fDueAt = t; fLastRemind = t; }
            else { fSinceJ = 0; fSinceS = 0; fEaten++; fLogged += c["g"]; }
            alert("fuel", "warn", "Eat " + c["g"] + " g", ack ? "Press LAP when done" : "");
        } else if (fDue && gate(t - fLastRemind >= c["remind"])) {
            fLastRemind = t;
            alert("fuel", "warn", "Eat " + c["g"] + " g", "Overdue " + rnd((t - fDueAt) / 60.0) + " min, press LAP when done");
        }
        var eta = null, toGo = null;
        if (!fDue) {
            if (byKj) { toGo = c["kj"] - fSinceJ / 1000.0; eta = etaOk ? (toGo * 1000.0) / pw : null; }
            else { toGo = c["s"] - fSinceS; eta = toGo; }
        }
        frame["fuel"] = { "mode" => "chunks", "due" => fDue, "overdueS" => fDue ? t - fDueAt : 0, "toGo" => toGo, "unit" => byKj ? "kJ" : "s", "eta" => eta, "g" => c["g"], "eaten" => fEaten };
    }

    // Math.round as JS does it (half up), as a whole number.
    function rnd(x as Numeric) as Number {
        return Math.floor(x + 0.5).toNumber();
    }

    // A wanted fuel prompt goes out once you're settled, or after waiting `holdmax` s.
    function gate(wanted as Boolean) as Boolean {
        if (!wanted) { return false; }
        if (fClearS >= 15 || fWaitS >= fuel["holdmax"]) { fWaitS = 0; return true; }
        fWaitS++;
        return false;
    }

    function take(d as Dictionary) as Void {
        var src = d["src"];
        if (src["kind"].equals("l")) { src["ml"] = src["ml"] - d["gulps"] * gulp; } else { src["left"] = src["left"] - 1; }
    }

    function promptTitle(d as Dictionary) as String {
        return d["src"]["kind"].equals("l") ? "Drink carbs" : "Eat " + d["src"]["name"];
    }

    function promptText(d as Dictionary) as String {
        var g = Math.round(d["g"]).toNumber();
        return d["src"]["kind"].equals("l") ? d["gulps"] + " gulps · " + g + " g" : g + " g";
    }
}
