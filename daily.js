// Section 3: every day of 2023 to 2025 as a thin bar, one row per year, shaded by how much of the day was cloudy.
/* global d3 */
import { $, binColor, buildSeg, pct, showTip, hideTip, drawLegend, addHatch, setText, setLive, setFinding } from "./app.js";
import { meta, STORY, NO_READING } from "./year.js";

export const SERIES = [
  { value: "coast", label: "Coast", name: "coast" },
  { value: "inland", label: "Inland valleys", name: "inland valleys", plural: true },
  { value: "county", label: "Whole county", name: "whole county" },
];
const DEFAULT_SERIES = "coast";
// Tropical Storm Hilary reached San Diego County on 20 August 2023. The marker is drawn only when the county series
// reads at least HILARY_MIN that day, so the label can never contradict the data.
const HILARY = { date: "2023-08-20", min: 95, label: "20 August 2023: Tropical Storm Hilary" };
const HALF = 50;          // "more than half cloudy"
const BAND = STORY.bandMonths;  // the months the band marks, as in section 1
const TIP = "strip";      // this section's claim on the shared tooltip
const BAND_PAD = 2;       // the band reaches this far above and below its row, so it frames the bars
const BAND_LABEL = "May and June";
const DAY_MS = 864e5;
const ROW = { h: 40, gap: 6 };
const MARGIN = { top: 52, right: 6, bottom: 44, left: 44 };  // the bottom holds the month names, then the run key
const NOTE_TOP = 14;      // baseline of the Hilary note, the top row; the band's label sits one row down, over its bracket, so the two never share a line
const INSET = 5;          // bars stop this far short of the row's top and bottom, so the band shows behind them
const MIN_MONTH_W = 30;   // below this width a month is named by its first letter
const EDGE = 3;
const fullDate = d3.utcFormat("%-d %B %Y");
const RUN_KEY = 26;       // the run key sits this far below the month names

let series = DEFAULT_SERIES, days, years, cur = null, hover = null, width = 0;
let byPointer = false;  // the strip was focused by a press, not by the keyboard
let geo;  // the current drawing's scale: {step, bar, rowTop, x}, rebuilt on every resize
const svg = () => d3.select("#strip");

export function buildDaily() {
  const d = meta.daily, t0 = Date.parse(d.start);
  days = d3.range(d.n).map((k) => ({ k, date: new Date(t0 + k * DAY_MS) }));
  years = d3.groups(days, (day) => day.date.getUTCFullYear()).map(([year, list]) => ({ year, list }));
  buildSeg("#series-radios", "series", SERIES, series, (v) => { series = v; recolour(); caption(); });
  d3.select("#strip-scale").call(drawLegend, "Share of the day's hours cloudy");
  const s = svg();
  s.on("pointermove", (event) => { hover = dayAt(event); show(event); })
    .on("pointerleave", () => { hover = null; show(); })
    .on("pointerdown", () => { byPointer = true; })
    .on("focus", () => { if (!byPointer) { cur ??= 0; show(); } })  // a mouse click focuses the strip but shows no day
    .on("blur", () => { cur = null; byPointer = false; show(); })
    .on("keydown", key);
  addEventListener("scroll", () => hideTip(TIP), { passive: true });
  // A width of 0 (the strip is mid-layout or hidden) would give the bars a negative width: wait for the next size.
  new ResizeObserver(() => { const w = $("strip").clientWidth; if (w && w !== width) draw(); }).observe($("strip"));
  draw();
}

const value = (k) => { const v = meta.daily[series][k]; return v === meta.noValue ? NaN : v; };
const doy = (date) => d3.utcDay.count(d3.utcYear(date), date);  // 0 for 1 January
const monthOf = (date) => date.getUTCMonth() + 1;

