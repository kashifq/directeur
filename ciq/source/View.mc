// The Directeur field: full screen on its own data page. Layout follows app/screen.js.
import Toybox.Activity;
import Toybox.Attention;
import Toybox.Application.Storage;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.WatchUi;

class DirecteurView extends WatchUi.DataField {
    var engine = null;
    var plan = null;
    var planError = null;
    var pendingPlan = false;   // a new plan arrived mid-ride: it applies after this ride
    var frame = null;
    var lapPressed = false;
    var lapV2 = false;         // the device reports what triggered a lap (auto-laps don't count)
    var courseLen = null;
    var alertUntil = 0;
    const DEBUG = false;

    function initialize() {
        DataField.initialize();
        loadPlan();
    }

    // Parse the stored rider file and plan; build a fresh engine. Only between rides.
    function loadPlan() as Void {
        var r = Storage.getValue("rider"), p = Storage.getValue("plan");
        if (r == null || p == null) {
            plan = null; engine = null;
            planError = "No plan yet: waiting for the first fetch (needs the phone or Wi-Fi).";
            return;
        }
        var pr = Dp1.parse(r as String), pp = Dp1.parse(p as String);
        if (!pr["ok"]) { planError = "rider.txt: " + pr["error"]; return; }
        if (!pp["ok"]) { planError = "current.txt: " + pp["error"]; return; }
        plan = Dp1.merge(pr["plan"], pp["plan"]);
        engine = new Engine(plan);
        planError = null;
        frame = null;
        courseLen = null;
    }

    function planArrived() as Void {
        if (frame == null) { loadPlan(); } else { pendingPlan = true; }
    }

    function onTimerReset() as Void {
        frame = null;
        pendingPlan = false;
        loadPlan();
    }

    // LAP = "yes". Only a press of the button counts, not auto-lap by distance or position.
    function onTimerLap2(trigger as DataField.LapInfoType) as Boolean {
        lapV2 = true;
        if (trigger[:lapTrigger] == LAP_TRIGGER_MANUAL) { lapPressed = true; }
        return true;
    }

    function onTimerLap() as Void {
        if (!lapV2) { lapPressed = true; }
    }

    // Once a second. Ticks only while the timer runs (Auto Pause stops it).
    function compute(info as Activity.Info) as Void {
        if (engine == null || info.timerState != Activity.TIMER_STATE_ON) { return; }
        var dist = info.elapsedDistance != null ? info.elapsedDistance : 0.0;
        // Course position: course length - distance to destination; length from the plan or learned now.
        var course = null;
        if (info.distanceToDestination != null && info.distanceToDestination > 0) {
            if (courseLen == null) { courseLen = plan["len"] != null ? plan["len"] : info.distanceToDestination + dist; }
            course = courseLen - info.distanceToDestination;
        }
        frame = engine.tick({
            "dist" => dist, "alt" => info.altitude, "power" => info.currentPower, "hr" => info.currentHeartRate,
            "cad" => info.currentCadence, "lap" => lapPressed, "course" => course
        });
        lapPressed = false;
        if (DEBUG) {
            System.println("DBG t=" + frame["t"] + " clk=" + System.getTimer() + " dist=" + dist + " spd=" + info.currentSpeed + " calc=" + frame["speed"] + " p=" + info.currentPower + " actN=" + engine.act.n + " vi=" + frame["rideVI"]);
        }
        // Only alerts you act on or acknowledge pop up (keep in step with POPUP_KINDS in app/app.js).
        // Corrections (over/under, ceilings, VI, HTFU) are the top block's colour plus a tone.
        var al = frame["alerts"] as Array;
        var pick = null, tone = false;
        for (var i = 0; i < al.size(); i++) {
            var k = al[i]["kind"];
            if (POPUP_KINDS.indexOf(k) >= 0) {
                if (pick == null || al[i]["level"].equals("warn")) { pick = al[i]; }
            } else {
                tone = true;
            }
        }
        if (pick != null && WatchUi.DataField has :showAlert) {
            try {
                showAlert(new DirecteurAlert(pick["title"], pick["text"], pick["kind"], pick["level"]));
            } catch (e) {
                // Another alert is still showing.
            }
        } else if (tone && Attention has :playTone) {
            Attention.playTone(Attention.TONE_ALERT_HI);
        }
    }

