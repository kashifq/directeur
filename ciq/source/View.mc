// The Directeur field: full screen on its own data page. Layout follows app/screen.js.
import Toybox.Activity;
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
        var al = frame["alerts"] as Array;
        if (al.size() > 0 && WatchUi.DataField has :showAlert) {
            // The most important of this second's alerts: warnings over information.
            var pick = al[al.size() - 1];
            for (var i = 0; i < al.size(); i++) { if (al[i]["level"].equals("warn")) { pick = al[i]; } }
            try {
                showAlert(new DirecteurAlert(pick["title"], pick["text"], pick["kind"], pick["level"]));
            } catch (e) {
                // Another alert is still showing: this one is in the frame's screen state anyway.
            }
        }
    }

    // ---------- drawing ----------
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

        // Power block: 3 s power big; the 30 s average (what alerts judge) beneath.
        var alarm = "spike".equals(f["viState"]) || (f["capW"] != null && f["p10"] > f["capW"]) || f["htfuNow"] || f["overCeil"];
        dc.setColor(f["powerMissing"] ? 0xeeeeee : alarm ? RED_BG : 0xffffff, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(0, y, W, 124);
        txt(dc, 10, y + 14, Graphics.FONT_XTINY, "3s POWER", DIM, L);
        if (f["powerMissing"]) {
            txt(dc, 10, y + 62, Graphics.FONT_LARGE, "--", DIM, L);
            txt(dc, W - 10, y + 56, Graphics.FONT_SMALL, "no power", DIM, R);
        } else {
            txt(dc, 6, y + 62, Graphics.FONT_NUMBER_THAI_HOT, r0(f["p3"]), alarm ? RED : INK, L);
            txt(dc, 10, y + 112, Graphics.FONT_XTINY, "30s " + r0(f["p30"]), alarm ? RED : DIM, L);
            var rx = W - 10;
            var tr = f["terrain"];
            if (f["htfuNow"]) {
                txt(dc, rx, y + 62, Graphics.FONT_MEDIUM, "HTFU!", RED, R);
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
                txt(dc, rx, y + 66, Graphics.FONT_MEDIUM, "max " + w, alarm ? RED : INK, R);
            } else if ("over".equals(f["viState"])) {
                txt(dc, rx, y + 50, Graphics.FONT_SMALL, "ride", AMBER, R);
                txt(dc, rx, y + 72, Graphics.FONT_SMALL, "steady", AMBER, R);
            } else if ("warm".equals(f["viState"])) {
                txt(dc, rx, y + 60, Graphics.FONT_XTINY, "warming up", DIM, R);
            }
            if (f["capW"] != null) { txt(dc, rx, y + 112, Graphics.FONT_XTINY, "cap " + f["capW"], DIM, R); }
        }
        y += 124;
        hline(dc, y, W);

        // VI and HTFU count.
        var viMax = (plan["rules"] as Dictionary)["vi"] != null ? (plan["rules"]["vi"]["max"] != null ? plan["rules"]["vi"]["max"] : 1.2) : 1.2;
        // Ride VI is noise until the warm-up has passed (the first minute can even read below 1).
        var rv = "warm".equals(f["viState"]) ? null : f["rideVI"];
        txt(dc, 10, y + 16, Graphics.FONT_XTINY, "VI", DIM, L);
        txt(dc, 10, y + 42, Graphics.FONT_MEDIUM, rv == null ? "-" : rv.format("%.2f"), rv == null ? DIM : rv > viMax ? AMBER : GREEN, L);
        txt(dc, 92, y + 42, Graphics.FONT_XTINY, "target " + viMax.format("%.1f") + ("warm".equals(f["viState"]) ? "  settling" : ""), DIM, L);
        txt(dc, W - 10, y + 16, Graphics.FONT_XTINY, "HTFU", DIM, R);
        txt(dc, W - 10, y + 42, Graphics.FONT_MEDIUM, f["htfu"].toString(), f["htfu"] > 0 ? RED : INK, R);
        y += 60;
        hline(dc, y, W);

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
            y += 84;
            hline(dc, y, W);
        }

        // Plain-water timer, if the plan has one.
        var dr = f["drink"];
        if (dr != null) {
            txt(dc, 10, y + 22, Graphics.FONT_XTINY, "DRINK", DIM, L);
            txt(dc, 70, y + 22, Graphics.FONT_SMALL, "in " + fmtMin(dr["inS"]), dr["inS"] < 60 ? BLUE : INK, L);
            y += 44;
            hline(dc, y, W);
        }

        // Band now, or the next band coming up, or the next event.
        var byTime = plan["anchor"].equals("time");
        var b = f["band"];
        if (b != null) {
            var st = f["bandState"];
            var col = "over".equals(st) ? RED : "under".equals(st) ? BLUE : GREEN;
            var lbl = (b["label"] as String).length() > 0 ? b["label"] as String : b["flag"].equals("c") ? "climb" : b["flag"].equals("h") ? "hard" : b["flag"].equals("r") ? "recover" : "steady";
            var left = b["to"] - f["pos"];
            txt(dc, 10, y + 16, Graphics.FONT_XTINY, lbl.toUpper() + "  " + (byTime ? fmtMin(left) : (left / 1000.0).format("%.1f") + " km") + " left", DIM, L);
            txt(dc, 10, y + 42, Graphics.FONT_MEDIUM, b["lo"] + "-" + b["hi"] + " " + unitW(b["metric"]), col, L);
            if ("over".equals(st) || "under".equals(st)) { txt(dc, W - 10, y + 42, Graphics.FONT_SMALL, "over".equals(st) ? "ease" : "lift", col, R); }
            y += 60;
            hline(dc, y, W);
        } else if (f["nextBand"] != null && f["nextBand"]["in"] < (byTime ? 600 : 3000)) {
            var nb = f["nextBand"];
            txt(dc, 10, y + 16, Graphics.FONT_XTINY, "NEXT BAND  in " + (byTime ? fmtMin(nb["in"]) : (nb["in"] / 1000.0).format("%.1f") + " km"), DIM, L);
            txt(dc, 10, y + 40, Graphics.FONT_SMALL, (nb["label"] as String) + " " + nb["lo"] + "-" + nb["hi"] + " " + unitW(nb["metric"]), INK, L);
            y += 56;
            hline(dc, y, W);
        } else if (f["nextEvent"] != null) {
            var e = f["nextEvent"];
            txt(dc, 10, y + 16, Graphics.FONT_XTINY, "NEXT  in " + (e["unit"].equals("t") ? fmtMin(e["in"]) : (e["in"] / 1000.0).format("%.1f") + " km"), DIM, L);
            txt(dc, 10, y + 40, Graphics.FONT_SMALL, e["text"], INK, L);
            y += 56;
            hline(dc, y, W);
        }
        if (pendingPlan) {
            txt(dc, W / 2, y + 14, Graphics.FONT_XTINY, "new plan: applies after this ride", DIM, C);
        }

        // Two rows at the bottom: what is happening now, and the ride so far (always shown).
        if (y + 4 <= H - 120) {
            grid(dc, [["km/h", (f["speed"] * 3.6).format("%.1f")], ["grade", r0(f["grade"]) + "%"], ["rpm", r0(f["cad"])], ["HR", r0(f["hr"])]], H - 120, W, Graphics.FONT_MEDIUM);
        }
        var np = f["rideNP"], ftp = engine.ftp;
        var tss = ftp != null && np != null ? (f["t"] * np * np) / (ftp * ftp * 36.0) : null;
        var ridden = (f["t"] / 3600) + ":" + ((f["t"] / 60) % 60).format("%02d");
        grid(dc, [["ridden", ridden], ["km", (f["dist"] / 1000.0).format("%.1f")], ["NP", r0(np)], ["TSS", r0(tss)], ["kJ", r0(f["kj"])]], H - 60 > y + 4 ? H - 60 : y + 4, W, Graphics.FONT_SMALL);
    }

    function grid(dc as Dc, cells as Array, top as Numeric, W as Numeric, font) as Void {
        var cw = W / cells.size().toFloat();
        hline(dc, top, W);
        for (var i = 0; i < cells.size(); i++) {
            txt(dc, i * cw + cw / 2, top + 14, Graphics.FONT_XTINY, cells[i][0], DIM, Graphics.TEXT_JUSTIFY_CENTER);
            txt(dc, i * cw + cw / 2, top + 40, font, cells[i][1], INK, Graphics.TEXT_JUSTIFY_CENTER);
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
        var col = kind.equals("ate") ? 0x1f8a4c : kind.equals("drink") ? 0x1d6fd1 : level.equals("warn") ? 0xe08a00 : 0x111111;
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
