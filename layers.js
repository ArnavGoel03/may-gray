// Section 4's figure: how often a low cloud deck covered the coast and the inland valleys through the day, and how warm the
// ground was on the clear scans, month by month. The layers are optional: without them nothing here is shown.
/* global d3 */
import { $, buildSeg, hourLabel, COASTAL, INLAND } from "./app.js";
import { SERIES } from "./daily.js";
import { meta, STORY, monthName, monthShort, hasLayers, layerMeta, groupLayer } from "./year.js";

// Two small charts, one line each for the coast and the inland valleys. The right margin holds the end labels; 112 fits
// "Inland valleys" in bold at phone text size (13 units, as in style.css). The left one fits "120°F" at the same size.
const CHART = { w: 420, h: 240, top: 12, right: 112, bottom: 34, left: 50 };
const LABEL_GAP = 8;       // units between a line's last point and its end label
const MIN_GAP = 17;        // one label line (13 units of text) plus breathing room, so two end labels never touch
const DOT_R = 2.5;         // a reading with a gap on both sides would otherwise draw nothing
const GROUND_TICKS = 4;
const EARLY = STORY.earlyHour;  // the caption's reading: the early hour, when the gap between coast and valleys is widest

let month = STORY.month, lines, charts;

export function buildLayers() {
  if (!hasLayers()) return;
  // Only the coast and the valleys: the county series section 3 also offers has no places to average here.
  lines = SERIES.filter((s) => s.value !== "county").map((s) => ({ ...s, names: s.value === "coast" ? COASTAL : INLAND }));
  charts = [
    { id: "layers-low", plane: "low", y: d3.scaleLinear([0, 100], [CHART.h - CHART.bottom, CHART.top]), ticks: [0, 25, 50, 75, 100], fmt: (v) => `${v}%` },
    { id: "layers-ground", plane: "ground", y: groundScale(), fmt: (v) => `${v}°F` },
  ];
  charts[1].ticks = charts[1].y.ticks(GROUND_TICKS);
  // lowTopM is metres; the page says kilometres with at most one decimal
  const km = +(layerMeta.lowTopM / 1000).toFixed(1);
  $("layers-intro").textContent = "The satellite also measures how high each cloud's top is and, where the sky is clear, how warm the ground is. "
    + `Cloud with its top under ${km} km counts as low cloud, which in late spring is the marine layer; the charts below follow it and the ground through the day.`;
  buildSeg("#layers-months", "layers-month", meta.months.map((m) => ({ value: m, label: monthShort(m) })), month, (m) => { month = m; render(); });
  $("source").textContent += ` ${layerMeta.sources.low}. ${layerMeta.sources.ground}.`;
  $("layers-intro").hidden = false;
  $("layers").hidden = false;
  render();
}

/** One ground temperature scale for every month, so switching months compares like with like. */
function groundScale() {
  const all = meta.months.flatMap((m) => meta.hours.flatMap((h) => lines.map((l) => groupLayer("ground", l.names, m, h))));
  return d3.scaleLinear(d3.extent(all), [CHART.h - CHART.bottom, CHART.top]).nice();
}

function render() {
  for (const chart of charts) draw(chart);
  const a = lowSentence(), b = groundSentence();
  $("layers-caption").textContent = [a, b].filter(Boolean).join(" ");
  // each chart states in words the reading its caption sentence gives
  for (const [chart, sentence] of [[charts[0], a], [charts[1], b]]) {
    const title = $(chart.id).closest(".panel").querySelector("h3").textContent;
    $(chart.id).setAttribute("aria-label", sentence ? `${title}. ${sentence}` : title);
  }
}

// The readings in the caption are rounded once, here, and the difference is of the two rounded readings, so the numbers add up.
const early = (plane, line) => Math.round(groupLayer(plane, line.names, month, EARLY));
function lowSentence() {
  const [coast, inland] = lines.map((l) => early("low", l));
  if ([coast, inland].some(Number.isNaN)) return "";
  return `In ${monthName(month)}, at ${hourLabel(EARLY)} the low deck covered the coast on ${coast}% of scans and the inland valleys on ${inland}%.`;
}
function groundSentence() {
  const [coast, inland] = lines.map((l) => early("ground", l));
  const d = inland - coast;
  if (Number.isNaN(d)) return "";
  const gap = d === 0 ? "the inland and coastal ground were the same temperature"
    : `the inland ground was ${Math.abs(d)} ${Math.abs(d) === 1 ? "degree" : "degrees"} F ${d > 0 ? "warmer" : "cooler"} than the coast's`;
  return `On clear scans that hour ${gap}.`;
}

function draw({ id, plane, y, ticks, fmt }) {
  const { w, h, top, right, bottom, left } = CHART;
  const svg = d3.select(`#${id}`).attr("viewBox", `0 0 ${w} ${h}`);
  svg.selectAll("*").remove();
  const x = d3.scaleLinear([0, meta.hours.length - 1], [left, w - right]);
  svg.append("g").attr("class", "grid").selectAll("line").data(ticks).join("line")
    .attr("x1", left).attr("x2", w - right).attr("y1", y).attr("y2", y);
  svg.append("g").selectAll("text").data(ticks).join("text")
    .attr("x", left - 6).attr("y", y).attr("dy", "0.32em").attr("text-anchor", "end").text(fmt);
  // Every other hour is labelled, so the labels do not collide when the chart is narrow.
  svg.append("g").selectAll("text").data(meta.hours.map((hr, k) => ({ hr, k })).filter((d) => d.k % 2 === 0)).join("text")
    .attr("x", (d) => x(d.k)).attr("y", h - bottom + 22).attr("text-anchor", "middle").text((d) => hourLabel(d.hr));

  const rows = lines.map((l) => ({ ...l, vals: meta.hours.map((hr) => groupLayer(plane, l.names, month, hr)) }));
  // A line stops where there is no reading and starts again after it; it never drops to zero.
  const path = d3.line().defined((v) => !Number.isNaN(v)).x((v, k) => x(k)).y((v) => y(v));
  const ends = rows.map((r) => r.vals.findLastIndex((v) => !Number.isNaN(v)));
  const labelY = ends.map((k, n) => (k < 0 ? NaN : y(rows[n].vals[k])));
  if (labelY.every((v) => !Number.isNaN(v)) && Math.abs(labelY[0] - labelY[1]) < MIN_GAP) {
    const mid = (labelY[0] + labelY[1]) / 2, up = labelY[0] <= labelY[1] ? -1 : 1;
    labelY[0] = mid + (up * MIN_GAP) / 2;
    labelY[1] = mid - (up * MIN_GAP) / 2;
  }
  rows.forEach((r, n) => {
    const g = svg.append("g").attr("class", `series ${r.value}`);
    g.append("path").attr("d", path(r.vals));
    g.selectAll("circle").data(r.vals.map((v, k) => ({ v, k })).filter((d) => !Number.isNaN(d.v))).join("circle")
      .attr("cx", (d) => x(d.k)).attr("cy", (d) => y(d.v)).attr("r", DOT_R);
    if (ends[n] >= 0) g.append("text").attr("x", x(ends[n]) + LABEL_GAP).attr("y", labelY[n]).attr("dy", "0.32em").text(r.label);
  });
}
