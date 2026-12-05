// Section 5's main figure, a Hovmoller diagram: distance along a line from the coast to the foothills across, and the
// hour of the day down. Each cell is coloured with the cloud ramp of the maps, and a step line marks the first hour each
// place was usually clear, by the rule of the burn-off map in section 2.
/* global d3 */
import { $, buildSeg, binColor, hourLabel, addHatch, drawLegend, showTip, hideTip, setText, PLACES, data, boxAverage } from "./app.js";
import { meta, cell, monthName, monthShort, NO_READING, STORY } from "./year.js";
import { burnClass, byWords, clause } from "./burn.js";

// TITLE and caption wording pending owner approval.
const WORDING = {
  title: "Pacific Beach to Alpine, hour by hour",
  /** The caption for the two named places' burn-off classes (burn.js classes), or NO_READING when either has none. */
  caption: (month, valley, coast) => (Number.isNaN(valley) || Number.isNaN(coast) ? NO_READING
    : `In ${monthName(month)}, El Cajon ${clause(valley) ?? `was usually clear ${byWords(valley)}`}; `
      + `Pacific Beach ${clause(coast) ?? byWords(coast)}.`),
};

const TRANSECT = ["Pacific Beach", "El Cajon", "Alpine"];  // a polyline through these places, in this order
const COAST = TRANSECT[0], VALLEY = TRANSECT[1];            // the two the caption names
const TICK_KM = 10;        // an axis tick every 10 km
const EARTH_KM = 6371;     // mean radius for the haversine distance
const CHART = { w: 480, h: 300, top: 6, right: 14, bottom: 54, left: 62 };  // the left holds the hour labels, wide enough for "10 AM" at the phone floor size; the bottom holds the km ticks and the place names
const AXIS = { tick: 4, label: 17, mark: [24, 29], name: 44 };              // offsets below the plot, in chart units

let month = STORY.month, cols, edges, marks, svg, cellsG, line, hover;
const rows = () => meta.hours.length;
const rowH = () => (CHART.h - CHART.top - CHART.bottom) / rows();
const plotW = () => CHART.w - CHART.left - CHART.right;
const plotBottom = () => CHART.top + rows() * rowH();