function draw() {
  const s = svg();
  width = $("strip").clientWidth;
  const h = MARGIN.top + years.length * ROW.h + (years.length - 1) * ROW.gap + MARGIN.bottom;
  s.attr("viewBox", `0 0 ${width} ${h}`).attr("height", h).selectAll("*").remove();
  addHatch(s, "hatch-strip");
  const span = Math.max(...years.map((y) => y.list.length));
  const step = (width - MARGIN.left - MARGIN.right) / span, bar = Math.max(step - Math.min(0.6, step * 0.2), 0.5);
  const x = (day) => MARGIN.left + doy(day.date) * step;
  const rowTop = (r) => MARGIN.top + r * (ROW.h + ROW.gap);

  years.forEach(({ year, list }, r) => {
    const g = s.append("g").attr("class", "row");
    const from = list.find((day) => monthOf(day.date) === BAND[0]), to = list.find((day) => monthOf(day.date) === BAND[1] + 1);
    g.append("rect").attr("class", "band").attr("x", x(from)).attr("width", x(to) - x(from)).attr("y", rowTop(r) - BAND_PAD).attr("height", ROW.h + 2 * BAND_PAD);
    g.append("text").attr("class", "axis").attr("x", MARGIN.left - 8).attr("y", rowTop(r) + ROW.h / 2).attr("dy", "0.32em").attr("text-anchor", "end").text(year);
    g.selectAll("rect.day").data(list).join("rect").attr("class", "day")
      .attr("x", x).attr("width", bar).attr("y", rowTop(r) + INSET).attr("height", ROW.h - 2 * INSET);
    if (r === 0) {
      const mid = (x(from) + x(to)) / 2, yb = MARGIN.top - 10;  // a bracket over the top row, as in section 2
      g.append("path").attr("class", "bracket").attr("d", `M${x(from)},${yb + 5}V${yb}H${x(to)}V${yb + 5}`);
      place(g.append("text").attr("class", "note"), BAND_LABEL, mid, yb - 6);
    }
  });
  // month names under the last row: the first of each month is the tick, the name sits in the middle of the month
  const first = years[0].list, last = years.length - 1, axisY = rowTop(last) + ROW.h + 15;
  const starts = d3.range(1, 13).map((m) => first.find((day) => monthOf(day.date) === m));
  const monthLen = (day) => d3.utcDay.count(day.date, d3.utcMonth.offset(day.date, 1));
  s.append("g").selectAll("text").data(starts).join("text").attr("class", "axis").attr("text-anchor", "middle")
    .attr("x", (day) => x(day) + (monthLen(day) * step) / 2).attr("y", axisY)
    .text((day) => { const n = d3.utcFormat("%B")(day.date); return monthLen(day) * step >= MIN_MONTH_W ? n.slice(0, 3) : n[0]; });
  s.append("g").selectAll("line").data(starts.slice(1)).join("line").attr("class", "tick").attr("x1", x).attr("x2", x)
    .attr("y1", rowTop(last) + ROW.h).attr("y2", rowTop(last) + ROW.h + 4);

  // the Hilary marker: a line down the 2023 row, labelled above it
  const hi = days.findIndex((day) => d3.utcFormat("%Y-%m-%d")(day.date) === HILARY.date);
  if (hi >= 0 && meta.daily.county[hi] >= HILARY.min && meta.daily.county[hi] !== meta.noValue) {
    const hx = x(days[hi]) + bar / 2;
    s.append("line").attr("class", "marker").attr("x1", hx).attr("x2", hx).attr("y1", NOTE_TOP + 4).attr("y2", rowTop(0) + ROW.h);
    const t = s.append("text").attr("class", "note").text(HILARY.label).attr("y", NOTE_TOP);
    const w = t.node().getComputedTextLength();
    t.attr("text-anchor", "start").attr("x", Math.max(Math.min(hx - 2, width - w - EDGE), EDGE));  // slid back inside, still over the marker
  }
  s.append("g").attr("class", "run");  // the longest gray run, drawn by recolour for the current series
  s.append("rect").attr("class", "cursor").attr("height", ROW.h).attr("visibility", "hidden");
  geo = { step, bar, rowTop, x, keyY: axisY + RUN_KEY };
  recolour();
  show();
}
/** Centres a label on cx at height y, slid back inside the chart if it would run past an edge. */
function place(sel, text, cx, y) {
  sel.text(text).attr("y", y).attr("text-anchor", "middle");
  const half = sel.node().getComputedTextLength() / 2;
  sel.attr("x", Math.min(Math.max(cx, half + EDGE), width - half - EDGE));
}

function recolour() {
  svg().selectAll("rect.day").attr("fill", (day) => { const v = value(day.k); return Number.isNaN(v) ? "url(#hatch-strip)" : binColor(v); })
    .classed("none", (day) => Number.isNaN(value(day.k)));
  $("strip-none-key").hidden = !days.some((day) => Number.isNaN(value(day.k)));  // the hatch is explained only when it appears
  drawRun();
  const label = SERIES.find((o) => o.value === series).label;
  svg().attr("aria-label", `Daily share of the day cloudy, ${label.toLowerCase()}, one bar per day from ${fullDate(days[0].date)} to ${fullDate(days[days.length - 1].date)}, one row per year. Darker means cloudier.`);
}

/** The longest run of consecutive days more than HALF cloudy (the caption's "more than half cloudy"), as {from, to, n}
 *  day indices, or null. A day with no reading ends a run. The first longest run wins a tie. */
