// Parity check: run the same synthetic ride through engine/engine.js and print every alert plus totals.
// ciq/source/Tests.mc runs the identical ride through the Monkey C port; the two outputs must match.
// The ride uses whole numbers only, so both languages generate exactly the same samples.
import { parseDP1, mergePlans } from "../engine/dp1.js";
import { Engine } from "../engine/engine.js";

export const RIDER = `DP1 Parity rider
P ftp=190 ring=30 cog=34 wheel=2155 minrpm=60
R ceil flat=145 climb=160 long=155 pitch=175
R vi max=1.2 win=600 warm=300
R fuel g=30 kj=180 gulps=6 gulp=20
END
`;
export const PLAN = `DP1 Parity plan
@ dist
F l 130 1000 1 Carb mix
F s 20 4 Dates
B 9000 0 0 f
B 3000 150 160 c w Test climb
E d20000 S Shop
E t1800 T Half hour
END
`;

export function sample(t, st) {
  const ph = t % 900;
  let v, power, cad;
  if (ph < 300) { v = 4; if (t % 5 === 0) st.alt += 1; power = 170 + ((t * 37) % 40); cad = 70; }
  else if (ph < 450) { v = 12; if (t % 2 === 0) st.alt -= 1; power = t % 10 < 3 ? 60 : 0; cad = power > 0 ? 60 : 0; }
  else {
    v = 8; power = 140 + ((t * 53) % 30); cad = 85;
    if (ph >= 600 && ph < 620) { power = 0; cad = 0; }   // coasting on the flat: HTFU
    if (ph >= 700 && ph < 730) power = 320;              // surge
  }
  st.dist += v;
  const dropout = t % 1000 >= 500 && t % 1000 < 505;
  return { dist: st.dist, alt: st.alt, power: dropout ? null : power, hr: 100 + Math.floor(power / 4), cad };
}

export function run(n = 3600) {
  const plan = mergePlans(parseDP1(RIDER).plan, parseDP1(PLAN).plan);
  const eng = new Engine(plan);
  const st = { dist: 0, alt: 100 };
  const out = [];
  let ackAt = null;
  for (let t = 1; t <= n; t++) {
    const s = sample(t, st);
    s.lap = ackAt === t;
    if (s.lap) ackAt = null;
    const f = eng.tick(s);
    for (const a of f.alerts) {
      out.push(`${a.t} ${a.kind} ${a.title} | ${a.text}`);
      if (a.kind === "fuel" && eng.fuelState.due && ackAt === null) ackAt = t + 60;
    }
  }
  const last = eng.all;
  out.push(`END t=${eng.t} ap=${last.ap.toFixed(2)} np=${last.np.toFixed(2)} vi=${eng.act.vi.toFixed(4)} kj=${eng.kj.toFixed(1)} htfu=${eng.htfu} logged=${Math.round(eng.fuelState.logged)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(run().join("\n"));
