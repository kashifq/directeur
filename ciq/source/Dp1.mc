// DP1 parser and rider/plan merge: a port of engine/dp1.js (see spec/DP1.md).
// A plan is a Dictionary:
//   name, anchor ("time" | "dist" | "course"), len (Number or null),
//   params { key => number }, rules { kind => { key => number or string } },
//   bands [ { from, to, lo, hi, flag, metric, label } ], events [ { at, unit, type, text } ],
//   supplies [ { kind "l", gpl, ml, count, name } | { kind "s", g, count, name } ]
import Toybox.Lang;

module Dp1 {

    const KNOWN_RULES = ["vi", "cap", "fuel", "drink", "ceil", "band"];

    function isSpace(c as Char) as Boolean {
        return c == ' ' || c == '\t' || c == '\r';
    }

    // Split on runs of whitespace.
    function tokens(line as String) as Array<String> {
        var out = [] as Array<String>;
        var chars = line.toCharArray();
        var start = -1;
        for (var i = 0; i < chars.size(); i++) {
            if (isSpace(chars[i])) {
                if (start >= 0) { out.add(line.substring(start, i) as String); start = -1; }
            } else if (start < 0) {
                start = i;
            }
        }
        if (start >= 0) { out.add(line.substring(start, chars.size()) as String); }
        return out;
    }

    // The rest of the line after the first n tokens (and the whitespace after them), spacing kept.
    function restAfter(line as String, n as Number) as String {
        var chars = line.toCharArray();
        var i = 0, seen = 0;
        while (i < chars.size() && isSpace(chars[i])) { i++; }
        while (seen < n && i < chars.size()) {
            while (i < chars.size() && !isSpace(chars[i])) { i++; }
            seen++;
            while (i < chars.size() && isSpace(chars[i])) { i++; }
        }
        return trim(line.substring(i, chars.size()) as String);
    }

    function trim(s as String) as String {
        var chars = s.toCharArray();
        var a = 0, b = chars.size();
        while (a < b && isSpace(chars[a])) { a++; }
        while (b > a && isSpace(chars[b - 1])) { b--; }
        return s.substring(a, b) as String;
    }

    // A number, or null if the text isn't one.
    function num(s as String or Null) as Numeric or Null {
        if (s == null || s.length() == 0) { return null; }
        var chars = s.toCharArray();
        var dot = false;
        for (var i = 0; i < chars.size(); i++) {
            var c = chars[i];
            if (c == '-' && i == 0) { continue; }
            if (c == '.' && !dot) { dot = true; continue; }
            if (c < '0' || c > '9') { return null; }
        }
        return dot ? s.toFloat() : s.toNumber();
    }

    // key=value tokens: numbers become numbers, anything else stays a word. Null if malformed.
    function kv(toks as Array<String>, from as Number) as Dictionary or Null {
        var out = {} as Dictionary;
        for (var i = from; i < toks.size(); i++) {
            var t = toks[i];
            var eq = t.find("=");
            if (eq == null || eq == 0) { return null; }
            var v = t.substring(eq + 1, t.length()) as String;
            var n = num(v);
            out[t.substring(0, eq)] = n != null ? n : v;
        }
        return out;
    }

    // CRC-16/CCITT-FALSE over UTF-8 bytes, continuing from crc.
    function crc16(crc as Number, bytes as Array<Number>) as Number {
        for (var i = 0; i < bytes.size(); i++) {
            crc = crc ^ (bytes[i] << 8);
            for (var b = 0; b < 8; b++) {
                crc = (crc & 0x8000) != 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
            }
        }
        return crc;
    }

    function hex4(n as Number) as String {
        return n.format("%04x");
    }

