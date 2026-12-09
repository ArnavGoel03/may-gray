// The plan lives in the page address, so a link opens on the same place, month and hour: ?place=Ramona&month=6&hour=10,
// or ?cell=12,40 for a map cell with no name. The address is rewritten in place (no new history entry) whenever the pick
// or the plan changes, and anything in it that is not a known place, month, hour or grid cell is ignored. A pick made in
// section 1 in the second before the year data arrives is replaced by the link's place: the link is what was opened.
import { $, data, state, PLACES, pickPlace, pickCell, onPick } from "./app.js";
import { meta, plan, setPlan, onPlan } from "./year.js";

const KEYS = ["place", "cell", "month", "hour"];
const int = (s) => (/^\d{1,3}$/.test(s ?? "") ? Number(s) : NaN);

/** Applies a plan found in the address. Returns true when it held one, so the page can scroll to the planner. */
export function applySharedPlan() {
  const q = new URLSearchParams(location.search);
  let found = false;
  const place = q.get("place");
  if (place !== null && Object.hasOwn(PLACES, place)) { pickPlace(place); found = true; }
  else {
    const parts = (q.get("cell") ?? "").split(","), [i, j] = parts.map(int);
    if (parts.length === 2 && i >= 0 && i < data.nlat && j >= 0 && j < data.nlon) { pickCell(i, j); found = true; }
  }
  const month = int(q.get("month")), hour = int(q.get("hour")), next = {};
  if (meta.months.includes(month)) next.month = month;
  if (meta.hours.includes(hour)) next.hour = hour;
  if (Object.keys(next).length) { setPlan(next); found = true; }
  return found;
}

/** From now on, keeps the address in step with the pick and the plan. Other parameters and the #fragment are kept. */
export function trackSharedPlan() {
  const write = () => {
    const url = new URL(location.href);
    for (const k of KEYS) url.searchParams.delete(k);
    const p = state.pick;
    if (p.name) url.searchParams.set("place", p.name);
    else url.searchParams.set("cell", `${p.i},${p.j}`);
    url.searchParams.set("month", plan.month);
    url.searchParams.set("hour", plan.hour);
    // Browsers rate-limit replaceState (Safari throws after about 100 calls in 30 s): a missed address update is harmless.
    if (url.href !== location.href) try { history.replaceState(history.state, "", url); } catch { /* keep the old address */ }
  };
  onPick(write);
  onPlan(write);
}

/** Brings the planner into view for someone who opened a shared plan. */
export const showPlanner = () => $("plan-place")?.closest("section")?.scrollIntoView({ block: "start" });
