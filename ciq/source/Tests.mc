// Parity test: the same synthetic ride as tools/parity.mjs, through the Monkey C engine.
// Run: monkeyc ... --unit-test, then monkeydo bin/DirecteurTest.prg edge1040 -t
// Every alert line and the totals must match `node tools/parity.mjs`.
import Toybox.Lang;
import Toybox.System;
import Toybox.Test;

(:test)
module ParityTest {
    const RIDER = "DP1 Parity rider\nP ftp=190 ring=30 cog=34 wheel=2155 minrpm=60\nR ceil flat=145 climb=160 long=155 pitch=175\nR vi max=1.2 win=600 warm=300\nR fuel g=30 kj=180 gulps=6 gulp=20\nEND\n";
    const PLAN = "DP1 Parity plan\n@ dist\nF l 130 1000 1 Carb mix\nF s 20 4 Dates\nB 9000 0 0 f\nB 3000 150 160 c w Test climb\nE d20000 S Shop\nE t1800 T Half hour\nEND\n";

    (:test)
    function parity(logger as Logger) as Boolean {
        var r = Dp1.parse(RIDER), p = Dp1.parse(PLAN);
        if (!r["ok"] || !p["ok"]) { logger.error("parse: " + r["error"] + " / " + p["error"]); return false; }
        var eng = new Engine(Dp1.merge(r["plan"], p["plan"]));
        var dist = 0, alt = 100;
        var ackAt = null;
        for (var t = 1; t <= 3600; t++) {
            var ph = t % 900;
            var v, power, cad;
            if (ph < 300) { v = 4; if (t % 5 == 0) { alt += 1; } power = 170 + ((t * 37) % 40); cad = 70; }
            else if (ph < 450) { v = 12; if (t % 2 == 0) { alt -= 1; } power = t % 10 < 3 ? 60 : 0; cad = power > 0 ? 60 : 0; }
            else {
                v = 8; power = 140 + ((t * 53) % 30); cad = 85;
                if (ph >= 600 && ph < 620) { power = 0; cad = 0; }
                if (ph >= 700 && ph < 730) { power = 320; }
            }
            dist += v;
            var dropout = t % 1000 >= 500 && t % 1000 < 505;
            var lap = ackAt != null && ackAt == t;
            if (lap) { ackAt = null; }
            var f = eng.tick({ "dist" => dist, "alt" => alt, "power" => dropout ? null : power, "hr" => 100 + power / 4, "cad" => cad, "lap" => lap, "course" => null });
            var al = f["alerts"] as Array;
            for (var i = 0; i < al.size(); i++) {
                var a = al[i];
                System.println("PARITY " + a["t"] + " " + a["kind"] + " " + a["title"] + " | " + a["text"]);
                if (a["kind"].equals("fuel") && eng.fDue && ackAt == null) { ackAt = t + 60; }
            }
        }
        System.println("PARITY END t=" + eng.t + " ap=" + eng.all.ap().format("%.2f") + " np=" + eng.all.np().format("%.2f")
            + " vi=" + eng.act.vi().format("%.4f") + " kj=" + eng.kj.format("%.1f") + " htfu=" + eng.htfu + " logged=" + eng.rnd(eng.fLogged));
        return true;
    }
}
