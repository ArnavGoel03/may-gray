// Section 2: two heat maps of the share of days cloudy, month by hour, for the chosen place and for the coastal average.
/* global d3 */
import { $, binColor, hourLabel, pct, state, onPick, showTip, hideTip, drawLegend, addHatch, setText, setLive, setFinding } from "./app.js";
import { meta, cloudy, coastCloudy, monthName, monthShort, setPlan, argBest, placeName, STORY, NO_READING } from "./year.js";

// Heat map drawing, in SVG units: the left margin holds the hour labels, the top margin the bracket over the cloudiest
// months, the bottom margin the month names and the marker under the clearest month.
const CELL = { w: 30, h: 20 };
const MARGIN = { top: 56, right: 8, bottom: 52, left: 46 };  // top: the bracket label, and above it the early-hour callout on its own line
const BRACKET = "May Gray and June Gloom";
const EDGE = 3;           // an annotation label keeps this far from the edge of its chart
const TIP = "heat";  // this section's claim on the shared tooltip
const COAST_TITLE = "Coastal average";
const CALLOUT = `Clearest at ${hourLabel(STORY.earlyHour)}`;  // the label over the coastal map's outlined square  // the coastal panel's title, written into the page by buildSeason

const panels = [
  { id: "heat-place", named: true, read: (m, h) => cloudy(m, h, state.pick), bracket: false },
  { id: "heat-coast", named: false, read: coastCloudy, bracket: true },
];
const shown = { hour: undefined, reading: null };  // the hour the caption is about, and the hovered square's reading
let months, hours;

const x = (m) => MARGIN.left + (m - months[0]) * CELL.w;
const y = (hr) => MARGIN.top + (hr - hours[0]) * CELL.h;

export function buildSeason() {
  months = meta.months;
  hours = meta.hours;
  shown.hour = hours[0];
  // a fallback font can set the hour labels wider than the margin: grow it to the widest, measured in the browser
  const probe = d3.select(`#${panels[0].id}`).append("text").attr("class", "axis");
  const widest = d3.max(hours, (hr) => probe.text(hourLabel(hr)).node().getComputedTextLength());
  probe.remove();
  MARGIN.left = Math.max(MARGIN.left, Math.ceil(widest) + 6 + EDGE);
  const w = MARGIN.left + months.length * CELL.w + MARGIN.right, h = MARGIN.top + hours.length * CELL.h + MARGIN.bottom;
  for (const p of panels) {
    const svg = d3.select(`#${p.id}`).attr("viewBox", `0 0 ${w} ${h}`);
    p.w = w;
    svg.selectAll("*").remove();
    addHatch(svg, `hatch-${p.id}`);
    svg.append("g").selectAll("text").data(hours).join("text").attr("class", "axis")
      .attr("x", MARGIN.left - 6).attr("y", (hr) => y(hr) + CELL.h / 2).attr("dy", "0.32em").attr("text-anchor", "end").text(hourLabel);
    svg.append("g").selectAll("text").data(months).join("text").attr("class", "axis")
      .attr("x", (m) => x(m) + CELL.w / 2).attr("y", y(hours[hours.length - 1]) + CELL.h + 14).attr("text-anchor", "middle").text(monthShort);
    p.cells = svg.append("g").attr("class", "cells").selectAll("rect").data(d3.cross(months, hours)).join("rect")
      .attr("x", ([m]) => x(m)).attr("y", ([, hr]) => y(hr)).attr("width", CELL.w).attr("height", CELL.h)
      .attr("role", "button").attr("tabindex", ([m, hr]) => (m === months[0] && hr === hours[0] ? 0 : -1))
      .on("pointerenter pointermove", (event, [m, hr]) => read(p, m, hr, event))
      .on("pointerleave", clearReading)
      .on("focus", (event, [m, hr]) => { rove(p, m, hr); read(p, m, hr, event); })
      .on("blur", clearReading)
      .on("click", (event, [m, hr]) => setPlan({ month: m, hour: hr }))
      .on("keydown", (event, [m, hr]) => key(event, p, m, hr));
    p.cursor = svg.append("rect").attr("class", "cursor").attr("width", CELL.w).attr("height", CELL.h).attr("visibility", "hidden");
    p.notes = svg.append("g").attr("class", "notes");
  }
  $("heat-coast-title").textContent = COAST_TITLE;
  // the finding: the coast's clearest month at the early hour, against the story month
  const early = months.map((m) => coastCloudy(m, STORY.earlyHour)), lo = argBest(early, -1);
  if (lo >= 0) {
    setFinding($("s2-finding"), monthName(months[lo]), `is the coast's clearest month at ${hourLabel(STORY.earlyHour)}: gray on ${pct(early[lo])} of days, `
      + `against ${pct(early[STORY.month - months[0]])} in ${monthName(STORY.month)} alone.`);
    panels[1].early = months[lo];
  } else $("s2-finding").hidden = true;
  d3.select("#season-scale").call(drawLegend);
  onPick(update);
  addEventListener("scroll", () => hideTip(TIP), { passive: true });
  update();
}

/** Recolours both maps and redraws their annotations. Run when the picked place changes. */
function update() {
  for (const p of panels) {
    p.vals = months.map((m) => hours.map((hr) => p.read(m, hr)));
    p.avg = p.vals.map((row) => d3.mean(row) ?? NaN);
    p.cells.attr("fill", ([m, hr]) => { const v = cellValue(p, m, hr); return Number.isNaN(v) ? `url(#hatch-${p.id})` : binColor(v); })
      .classed("none", ([m, hr]) => Number.isNaN(cellValue(p, m, hr)))
      .attr("aria-label", ([m, hr]) => cellText(p, m, hr));
    d3.select(`#${p.id}`).attr("aria-label",
      `Heat map of the share of days cloudy for ${p.named ? placeName() : COAST_TITLE}, one square per month and hour of day. Darker means cloudier.`);
    annotate(p);
  }
  $("heat-place-title").textContent = placeName();
  caption();
}

