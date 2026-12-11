// Rider + plan files shared by the planner and the simulator: your edits live in this browser
// (localStorage, per plan code) until you publish them; both pages read and write the same copy.

const key = (code, f) => `directeur:${code}:${f}`;
const FILES = ["rider.yaml", "current.yaml"];

async function fetchRepo(code, f) {
  const res = await fetch(new URL(`../p/${encodeURIComponent(code)}/${f}?t=${Date.now()}`, import.meta.url));
  if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
  return res.text();
}

/** Load both files: this browser's edits if any, else the repo's. */
export async function loadPlans(code, { fromRepo = false } = {}) {
  const out = {};
  let local = false;
  for (const f of FILES) {
    const mine = fromRepo ? null : localStorage.getItem(key(code, f));
    if (mine != null) { out[f] = mine; local = true; }
    else out[f] = await fetchRepo(code, f);
  }
  return { rider: out["rider.yaml"], plan: out["current.yaml"], local };
}

/** Save edits; returns whether they now differ from what was loaded from the repo (best effort). */
export function savePlans(code, rider, plan) {
  localStorage.setItem(key(code, "rider.yaml"), rider);
  localStorage.setItem(key(code, "current.yaml"), plan);
}

/** Files whose copy in this browser differs from the repo's (fetches the repo's). */
export async function localChanges(code) {
  const out = [];
  for (const f of FILES) {
    const mine = localStorage.getItem(key(code, f));
    if (mine != null && mine !== (await fetchRepo(code, f))) out.push(f);
  }
  return out;
}

export function forgetLocal(code) {
  for (const f of FILES) localStorage.removeItem(key(code, f));
}

/** Call back when the other page (another tab) changes the same plan. */
export function onOtherTabChange(getCode, cb) {
  window.addEventListener("storage", (e) => {
    const code = getCode();
    if (e.key === key(code, "rider.yaml")) cb("rider", e.newValue);
    if (e.key === key(code, "current.yaml")) cb("plan", e.newValue);
  });
}