function longestRun() {
  let best = null, start = 0;
  for (let k = 0; k <= days.length; k++) {
    if (k < days.length && value(k) > HALF) continue;
    const n = k - start;
    if (n > 0 && (!best || n > best.n)) best = { from: start, to: k - 1, n };
    start = k + 1;
  }
  return best;
}
/** Outlines the longest run on the strip (one box per year row it touches), keys it under the months, and writes the finding. */
function drawRun() {
  const g = svg().select("g.run");
  g.selectAll("*").remove();
  const run = longestRun(), el = $("s3-finding");
  el.hidden = !run;
  if (!run || !geo) return;
  for (const [r, { list }] of years.entries()) {
    const inRow = list.filter((day) => day.k >= run.from && day.k <= run.to);
    if (!inRow.length) continue;
    const x0 = geo.x(inRow[0]) - 1, x1 = geo.x(inRow[inRow.length - 1]) + geo.bar + 1;
    g.append("rect").attr("class", "run-box").attr("x", x0).attr("y", geo.rowTop(r)).attr("width", x1 - x0).attr("height", ROW.h);
  }
  g.append("rect").attr("class", "run-box").attr("x", MARGIN.left).attr("y", geo.keyY - 9).attr("width", 14).attr("height", 10);
  g.append("text").attr("class", "run-label").attr("x", MARGIN.left + 20).attr("y", geo.keyY).text(`Outlined: ${run.n} days in a row more than half cloudy`);
  const { name } = SERIES.find((o) => o.value === series);
  setFinding(el, `${run.n} days`, `in a row more than half cloudy, from ${fullDate(days[run.from].date)} to ${fullDate(days[run.to].date)}: `
    + `the longest gray run for the ${name} in the record.`);
}

// ---- reading, caption and keyboard -----------------------------------------------------------------------------

const dayReading = (day) => { const v = value(day.k); return Number.isNaN(v) ? NO_READING : `cloudy for ${pct(v)} of the day`; };
const dayText = (day) => `${fullDate(day.date)}: ${dayReading(day)}`;
function dayAt(event) {
  const [mx, my] = d3.pointer(event, $("strip")), g = geo;
  const r = years.findIndex((_, i) => my >= g.rowTop(i) && my < g.rowTop(i) + ROW.h);
  if (r < 0) return null;
  const list = years[r].list, k = Math.floor((mx - MARGIN.left) / g.step);
  return k >= 0 && k < list.length ? list[k] : null;
}
function show(pointer) {
  const day = hover ?? (cur === null ? null : days[cur]);
  const cursor = svg().select("rect.cursor");
  if (day) {
    const r = years.findIndex((y) => y.year === day.date.getUTCFullYear()), b = $("strip").getBoundingClientRect();
    cursor.attr("x", geo.x(day) - 1).attr("y", geo.rowTop(r)).attr("width", geo.bar + 2).attr("visibility", "visible");
    // a pointer reading follows the pointer; a keyboard reading sits under the day's bar
    showTip(fullDate(day.date), dayReading(day), pointer ? pointer.clientX : b.left + geo.x(day), pointer ? pointer.clientY : b.top + geo.rowTop(r) + ROW.h, TIP);
  } else { cursor.attr("visibility", "hidden"); hideTip(TIP); }
  caption();
}
function caption() {
  const { name, plural } = SERIES.find((o) => o.value === series);
  const counts = years.map(({ list }) => {
    const inBand = list.filter((day) => BAND.includes(monthOf(day.date)));
    return { n: inBand.length, over: inBand.filter((day) => value(day.k) > HALF).length };
  });
  const [a, b, c] = counts;
  const main = `In ${BAND_LABEL}, the ${name} ${plural ? "were" : "was"} more than half cloudy on ${a.over} of ${a.n} days in ${years[0].year}, ${b.over} in ${years[1].year} and ${c.over} in ${years[2].year}.`;
  const day = hover ?? (cur === null ? null : days[cur]);
  setLive($("strip-caption"), !day);  // a day reading follows every key press and pointer move: it is not announced
  setText($("strip-caption"), day ? `${main} ${dayText(day)}.` : main);
}
function key(event) {
  if (cur === null) {  // focused by a press: the first key shows the day the keyboard starts on
    if (event.key.startsWith("Arrow") || event.key.startsWith("Page") || event.key === "Home" || event.key === "End") { event.preventDefault(); cur = 0; byPointer = false; show(); }
    return;
  }
  const day = days[cur].date;
  const month = (n) => {  // the same day one month on or back, kept inside the shorter month
    const t = d3.utcMonth.offset(d3.utcMonth(day), n), len = d3.utcDay.count(t, d3.utcMonth.offset(t, 1));
    return days.findIndex((d) => +d.date === +t + Math.min(day.getUTCDate() - 1, len - 1) * DAY_MS);
  };
  const to = { ArrowLeft: cur - 1, ArrowRight: cur + 1, PageUp: month(-1), PageDown: month(1), Home: 0, End: days.length - 1 }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  if (to >= 0 && to < days.length) { cur = to; hover = null; show(); }
}