    // ---------- drawing ----------
    const POPUP_KINDS = ["band", "fuel", "ate", "event", "caution", "drink"];
    const BLUE_BG = 0xe2eefc, GREEN_BG = 0xe1f4e8;
    const INK = 0x111111, DIM = 0x6b6b6b, LINE = 0xd9d9d9, RED = 0xd62828, RED_BG = 0xfde2e2;
    const AMBER = 0xe08a00, GREEN = 0x1f8a4c, BLUE = 0x1d6fd1;

    function txt(dc as Dc, x as Numeric, y as Numeric, font, s as String, color as Number, just as Number) as Void {
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, font, s, just | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function hline(dc as Dc, y as Numeric, w as Numeric) as Void {
        dc.setColor(LINE, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(0, y, w, 1);
    }

    function r0(v) as String {
        return v == null ? "-" : Math.round(v).toNumber().toString();
    }

    function fmtMin(s) as String {
        if (s == null) { return "-"; }
        return s < 60 ? "<1 min" : Math.round(s / 60.0).toNumber() + " min";
    }

    function fmtClock(s as Number) as String {
        return (s / 3600) + ":" + ((s / 60) % 60).format("%02d") + ":" + (s % 60).format("%02d");
    }

    function onUpdate(dc as Dc) as Void {
        var W = dc.getWidth(), H = dc.getHeight();
        dc.setColor(INK, Graphics.COLOR_WHITE);
        dc.clear();
        var L = Graphics.TEXT_JUSTIFY_LEFT, R = Graphics.TEXT_JUSTIFY_RIGHT, C = Graphics.TEXT_JUSTIFY_CENTER;

        // Header: plan name and timer.
        dc.setColor(0x222222, 0x222222);
        dc.fillRectangle(0, 0, W, 26);
        var name = plan != null ? plan["name"] as String : "Directeur";
        if (name.length() == 0) { name = "Directeur"; }
        txt(dc, 8, 13, Graphics.FONT_XTINY, name.length() > 24 ? name.substring(0, 23) + "." : name, 0xffffff, L);
        var ct = System.getClockTime();
        txt(dc, W - 8, 13, Graphics.FONT_XTINY, ct.hour + ":" + ct.min.format("%02d"), 0xffffff, R);

        if (plan == null || frame == null) {
            var msg = planError != null ? planError : "Ready: " + (plan != null ? plan["name"] : "") + ".\nStarts with the timer.";
            if (Graphics has :fitTextToArea) { msg = Graphics.fitTextToArea(msg, Graphics.FONT_SMALL, W - 30, H - 60, true); }
            dc.setColor(INK, Graphics.COLOR_TRANSPARENT);
            dc.drawText(W / 2, H / 2, Graphics.FONT_SMALL, msg, C | Graphics.TEXT_JUSTIFY_VCENTER);
            return;
        }
        var f = frame;
        var y = 26;

        // Power block: 3 s power and the one thing to do now. Inside a band the band is the instruction;
        // otherwise the ceiling. The whole block says which way: red = ease off, blue = go harder, green = in the band.
        var byTime = plan["anchor"].equals("time");
        var b = f["band"], st = f["bandState"];
        var over = b == null && ("spike".equals(f["viState"]) || (f["capW"] != null && f["p10"] > f["capW"]) || f["overCeil"]);
        var tone = f["powerMissing"] ? 0 : (f["htfuNow"] || "under".equals(st)) ? 1 : ("over".equals(st) || over) ? 2 : "in".equals(st) ? 3 : 0;
        var ink = [INK, BLUE, RED, GREEN][tone];
        var bg = f["powerMissing"] ? 0xeeeeee : [0xffffff, BLUE_BG, RED_BG, GREEN_BG][tone];
        dc.setColor(bg, bg);
        dc.fillRectangle(0, y, W, 124);
        txt(dc, 10, y + 14, Graphics.FONT_XTINY, "3s POWER", DIM, L);
        if (f["powerMissing"]) {
            txt(dc, 10, y + 62, Graphics.FONT_LARGE, "--", DIM, L);
            txt(dc, W - 10, y + 56, Graphics.FONT_SMALL, "no power", DIM, R);
        } else {
            txt(dc, 6, y + 62, Graphics.FONT_NUMBER_THAI_HOT, r0(f["p3"]), ink, L);
            txt(dc, 10, y + 112, Graphics.FONT_XTINY, "30s " + r0(f["p30"]), tone == 0 ? DIM : ink, L);
            var rx = W - 10;
            var tr = f["terrain"];
            if (f["htfuNow"]) {
                txt(dc, rx, y + 62, Graphics.FONT_MEDIUM, "HTFU!", BLUE, R);
            } else if (b != null) {
                var lbl = (b["label"] as String).length() > 0 ? b["label"] as String : b["flag"].equals("c") ? "climb" : b["flag"].equals("h") ? "hard" : b["flag"].equals("r") ? "recover" : "steady";
                if (lbl.length() > 14) { lbl = lbl.substring(0, 14); }
                var left = b["to"] - f["pos"];
                txt(dc, rx, y + 14, Graphics.FONT_XTINY, lbl, DIM, R);
                txt(dc, rx, y + 44, Graphics.FONT_MEDIUM, b["lo"] + "-" + b["hi"], ink, R);
                txt(dc, rx, y + 70, Graphics.FONT_XTINY, unitW(b["metric"]) + "  " + (byTime ? fmtMin(left) : (left / 1000.0).format("%.1f") + " km") + " left", DIM, R);
                if ("over".equals(st) || "under".equals(st)) { txt(dc, rx, y + 98, Graphics.FONT_SMALL, "over".equals(st) ? "ease" : "lift", ink, R); }
            } else if (f["gearLimited"] && tr != null && f["p30"] > tr["w"]) {
                txt(dc, rx, y + 38, Graphics.FONT_XTINY, "lowest gear", DIM, R);
                txt(dc, rx, y + 64, Graphics.FONT_MEDIUM, "max " + tr["w"], DIM, R);
                txt(dc, rx, y + 90, Graphics.FONT_XTINY, "can't go easier", DIM, R);
            } else if (tr != null || f["ceiling"] != null) {
                // The lower of the terrain ceiling and the VI surge ceiling.
                var tw = tr != null ? tr["w"] : 99999, vw = f["ceiling"] != null ? f["ceiling"] : 99999;
                var w = tw < vw ? tw : vw;
                var k = tr != null ? tr["kind"] : "";
                var label = vw < tw ? "VI ceiling" : k.equals("climb") ? "climb" : k.equals("long") ? "long climb" : k.equals("pitch") ? "steep pitch" : "flat";
                txt(dc, rx, y + 38, Graphics.FONT_XTINY, label, DIM, R);
                txt(dc, rx, y + 66, Graphics.FONT_MEDIUM, "max " + w, ink, R);
                if (over) { txt(dc, rx, y + 98, Graphics.FONT_SMALL, "ease", ink, R); }
            } else if ("over".equals(f["viState"])) {
                txt(dc, rx, y + 50, Graphics.FONT_SMALL, "ride", AMBER, R);
                txt(dc, rx, y + 72, Graphics.FONT_SMALL, "steady", AMBER, R);
            } else if ("warm".equals(f["viState"])) {
                txt(dc, rx, y + 60, Graphics.FONT_XTINY, "warming up", DIM, R);
            }
            if (f["capW"] != null && b == null) { txt(dc, rx, y + 116, Graphics.FONT_XTINY, "cap " + f["capW"], DIM, R); }
        }
        y += 124;
        hline(dc, y, W);

        // Ride row: VI (red over the plan's max: ride steadier), NP, TSS. No VI until the warm-up has passed: before that it is noise.
        var viMax = (plan["rules"] as Dictionary)["vi"] != null ? (plan["rules"]["vi"]["max"] != null ? plan["rules"]["vi"]["max"] : 1.2) : 1.2;
        var rv = "warm".equals(f["viState"]) ? null : f["rideVI"];
        var np = f["rideNP"], ftp = engine.ftp;
        var tss = ftp != null && np != null ? (f["t"] * np * np) / (ftp * ftp * 36.0) : null;
        var vals = [rv == null ? "-" : rv.format("%.2f"), r0(np), r0(tss)];
        var keys = ["VI", "NP", "TSS"];
        var third = W / 3.0;
        for (var i = 0; i < 3; i++) {
            txt(dc, i * third + third / 2, y + 14, Graphics.FONT_XTINY, keys[i], DIM, C);
            txt(dc, i * third + third / 2, y + 40, Graphics.FONT_NUMBER_MILD, vals[i], i == 0 ? (rv == null ? DIM : rv > viMax ? RED : INK) : INK, C);
        }
        y += 60;
        hline(dc, y, W);

        // Fixed layout below here: every row keeps its place for the whole ride; only an alert covers anything.
        // Fuel: one block for drink and food.
        var fu = f["fuel"];
        if (fu != null) {
            if ("carry".equals(fu["mode"])) {
                var d = fu["dose"];
                if (fu["due"] && d != null) {
                    dc.setColor(AMBER, AMBER); dc.fillRectangle(0, y, W, 84);
                    var what = d["kind"].equals("l") ? "DRINK " + d["gulps"] + " gulps" : "EAT " + d["name"];
                    txt(dc, 10, y + 32, Graphics.FONT_MEDIUM, what, 0xffffff, L);
                    txt(dc, 10, y + 66, Graphics.FONT_XTINY, d["g"] + " g  LAP = yes  " + fmtMin(fu["overdueS"]), 0xffffff, L);
                } else if (fu["out"]) {
                    dc.setColor(AMBER, AMBER); dc.fillRectangle(0, y, W, 84);
                    txt(dc, 10, y + 32, Graphics.FONT_MEDIUM, "OUT OF CARBS", 0xffffff, L);
                    txt(dc, 10, y + 66, Graphics.FONT_XTINY, r0(fu["behind"] > 0 ? fu["behind"] : 0) + " g behind", 0xffffff, L);
                } else {
                    var next = d["kind"].equals("l") ? d["gulps"] + " gulps" : (d["name"] as String).toLower();
                    txt(dc, 10, y + 16, Graphics.FONT_XTINY, "FUEL  next " + next, DIM, L);
                    txt(dc, W - 10, y + 16, Graphics.FONT_XTINY, r0(fu["leftG"]) + " g left", DIM, R);
                    var togo = fu["unit"].equals("kJ") ? r0(fu["toGo"] > 0 ? fu["toGo"] : 0) + " kJ" : fmtMin(fu["toGo"]);
                    txt(dc, 10, y + 52, Graphics.FONT_MEDIUM, "in " + togo, INK, L);
                    if (fu["unit"].equals("kJ") && fu["eta"] != null) { txt(dc, W - 10, y + 52, Graphics.FONT_SMALL, "~" + fmtMin(fu["eta"]), DIM, R); }
                }
            } else if (fu["due"]) {
                dc.setColor(AMBER, AMBER); dc.fillRectangle(0, y, W, 84);
                txt(dc, 10, y + 32, Graphics.FONT_MEDIUM, "EAT " + fu["g"] + " g", 0xffffff, L);
                txt(dc, 10, y + 66, Graphics.FONT_XTINY, "LAP = yes  " + fmtMin(fu["overdueS"]), 0xffffff, L);
            } else {
                txt(dc, 10, y + 16, Graphics.FONT_XTINY, "CARBS", DIM, L);
                txt(dc, W - 10, y + 16, Graphics.FONT_XTINY, fu["eaten"] + " eaten", DIM, R);
                var togo = fu["unit"].equals("kJ") ? r0(fu["toGo"]) + " kJ" : fmtMin(fu["toGo"]);
                txt(dc, 10, y + 52, Graphics.FONT_MEDIUM, "in " + togo, INK, L);
                if (fu["unit"].equals("kJ") && fu["eta"] != null) { txt(dc, W - 10, y + 52, Graphics.FONT_SMALL, "~" + fmtMin(fu["eta"]), DIM, R); }
            }
        }

        if (fu == null) { txt(dc, 10, y + 16, Graphics.FONT_XTINY, "FUEL  no fuel plan", DIM, L); }
        y += 84;
        hline(dc, y, W);

        // Next: the next band (soon), else the next event, else a later band, else the plain-water timer.
        var nb = b == null ? f["nextBand"] : null, e = f["nextEvent"], dr = f["drink"];
        var bandSoon = nb != null && nb["in"] < (byTime ? 600 : 3000);
        if (bandSoon || (nb != null && e == null)) {
            var nm = ((nb["label"] as String).length() > 0 ? nb["label"] + " " : "") + nb["lo"] + "-" + nb["hi"];
            nextLine(dc, y, W, "B", GREEN, nm, byTime ? fmtMin(nb["in"]) : (nb["in"] / 1000.0).format("%.1f") + " km", INK);
        } else if (e != null) {
            var t = e["type"];
            var letter = t.equals("S") ? "S" : t.equals("C") ? "C" : t.equals("E") ? "E" : t.equals("D") ? "D" : t.equals("X") ? "!" : "i";
            var col = t.equals("S") ? 0x0f7c8c : t.equals("D") ? BLUE : t.equals("C") ? 0x7b3fbf : t.equals("E") ? AMBER : t.equals("X") ? RED : DIM;
            nextLine(dc, y, W, letter, col, e["text"], e["unit"].equals("t") ? fmtMin(e["in"]) : (e["in"] / 1000.0).format("%.1f") + " km", INK);
        } else if (dr != null) {
            nextLine(dc, y, W, "D", BLUE, "Water", fmtMin(dr["inS"]), dr["inS"] < 60 ? BLUE : INK);
        } else {
            txt(dc, 10, y + 28, Graphics.FONT_SMALL, b != null ? "nothing after this band" : "nothing planned", DIM, L);
        }
        if (pendingPlan) {
            txt(dc, W - 10, y + 6, Graphics.FONT_XTINY, "new plan after ride", DIM, R);
        }
        y += 56;

        // Now and so far.
        grid(dc, [["km/h", (f["speed"] * 3.6).format("%.1f")], ["grade %", r0(f["grade"])], ["rpm", r0(f["cad"])], ["HR", r0(f["hr"])]], y, W);
        var ridden = (f["t"] / 3600) + ":" + ((f["t"] / 60) % 60).format("%02d");
        grid(dc, [["ridden", ridden], ["km", (f["dist"] / 1000.0).format("%.1f")], ["kJ", r0(f["kj"])]], y + 60, W);
    }

    // The Next row: a type badge, the name (large, trimmed to fit) and how far or how long.
    function nextLine(dc as Dc, y as Numeric, W as Numeric, letter as String, col as Number, name as String, when as String, whenCol as Number) as Void {
        dc.setColor(col, col);
        dc.fillRoundedRectangle(10, y + 10, 36, 36, 8);
        txt(dc, 28, y + 28, Graphics.FONT_SMALL, letter, 0xffffff, Graphics.TEXT_JUSTIFY_CENTER);
        var font = Graphics.FONT_MEDIUM;
        var ww = dc.getTextWidthInPixels(when, font);
        var room = W - 56 - ww - 18;
        var n = name;
        if (dc.getTextWidthInPixels(n, font) > room) {
            while (n.length() > 1 && dc.getTextWidthInPixels(n + ".", font) > room) { n = n.substring(0, n.length() - 1); }
            n = n + ".";
        }
        txt(dc, 54, y + 28, font, n, INK, Graphics.TEXT_JUSTIFY_LEFT);
        txt(dc, W - 10, y + 28, font, when, whenCol, Graphics.TEXT_JUSTIFY_RIGHT);
    }

    function grid(dc as Dc, cells as Array, top as Numeric, W as Numeric) as Void {
        var cw = W / cells.size().toFloat();
        hline(dc, top, W);
        for (var i = 0; i < cells.size(); i++) {
            txt(dc, i * cw + cw / 2, top + 14, Graphics.FONT_XTINY, cells[i][0], DIM, Graphics.TEXT_JUSTIFY_CENTER);
            txt(dc, i * cw + cw / 2, top + 38, Graphics.FONT_NUMBER_MILD, cells[i][1], INK, Graphics.TEXT_JUSTIFY_CENTER);
        }
    }

    function unitW(m as String) as String {
        return m.equals("hr") ? "bpm" : m.equals("pcp") ? "%FTP" : "W";
    }
}

// The popup the field raises with an alert.
class DirecteurAlert extends WatchUi.DataFieldAlert {
    var title, text, kind, level;

    function initialize(title as String, text as String, kind as String, level as String) {
        DataFieldAlert.initialize();
        self.title = title; self.text = text; self.kind = kind; self.level = level;
    }

    function onUpdate(dc as Dc) as Void {
        var W = dc.getWidth(), H = dc.getHeight();
        var col = kind.equals("ate") ? 0x1f8a4c : kind.equals("caution") ? 0xd62828 : kind.equals("drink") ? 0x1d6fd1 : level.equals("warn") ? 0xe08a00 : 0x111111;
        dc.setColor(0x111111, 0xffffff);
        dc.clear();
        dc.setColor(col, col);
        dc.fillRectangle(0, 0, W, 10);
        dc.setColor(col, Graphics.COLOR_TRANSPARENT);
        dc.drawText(W / 2, H * 0.38, Graphics.FONT_LARGE, title, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.setColor(0x111111, Graphics.COLOR_TRANSPARENT);
        dc.drawText(W / 2, H * 0.62, Graphics.FONT_SMALL, text, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }
}