const rad = (d) => (d * Math.PI) / 180;
/** Great-circle distance in km between two [lat, lon] points. */
function haversine([la1, lo1], [la2, lo2]) {
  const a = Math.sin(rad(la2 - la1) / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

/** The transect sampled every grid step (0.02 degrees of distance), each leg split into equal parts no longer than a step so
 *  that every named place is itself a sample. A sample is {lat, lon, km, i, j}: its grid cell and its distance from the start. */
function sampleTransect() {
  const pts = TRANSECT.map((n) => PLACES[n]), out = [], at = {};
  pts.slice(1).forEach((b, leg) => {
    const a = pts[leg], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / meta.step);
    for (let k = leg === 0 ? 0 : 1; k <= n; k++) {
      const lat = a[0] + ((b[0] - a[0]) * k) / n, lon = a[1] + ((b[1] - a[1]) * k) / n;
      const km = out.length ? out[out.length - 1].km + haversine([out[out.length - 1].lat, out[out.length - 1].lon], [lat, lon]) : 0;
      out.push({ lat, lon, km, i: Math.round((lat - meta.lat0) / meta.step), j: Math.round((lon - meta.lon0) / meta.step) });
      if (k === n) at[TRANSECT[leg + 1]] = out.length - 1;
      if (leg === 0 && k === 0) at[TRANSECT[0]] = 0;
    }
  });
  return { samples: out, at };
}

/** The share cloudy at each hour for one sample: the page's 3 x 3 box average, rounded once as every page figure is. */
const readings = (s, m) => meta.hours.map((h) => Math.round(boxAverage(s.i, s.j, (a, b) => cell(m, h, a, b))));
/** The burn-off class of one sample, as burn.js reads it (the first hour under half of days cloudy). */
const classOf = (c) => burnClass((h) => c.vals[h - meta.hours[0]]);

export function buildHov() {
  const { samples, at } = sampleTransect();
  cols = samples.map((s) => ({ ...s }));
  marks = TRANSECT.map((name) => ({ name, col: at[name], km: cols[at[name]].km }));
  const total = cols[cols.length - 1].km;
  // each column spans halfway to its neighbours, so the cells tile the whole distance
  edges = [0, ...cols.slice(1).map((c, k) => (c.km + cols[k].km) / 2), total];
  $("hov-title").textContent = WORDING.title;
  svg = d3.select("#hov-chart").attr("viewBox", `0 0 ${CHART.w} ${CHART.h}`);
  addHatch(svg, "hatch-hov");
  drawAxes(total);
  cellsG = svg.append("g").attr("class", "cells");
  line = svg.append("path").attr("class", "burn-line");
  hover = svg.append("rect").attr("class", "hover").attr("visibility", "hidden");
  svg.on("pointerleave", (e) => { if (e.pointerType !== "touch") clearHover(); });
  addEventListener("scroll", clearHover, { passive: true });  // a touch reading goes when the page moves, as on the map
  buildSeg("#hov-months", "hov-month", meta.months.map((m) => ({ value: m, label: monthShort(m) })), month, (m) => { month = m; render(); });
  drawLegend(d3.select("#hov-scale"));
  render();
}

const xOf = (km) => CHART.left + (km / edges[edges.length - 1]) * plotW();
const hourY = (k) => CHART.top + k * rowH();

function drawAxes(total) {
  const bottom = plotBottom();
  svg.append("g").attr("class", "hours").selectAll("text").data(meta.hours).join("text")
    .attr("x", CHART.left - 6).attr("y", (h, k) => hourY(k) + rowH() / 2).attr("dy", "0.32em").attr("text-anchor", "end").text((h) => hourLabel(h));
  const ticks = d3.range(0, total, TICK_KM);
  const axis = svg.append("g").attr("class", "axis");
  axis.selectAll("line").data(ticks).join("line").attr("x1", xOf).attr("x2", xOf).attr("y1", bottom).attr("y2", bottom + AXIS.tick);
  axis.selectAll("text").data(ticks).join("text").attr("x", xOf).attr("y", bottom + AXIS.label).attr("text-anchor", "middle").text((v) => `${v} km`);
  const anchor = (k) => (k === 0 ? "start" : k === marks.length - 1 ? "end" : "middle");  // the end names stay inside the chart
  const places = svg.append("g").attr("class", "places");
  places.selectAll("line").data(marks).join("line").attr("x1", (d) => xOf(d.km)).attr("x2", (d) => xOf(d.km))
    .attr("y1", bottom + AXIS.mark[0]).attr("y2", bottom + AXIS.mark[1]);
  places.selectAll("text").data(marks).join("text").attr("x", (d) => xOf(d.km)).attr("y", bottom + AXIS.name)
    .attr("text-anchor", (d, k) => anchor(k)).text((d) => d.name);
}

function render() {
  for (const c of cols) c.vals = readings(c, month);
  const items = cols.flatMap((c, ci) => meta.hours.map((h, k) => ({ c, ci, h, k, v: c.vals[k] })));
  cellsG.selectAll("rect").data(items).join("rect")
    .attr("x", (d) => xOf(edges[d.ci])).attr("width", (d) => xOf(edges[d.ci + 1]) - xOf(edges[d.ci]) + 0.5)  // half a unit of overlap hides hairline gaps
    .attr("y", (d) => hourY(d.k)).attr("height", rowH() + 0.5)
    .attr("data-col", (d) => d.ci).attr("data-hour", (d) => d.h).attr("data-cloudy", (d) => (Number.isNaN(d.v) ? "" : d.v))
    .attr("fill", (d) => (Number.isNaN(d.v) ? "url(#hatch-hov)" : binColor(d.v)))
    .on("pointermove", showReading).on("pointerdown", showReading);
  const classes = cols.map(classOf);
  line.attr("d", stepPath(classes)).attr("data-steps", classes.map((c) => (Number.isNaN(c) ? "" : c)).join(","));
  const text = WORDING.caption(month, classes[marks.find((m) => m.name === VALLEY).col], classes[marks.find((m) => m.name === COAST).col]);
  setText($("hov-caption"), text);
  $("hov-chart").setAttribute("aria-label", text);
  clearHover();
}

/** The step line: across each column at the top edge of its first clear hour (the bottom edge when it never clears), joined
 *  by vertical steps, and broken where a column has no reading. */
function stepPath(classes) {
  let d = "", open = false;
  classes.forEach((c, ci) => {
    if (Number.isNaN(c)) { open = false; return; }
    const y = hourY(c).toFixed(2);  // class === hours.length is the bottom edge
    d += open ? `V${y}H${xOf(edges[ci + 1]).toFixed(2)}` : `M${xOf(edges[ci]).toFixed(2)},${y}H${xOf(edges[ci + 1]).toFixed(2)}`;
    open = true;
  });
  return d;
}

function showReading(event, d) {
  const where = `${d.c.lat.toFixed(2)} N, ${Math.abs(d.c.lon).toFixed(2)} W`;
  const what = Number.isNaN(d.v) ? NO_READING : `Cloudy on ${d.v}% of days at ${hourLabel(d.h)}.`;
  hover.attr("x", xOf(edges[d.ci])).attr("y", hourY(d.k)).attr("width", xOf(edges[d.ci + 1]) - xOf(edges[d.ci])).attr("height", rowH()).attr("visibility", "visible");
  showTip(where, what, event.clientX, event.clientY, "hov");
}
function clearHover() {
  hover?.attr("visibility", "hidden");
  hideTip("hov");
}