    // Parse a DP1 document. Returns { "ok", "plan", "error" (first error), "warnings" (count) }.
    function parse(text as String) as Dictionary {
        var plan = {
            "name" => "", "anchor" => "time", "len" => null, "params" => {}, "rules" => {},
            "bands" => [], "events" => [], "supplies" => []
        } as Dictionary;
        var err = null, warnings = 0;
        var header = false, ended = false;
        var cursor = 0.0;
        var crc = 0xffff;

        // Lines, with \r\n and \r treated as \n.
        var lines = [] as Array<String>;
        var chars = text.toCharArray();
        var start = 0;
        for (var i = 0; i <= chars.size(); i++) {
            if (i == chars.size() || chars[i] == '\n' || chars[i] == '\r') {
                lines.add(text.substring(start, i) as String);
                if (i < chars.size() && chars[i] == '\r' && i + 1 < chars.size() && chars[i + 1] == '\n') { i++; }
                start = i + 1;
            }
        }

        for (var li = 0; li < lines.size() && err == null; li++) {
            var raw = lines[li];
            var line = trim(raw);
            var where = "line " + (li + 1) + ": ";
            var tok = tokens(line);
            if (tok.size() > 0 && tok[0].equals("END") && header && !ended) {
                ended = true;
                if (tok.size() > 1 && !tok[1].equals("0000") && !tok[1].toLower().equals(hex4(crc))) {
                    err = where + "checksum " + tok[1] + " does not match content (" + hex4(crc) + ")";
                }
                continue;
            }
            // Everything before END counts towards the checksum, comments and blank lines included.
            if (!ended) {
                crc = crc16(crc, (raw + "\n").toUtf8Array());
            }
            if (line.length() == 0 || line.substring(0, 1).equals("#")) { continue; }
            if (ended) { err = where + "content after END"; break; }
            var rec = tok[0];

            if (!header) {
                if (!rec.equals("DP1")) { err = where + "first line must be \"DP1 <name>\""; break; }
                header = true;
                plan["name"] = restAfter(line, 1);
                continue;
            }

            if (rec.equals("@")) {
                if (tok.size() < 2 || !(tok[1].equals("course") || tok[1].equals("dist") || tok[1].equals("time"))) { err = where + "anchor must be course, dist or time"; break; }
                plan["anchor"] = tok[1];
                var o = kv(tok, 2);
                if (o == null) { err = where + "bad key=value"; break; }
                if (o["len"] != null) { plan["len"] = o["len"]; }
            } else if (rec.equals("P")) {
                var o = kv(tok, 1);
                if (o == null) { err = where + "bad key=value"; break; }
                var params = plan["params"] as Dictionary;
                var keys = o.keys();
                for (var k = 0; k < keys.size(); k++) { params[keys[k]] = o[keys[k]]; }
            } else if (rec.equals("B")) {
                var span = tok.size() > 1 ? num(tok[1]) : null;
                var lo = tok.size() > 2 ? num(tok[2]) : null;
                var hi = tok.size() > 3 ? num(tok[3]) : null;
                var flag = tok.size() > 4 ? tok[4] : "s";
                var metric = tok.size() > 5 ? tok[5] : "w";
                if (span == null || span <= 0 || lo == null || hi == null || lo > hi) { err = where + "band needs <span>0> <lo> <hi> with lo<=hi"; break; }
                if (!(flag.equals("s") || flag.equals("c") || flag.equals("h") || flag.equals("r") || flag.equals("f"))) { err = where + "unknown band flag"; break; }
                if (!(metric.equals("w") || metric.equals("hr") || metric.equals("pcp"))) { err = where + "unknown band metric"; break; }
                var label = tok.size() > 6 ? restAfter(line, 6) : "";
                (plan["bands"] as Array).add({ "from" => cursor, "to" => cursor + span, "lo" => lo, "hi" => hi, "flag" => flag, "metric" => metric, "label" => label });
                cursor += span;
            } else if (rec.equals("E")) {
                if (tok.size() < 3) { err = where + "event needs a position and a type"; break; }
                var pos = tok[1];
                var unit = null;
                var first = pos.substring(0, 1);
                if (first.equals("d") || first.equals("t")) { unit = first; pos = pos.substring(1, pos.length()); }
                var at = num(pos);
                var type = tok[2];
                if (at == null || at < 0) { err = where + "event needs a position like d38000 or t6300"; break; }
                if (!(type.equals("T") || type.equals("E") || type.equals("D") || type.equals("C") || type.equals("S") || type.equals("X"))) { err = where + "unknown event type"; break; }
                (plan["events"] as Array).add({ "at" => at, "unit" => unit, "type" => type, "text" => restAfter(line, 3), "fired" => false });
            } else if (rec.equals("F")) {
                var liquid = tok.size() > 1 && tok[1].equals("l");
                var solid = tok.size() > 1 && tok[1].equals("s");
                var nNums = liquid ? 3 : 2;
                if (!(liquid || solid) || tok.size() < 3 + nNums) { err = where + "supply needs F l <g/L> <ml> <count> <name> or F s <g> <count> <name>"; break; }
                var vals = [] as Array;
                for (var k = 0; k < nNums; k++) {
                    var v = num(tok[2 + k]);
                    if (v == null || v <= 0) { err = where + "supply needs positive numbers"; break; }
                    vals.add(v);
                }
                if (err != null) { break; }
                var name = restAfter(line, 2 + nNums);
                if (liquid) {
                    (plan["supplies"] as Array).add({ "kind" => "l", "gpl" => vals[0], "ml" => vals[1], "count" => vals[2], "name" => name });
                } else {
                    (plan["supplies"] as Array).add({ "kind" => "s", "g" => vals[0], "count" => vals[1], "name" => name });
                }
            } else if (rec.equals("R")) {
                if (tok.size() < 2) { err = where + "rule needs R <kind> key=value..."; break; }
                var o = kv(tok, 2);
                if (o == null) { err = where + "bad key=value"; break; }
                if (KNOWN_RULES.indexOf(tok[1]) < 0) { warnings++; continue; }
                var rules = plan["rules"] as Dictionary;
                rules[tok[1]] = o;
            } else {
                warnings++;
            }
        }

        if (err == null && !header) { err = "empty plan"; }
        if (err == null && !ended) { err = "missing END line (plan truncated?)"; }
        // Events with no unit follow the anchor.
        var evs = plan["events"] as Array;
        for (var i = 0; i < evs.size(); i++) {
            if (evs[i]["unit"] == null) { evs[i]["unit"] = plan["anchor"].equals("time") ? "t" : "d"; }
        }
        return { "ok" => err == null, "plan" => plan, "error" => err, "warnings" => warnings };
    }

