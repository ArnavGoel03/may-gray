// Section 2: when it clears. A map in which each square is coloured by the first hour, from 8 AM on, when it was clear
// on at least half the days of the chosen month, with the two answers the page leans on written on it.
/* global d3 */
import { $, buildSeg, binColor, hourLabel, drawMapBase, setText, setFinding, data, at, PLACES, CLEAR_AT, DOT_R, DOT_CSS, LABEL_GAP } from "./app.js";
import { meta, cell, cloudy, monthName, monthShort, NO_READING, STORY } from "./year.js";

// The two places written on the map: the coast's answer and the valley's. side is where the label sits against its dot,
// above (-1) or below (1): the two dots are 51 map units apart in height, so the labels never meet.
const NOTES = [{ name: "UC San Diego", side: -1 }, { name: "El Cajon", side: 1 }];
const EDGE = 6;             // a label keeps this far from the edge of the map, in map units
// The legend: one swatch per class, the class named under it in two short lines ("By" over "8 AM"), drawn like section 1's.
const LEGEND = { pitch: 40, swatch: 38, bar: 14, top: 2, line: 19, w: 400 };
const BY = "By", NOT_BY = "Not by";  // the first class, and the last: still gray on most days at the last hour

let month = STORY.month, cells, notes;
const hours = () => meta.hours;
const classes = () => hours().length + 1;  // one per hour of the day, and one for never clearing by the last of them
/** The class of a series of readings: 0 is clear by the first hour, hours.length is never, NaN is no reading at the first
 *  hour. An hour counts as clear once fewer than CLEAR_AT percent of days were cloudy, as in section 1. */
export const burnClass = (read) => {
  if (Number.isNaN(read(hours()[0]))) return NaN;
  const k = hours().findIndex((h) => read(h) < CLEAR_AT);
  return k < 0 ? hours().length : k;
};
/** The classes take the steps of the page's cloud ramp: early is pale, late is slate. */
const color = (c) => binColor((c * 100) / classes());
const never = (c) => c === hours().length;
const lastHour = () => hourLabel(hours()[hours().length - 1]);
const placeClass = (name) => burnClass((h) => cloudy(month, h, at(name)));
/** "by 9 AM", or "not by 4 PM" for the never class. */
export const byWords = (c) => (never(c) ? `not by ${lastHour()}` : `by ${hourLabel(hours()[c])}`);
/** "was usually still gray at 4 PM" for the never class; null for a clearing hour, which the caller words with byWords. */
export const clause = (c) => (never(c) ? `was usually still gray at ${lastHour()}` : null);

export function buildBurn() {
  const svg = d3.select("#burn");
  const { px, py } = drawMapBase(svg, "hatch-burn", "frame-burn");
  cells = svg.select(".cells").selectAll("rect");
  const spots = NOTES.map((d) => ({ ...d, x: px(PLACES[d.name][1]), y: py(PLACES[d.name][0]) }));
  notes = svg.append("g").selectAll("g").data(spots).join("g");
  notes.append("circle").attr("class", "dot");
  notes.append("text").attr("class", "note").attr("text-anchor", "middle");
  buildSeg("#burn-months", "burn-month", meta.months.map((m) => ({ value: m, label: monthShort(m) })), month, (m) => { month = m; render(); });
  drawLegend(d3.select("#burn-scale"));
  // Dots and labels are sized for the screen, as on the section 1 map, and placed again whenever the map's width changes
  // (the label font changes at the phone breakpoint, and a clamped label depends on its own length).
  new ResizeObserver(layout).observe(svg.node());
  finding();
  render();
}

/** The chapter's finding, fixed on the story month whatever month the map shows: when the valley clears, and the coast. */
function finding() {
  const keep = month;
  month = STORY.month;
  const [coast, valley] = [placeClass("UC San Diego"), placeClass("El Cajon")];
  month = keep;
  const el = $("s1b-finding");
  if ([coast, valley].some(Number.isNaN) || never(valley)) { el.hidden = true; return; }
  const by = byWords(valley);
  setFinding(el, by[0].toUpperCase() + by.slice(1), `El Cajon was usually clear on ${monthName(STORY.month)} mornings, while UC San Diego `
    + `${clause(coast) ?? `waited until ${hourLabel(hours()[coast])}`}.`);
}

function render() {
  cells.attr("fill", (k) => {
    const i = Math.floor(k / data.nlon), j = k % data.nlon;
    const c = burnClass((h) => cell(month, h, i, j));
    return Number.isNaN(c) ? "url(#hatch-burn)" : color(c);
  });
  const [coast, valley] = [placeClass("UC San Diego"), placeClass("El Cajon")];
  notes.select("text").text((d) => { const c = d.name === "El Cajon" ? valley : coast; return `${d.name}: ${Number.isNaN(c) ? NO_READING : byWords(c)}`; });
  // "was usually clear by 9 AM" reads for a clearing hour; the never class needs its own words (clause)
  const text = [coast, valley].some(Number.isNaN) ? NO_READING
    : `In ${monthName(month)}, El Cajon ${clause(valley) ?? `was usually clear ${byWords(valley)}`}; `
      + `UC San Diego ${clause(coast) ?? byWords(coast)}.`;
  setText($("burn-caption"), text);
  $("burn").setAttribute("aria-label", text);
  layout();
}

/** Sizes the dots and places the labels: each centred on its dot, slid back inside the map if it would run past an edge. */
function layout() {
  const svg = $("burn"), width = svg.viewBox.baseVal.width, scale = svg.clientWidth / width;
  if (!scale) return;
  const r = Math.max(DOT_R, DOT_CSS / scale);
  notes.select("circle").attr("cx", (d) => d.x).attr("cy", (d) => d.y).attr("r", r);
  notes.select("text").each(function (d) {
    const text = d3.select(this), half = this.getComputedTextLength() / 2;
    text.attr("x", Math.min(Math.max(d.x, half + EDGE), width - half - EDGE))
      .attr("y", d.y + d.side * (r + LABEL_GAP)).attr("dy", d.side < 0 ? "0" : "0.8em");  // a label below hangs from its y
  });
}

/** The stepped legend: one swatch per class with its name under it, "By" or "Not by" on the first line and the hour on the second. */
function drawLegend(svg) {
  const { pitch, swatch, bar, top, line, w } = LEGEND, last = classes() - 1;
  const names = d3.range(classes()).map((c) => (c === 0 ? [BY, hourLabel(hours()[0])] : c === last ? [NOT_BY, lastHour()] : ["", hourLabel(hours()[c])]));
  svg.attr("viewBox", `0 0 ${w} ${top + bar + 2 * line + 4}`);
  svg.append("g").selectAll("rect").data(names).join("rect")
    .attr("x", (d, c) => c * pitch).attr("y", top).attr("width", swatch).attr("height", bar).attr("fill", (d, c) => color(c));
  for (const l of [0, 1]) {
    svg.append("g").selectAll("text").data(names).join("text")
      .attr("x", (d, c) => c * pitch + swatch / 2).attr("y", top + bar + (l + 1) * line).attr("text-anchor", "middle").text((d) => d[l]);
  }
}
