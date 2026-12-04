// The full-year data (data/year.bin and data/year.json) and the readings every year section shares: the share of days
// cloudy by month, hour and place, the plan the heat maps hand to the planner, and the loading and failure states.
/* global d3 */
import { data, state, COASTAL, PICKED, at, boxAverage } from "./app.js";

export let meta, cube;
// The cloud top height and ground temperature planes (data/layers.bin and layers.json). Optional: null when they failed
// to load or do not match the year data, and every reading above still works without them.
export let layerMeta = null, layerCube = null;
export const hasLayers = () => layerMeta !== null;
const FIRST_MONTH = 1;  // months are numbered from 1 in year.json
// The story's own examples, defined once: May and June are the gray months, June is the month the takeaway and the
// planner open on, 8 AM is the early hour on the coast and 10 AM the later one in the valleys.
export const STORY = { bandMonths: [5, 6], month: 6, earlyHour: 8, lateHour: 10 };
export const OF_TEN = 10;  // "clear on about k of 10 days"
export const daysOfTen = (clear) => Math.round(clear / (100 / OF_TEN));
/** Of OF_TEN days, how many were clear (k), had low marine cloud (m) and had other cloud (o). The low deck takes its share of
 *  the days that were not clear first, and never more than are left: the two shares are rounded apart and can add up to more. */
export function splitDays(clear, low) {
  const k = daysOfTen(clear), m = Math.min(OF_TEN - k, daysOfTen(low));
  return { k, m, o: OF_TEN - k - m };
}
const PLAN_DEFAULT = { month: STORY.month, hour: STORY.lateHour };

/** Loads the year data. Resolves as soon as it is in, with `layersReady`: a promise that settles once the optional layers
 *  have been tried, so a slow or missing layers file never holds the year sections back. */
export async function loadYear() {
  const layers = fetchLayers();  // started with the year data, but not waited for
  const [m, buf] = await Promise.all([d3.json("data/year.json"), d3.buffer("data/year.bin")]);
  const bytes = new Uint8Array(buf);
  // One byte per month, hour and cell, on the same grid as cloud.json: anything else is a different export.
  if (m.nlat !== data.nlat || m.nlon !== data.nlon || bytes.length !== m.months.length * m.hours.length * m.nlat * m.nlon) {
    throw new Error("year.bin does not match year.json and cloud.json");
  }
  const d = m.daily;
  if (!d || !["coast", "inland", "county"].every((k) => d[k]?.length === d.n) || m.monthDays?.length !== m.months.length) {
    throw new Error("year.json daily series or month day counts do not match");
  }
  meta = m;
  cube = bytes;
  return { layersReady: layers.then(acceptLayers) };
}

/** The layer files, or null when either request fails: a missing layer never fails the year data or section 1. */
async function fetchLayers() {
  try {
    const [m, buf] = await Promise.all([d3.json("data/layers.json"), d3.buffer("data/layers.bin")]);
    return { m, bytes: new Uint8Array(buf) };
  } catch (err) {
    console.warn("layers not loaded", err);
    return null;
  }
}
/** Keeps the layers only when they sit on the same grid, months and hours as the year data and the file is the right length. */
function acceptLayers(layers) {
  const m = layers?.m;
  const same = (a, b) => a?.length === b.length && a.every((v, k) => v === b[k]);
  if (!m || m.nlat !== data.nlat || m.nlon !== data.nlon || !same(m.months, meta.months) || !same(m.hours, meta.hours)
    || !["low", "ground"].every((p) => m.planes?.includes(p)) || layers.bytes.length !== m.planes.length * m.months.length * m.hours.length * m.nlat * m.nlon) {
    if (m) console.warn("layers.bin does not match layers.json and year.json");
    return;
  }
  layerMeta = m;
  layerCube = layers.bytes;
}

const monthDate = (month) => new Date(Date.UTC(2000, month - 1, 1));  // the year is irrelevant: only the name is used
export const monthName = (month) => d3.utcFormat("%B")(monthDate(month));
export const monthShort = (month) => d3.utcFormat("%b")(monthDate(month));
export const clearOf = (cloudy) => 100 - cloudy;
export const NO_READING = "Not enough scans to say.";

/** Share of days cloudy (percent) for one cell, month and local hour, or NaN when the cell has no value. */
export function cell(month, hour, i, j) {
  const k = ((month - FIRST_MONTH) * meta.hours.length + (hour - meta.hours[0])) * data.nlat * data.nlon + i * data.nlon + j;
  return cube[k] === meta.noValue ? NaN : cube[k];
}
/** Share of days cloudy at a place or picked cell ({i, j}), averaged over the same 3 x 3 box as section 1. */
const boxCloudy = (month, hour, c) => boxAverage(c.i, c.j, (a, b) => cell(month, hour, a, b));
// Rounded once, here: every page figure is this whole number, and clear is 100 minus it, so the two always add up to 100.
export const cloudy = (month, hour, c) => Math.round(boxCloudy(month, hour, c));
export const coastCloudy = (month, hour) => Math.round(d3.mean(COASTAL, (n) => boxCloudy(month, hour, at(n))) ?? NaN);

/** A layer reading (percent of scans, or degrees F) for one cell, month and local hour, or NaN when it has no value. */
function layerCell(plane, month, hour, i, j) {
  const cells = data.nlat * data.nlon, size = layerMeta.months.length * layerMeta.hours.length * cells;
  const k = layerMeta.planes.indexOf(plane) * size + ((month - layerMeta.months[0]) * layerMeta.hours.length + (hour - layerMeta.hours[0])) * cells + i * data.nlon + j;
  return layerCube[k] === layerMeta.noValue ? NaN : layerCube[k];
}
const boxLayer = (plane, month, hour, c) => boxAverage(c.i, c.j, (a, b) => layerCell(plane, month, hour, a, b));
// Rounded once, where the reading is made, as the cloudy share is.
/** Share of scans with a low cloud deck (percent) at a place or picked cell, or NaN. */
export const lowShare = (month, hour, c) => Math.round(boxLayer("low", month, hour, c));
/** Median ground temperature on clear scans (degrees F) at a place or picked cell, or NaN. */
export const groundF = (month, hour, c) => Math.round(boxLayer("ground", month, hour, c));
/** The mean of a layer over several named places (the coast, the inland valleys), unrounded, or NaN when none has a reading. */
export const groupLayer = (plane, names, month, hour) => d3.mean(names, (n) => boxLayer(plane, month, hour, at(n))) ?? NaN;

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
export const placeName = () => state.pick.name ?? PICKED;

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