    // Rider file + today's plan, as engine/dp1.js mergePlans.
    function merge(rider as Dictionary, plan as Dictionary) as Dictionary {
        var rules = {} as Dictionary;
        var rr = rider["rules"] as Dictionary, pr = plan["rules"] as Dictionary;
        var kinds = rr.keys();
        var pk = pr.keys();
        for (var i = 0; i < pk.size(); i++) { if (kinds.indexOf(pk[i]) < 0) { kinds.add(pk[i]); } }
        for (var i = 0; i < kinds.size(); i++) {
            var k = kinds[i];
            var p = pr[k] as Dictionary?, r = rr[k] as Dictionary?;
            if (p != null && p["off"] != null) { continue; }
            if (p == null && r != null && r["off"] != null) { continue; }
            var m = {} as Dictionary;
            if (r != null) { var ks = r.keys(); for (var j = 0; j < ks.size(); j++) { m[ks[j]] = r[ks[j]]; } }
            if (p != null) { var ks = p.keys(); for (var j = 0; j < ks.size(); j++) { m[ks[j]] = p[ks[j]]; } }
            m.remove("off");
            rules[k] = m;
        }
        var params = {} as Dictionary;
        var rp = rider["params"] as Dictionary, pp = plan["params"] as Dictionary;
        var ks = rp.keys();
        for (var j = 0; j < ks.size(); j++) { params[ks[j]] = rp[ks[j]]; }
        ks = pp.keys();
        for (var j = 0; j < ks.size(); j++) { params[ks[j]] = pp[ks[j]]; }

        // Bands come whole from the plan if it has any, else from the rider file; the anchor goes with them.
        var usePlan = (plan["bands"] as Array).size() > 0 || (rider["bands"] as Array).size() == 0;
        var src = usePlan ? plan : rider, other = usePlan ? rider : plan;
        var events = [] as Array;
        events.addAll(rider["events"] as Array);
        events.addAll(plan["events"] as Array);
        var supplies = (plan["supplies"] as Array).size() > 0 ? plan["supplies"] : rider["supplies"];
        var name = (plan["name"] as String).length() > 0 ? plan["name"] : rider["name"];
        return {
            "name" => name, "anchor" => src["anchor"], "len" => src["len"] != null ? src["len"] : other["len"],
            "params" => params, "rules" => rules, "bands" => src["bands"], "events" => events, "supplies" => supplies
        };
    }
}