const cellValue = (p, m, hr) => p.vals[m - months[0]][hr - hours[0]];
function cellText(p, m, hr) {
  const v = cellValue(p, m, hr);
  return `${monthName(m)}, ${hourLabel(hr)}: ${Number.isNaN(v) ? NO_READING : `cloudy on ${pct(v)} of days`}`;
}

/** The bracket over the two cloudiest neighbouring months (coastal map only) and a marker under the clearest month. */
function annotate(p) {
  p.notes.selectAll("*").remove();
  const top = argBest(p.avg.slice(1).map((v, k) => v + p.avg[k]), 1);  // the pair (k, k + 1) with the largest sum
  const low = argBest(p.avg, -1);
  if (p.bracket && top >= 0) {
    const a = months[top], b = months[top + 1];
    const label = a === STORY.bandMonths[0] && b === STORY.bandMonths[1] ? BRACKET : `${monthName(a)} and ${monthName(b)}`;
    const yb = MARGIN.top - 10;
    p.notes.append("path").attr("class", "bracket").attr("d", `M${x(a) + 2},${yb + 5}V${yb}H${x(b) + CELL.w - 2}V${yb + 5}`);
    place(p.notes.append("text").attr("class", "note").attr("y", yb - 6).text(label), (x(a) + x(b) + CELL.w) / 2, p.w);
  }
  if (low >= 0) {
    const m = months[low], yt = y(hours[hours.length - 1]) + CELL.h + 22, cx = x(m) + CELL.w / 2;
    p.notes.append("path").attr("class", "marker").attr("d", `M${cx},${yt}l4.5,7h-9z`);
    place(p.notes.append("text").attr("class", "note").attr("y", yt + 20).text(`Clearest: ${monthName(m)}`), cx, p.w);
  }
  // the coastal map only: its clearest month at the early hour, outlined, with a short label and leader above the grid
  if (p.early !== undefined && hours.includes(STORY.earlyHour)) {
    const cx = x(p.early) + CELL.w / 2, yc = y(STORY.earlyHour), yl = MARGIN.top - 34;
    p.notes.append("rect").attr("class", "callout-box").attr("x", x(p.early)).attr("y", yc).attr("width", CELL.w).attr("height", CELL.h);
    p.notes.append("path").attr("class", "leader").attr("d", `M${cx},${yl + 4}V${yc}`);
    place(p.notes.append("text").attr("class", "callout").attr("y", yl).text(CALLOUT), cx, p.w);
  }
}
/** Centres a label on cx, then slides it back inside the chart if it would run past an edge. */
function place(text, cx, width) {
  const half = text.node().getComputedTextLength() / 2;
  text.attr("x", Math.min(Math.max(cx, half + EDGE), width - half - EDGE)).attr("text-anchor", "middle");
}

// ---- reading, caption and keyboard -----------------------------------------------------------------------------

/** Shows the square under the pointer or the keyboard focus: a cursor, the tooltip and the caption. */
function read(p, m, hr, event) {
  shown.hour = hr;
  shown.reading = cellText(p, m, hr);
  const byKey = event.type === "focus";
  p.cursor.attr("x", x(m)).attr("y", y(hr)).attr("visibility", "visible").classed("focus", byKey);
  const r = event.currentTarget.getBoundingClientRect();
  showTip(p.named ? placeName() : COAST_TITLE, shown.reading, byKey ? r.left : event.clientX, byKey ? r.bottom : event.clientY, TIP);
  setLive($("season-caption"), false);  // a reading follows every key press and pointer move: it is not announced
  caption();
}
function clearReading() {
  shown.reading = null;
  for (const p of panels) p.cursor.attr("visibility", "hidden");
  hideTip(TIP);
  setLive($("season-caption"), true);
  caption();
}
function caption() {
  const hr = shown.hour, [p, c] = panels, k = hr - hours[0];
  const vals = months.map((m) => p.vals[m - months[0]][k]);
  const hi = argBest(vals, 1), lo = argBest(vals, -1);
  const place = placeName();
  const main = hi < 0
    ? `There is no reading for ${place} at ${hourLabel(hr)}.`
    : `At ${hourLabel(hr)}, ${place} was cloudy on ${pct(vals[hi])} of days in ${monthName(months[hi])} and ${pct(vals[lo])} in ${monthName(months[lo])}. `
      + `The coast: ${pct(c.vals[hi][k])} and ${pct(c.vals[lo][k])}.`;
  setText($("season-caption"), shown.reading ? `${main} ${shown.reading}.` : main);
}

/** Roving focus: one square per map is in the tab order, and the arrow keys move it. */
function rove(p, m, hr) {
  p.cells.attr("tabindex", ([a, b]) => (a === m && b === hr ? 0 : -1));
}
function key(event, p, m, hr) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    setPlan({ month: m, hour: hr });
    if (event.key === "Enter") $("plan-month").focus();  // Enter follows the reading to the planner; Space only sets it
    return;
  }
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!move) return;
  event.preventDefault();
  const nm = Math.min(Math.max(m + move[0], months[0]), months[months.length - 1]);
  const nh = Math.min(Math.max(hr + move[1], hours[0]), hours[hours.length - 1]);
  p.cells.filter(([a, b]) => a === nm && b === nh).node().focus();
}
