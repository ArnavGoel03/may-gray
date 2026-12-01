// The full-year data (data/year.bin and data/year.json) and the readings every year section shares: the share of days
// cloudy by month, hour and place, the plan the heat maps hand to the planner, and the loading and failure states.
/* global d3 */
import { data, state, COASTAL, at, boxAverage } from "./app.js";

export let meta, cube;
const FIRST_MONTH = 1;  // months are numbered from 1 in year.json
const PLAN_DEFAULT = { month: 6, hour: 10 };  // June at 10 AM: the planner opens on the story's own example

export async function loadYear() {
  const [m, buf] = await Promise.all([d3.json("data/year.json"), d3.buffer("data/year.bin")]);
  const bytes = new Uint8Array(buf);
  // One byte per month, hour and cell, on the same grid as cloud.json: anything else is a different export.
  if (m.nlat !== data.nlat || m.nlon !== data.nlon || bytes.length !== m.months.length * m.hours.length * m.nlat * m.nlon) {
    throw new Error("year.bin does not match year.json and cloud.json");
  }
  meta = m;
  cube = bytes;
}

const monthDate = (month) => new Date(Date.UTC(2000, month - 1, 1));  // the year is irrelevant: only the name is used
export const monthName = (month) => d3.utcFormat("%B")(monthDate(month));
export const monthShort = (month) => d3.utcFormat("%b")(monthDate(month));
export const clearOf = (cloudy) => 100 - cloudy;
export const NO_READING = "Not enough scans to say.";

/** Share of days cloudy (percent) for one cell, month and local hour, or NaN when the cell has no value. */
function cell(month, hour, i, j) {
  const k = ((month - FIRST_MONTH) * meta.hours.length + (hour - meta.hours[0])) * data.nlat * data.nlon + i * data.nlon + j;
  return cube[k] === meta.noValue ? NaN : cube[k];
}
/** Share of days cloudy at a place or picked cell ({i, j}), averaged over the same 3 x 3 box as section 1. */
export const cloudy = (month, hour, c) => boxAverage(c.i, c.j, (a, b) => cell(month, hour, a, b));
export const coastCloudy = (month, hour) => d3.mean(COASTAL, (n) => cloudy(month, hour, at(n))) ?? NaN;

/** The index of the largest (or smallest) finite value, or -1 when there is none. */
export const argBest = (vals, sign) => vals.reduce((best, v, k) => (Number.isNaN(v) || (best >= 0 && sign * (v - vals[best]) <= 0) ? best : k), -1);

// The month and hour the planner shows. A heat map square sets them; the planner's own selects and bars do too.
export const plan = { ...PLAN_DEFAULT };
const planListeners = [];
export const onPlan = (fn) => planListeners.push(fn);
export function setPlan(next) {
  Object.assign(plan, next);
  for (const fn of planListeners) fn();
}

/** The name of the place the sections are showing: a named place, else "Picked cell" (as in the line chart). */
export const placeName = () => state.pick.name ?? "Picked cell";

// ---- loading and failure ---------------------------------------------------------------------------------------

/** Replaces the "Loading" line in every year section: with an error, or with nothing once the charts are drawn. */
export function setYearStatus(text, isError = false) {
  for (const s of document.querySelectorAll(".year-status")) {
    s.textContent = text ?? "";
    s.hidden = !text;
    s.classList.toggle("error", isError);
  }
}
export function showYearBodies() {
  for (const el of document.querySelectorAll(".year-body")) el.hidden = false;
}
