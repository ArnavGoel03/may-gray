// Section 5: pick a place, a month and an hour, and see how often the sky was clear (100 minus the share cloudy).
/* global d3 */
import { $, hourLabel, pct, state, data, PLACES, COASTAL, INLAND, PICKED, at, pickPlace, pickCell, onPick, setText } from "./app.js";
import { meta, hasLayers, lowShare, groundF, cloudy, clearOf, monthName, monthShort, plan, setPlan, onPlan, argBest, placeName, daysOfTen, splitDays, OF_TEN, NO_READING } from "./year.js";

// Each small chart is one row per option: a label, then the bar or dot, then its value and, for the best row, "Best: ...".
const CHART = { w: 340, row: 22, top: 4, bar: 14, track: 110 };
const RING = 2;  // the focus ring's stroke width in style.css
const LABEL_W = { hour: 54, month: 46, place: 114 };  // widths of the row labels, in chart units
// The best plan line: the clearest beach and hour before noon, and the clearest place by an early hour, for the month shown.
export const MORNING_LAST = 11;  // "a morning at the beach" is 8 to 11 AM
export const SUN_BY = 9;         // "sun by 9 AM": the earliest plan most people would make
// "Clear by when": the first hour clear on at least this many of 10 days, better than even odds and so worth planning around.
export const CLEAR_BY_DAYS = 6;
// "Prefer": some readers want the gray (photographers, runners). Gray flips the search in the flexible list, the best plan line
// and "clear by when" to rank by cloud instead of sun; everything else on the planner is the same in both modes.
// Sun ranks by clear days, Gray by cloudy days, Mild by how close a plan comes to half and half (soft light, some sun).
const pref = { mode: "sun", get gray() { return this.mode === "gray"; }, get mild() { return this.mode === "mild"; } };
const MILD_AT = 50;  // the even split Mild aims for, in percent of days clear
const sign = () => (pref.gray ? -1 : 1);  // multiplies a clear share so that "more is better" for the preferred sky
/** The preferred sky as a score, bigger is better: a sign for Sun and Gray, the distance from an even split for Mild. */
const score = () => (pref.mild ? (c, at) => -Math.abs(c - MILD_AT) - heatPenalty(at) : ((d) => (c) => d * c)(sign()));
const asScore = (dir) => (typeof dir === "function" ? dir : (c) => dir * c);
const BEST_WORD = { sun: "best", gray: "grayest", mild: "most even" }, TOP_WORD = { sun: "clearest", gray: "grayest", mild: "most even" };
const grayDays = (clear) => OF_TEN - daysOfTen(clear);  // the marks' gray count, so clear and gray days always add up to ten
const SPLIT_INTRO = "It is not a forecast. The ten marks split cloudy days into the low marine layer and higher cloud.";  // replaces the intro's last sentence when the layers loaded

export function buildPlanner() {
  fillSelect("plan-month", meta.months.map((m) => ({ value: m, text: monthName(m) })), plan.month, (v) => setPlan({ month: +v }));
  fillSelect("plan-hour", meta.hours.map((h) => ({ value: h, text: hourLabel(h) })), plan.hour, (v) => setPlan({ hour: +v }));
  for (const id of ["plan-place", "season-place"]) {
    $(id).addEventListener("change", (e) => { if (e.target.value !== PICKED) pickPlace(e.target.value); });
  }
  for (const btn of document.querySelectorAll(".pref-toggles button")) {
    btn.addEventListener("click", () => {
      pref.mode = btn.dataset.pref;
      for (const b of document.querySelectorAll(".pref-toggles button")) b.setAttribute("aria-pressed", b.dataset.pref === pref.mode);
      update();
    });
  }
  for (const btn of document.querySelectorAll(".flex-toggles button")) {
    btn.addEventListener("click", () => {
      flex[btn.dataset.flex] = !flex[btn.dataset.flex];
      btn.setAttribute("aria-pressed", flex[btn.dataset.flex]);
      flexible();
    });
  }
  // A radius searches the map cells around the pick, so it needs the place to be flexible: turn Place on with it.
  $("flex-within").addEventListener("change", (e) => {
    flex.within = +e.target.value;
    if (flex.within > 0 && !flex.place) {
      flex.place = true;
      document.querySelector('.flex-toggles button[data-flex="place"]').setAttribute("aria-pressed", true);
    }
    flexible();
  });
  buildPresets();
  onPlan(update);
  onPick(update);
  update();
}

/** Turns on the planner's layer parts (the split marks, the low cloud and ground lines). Run once the layers have loaded. */
export function showPlannerLayers() {
  if (!hasLayers()) return;
  $("plan-forecast").textContent = SPLIT_INTRO;
  d3.select("#plan-marks").classed("split", true);
  for (const id of ["plan-layers", "plan-ground"]) $(id).hidden = false;
  update();
}

function fillSelect(id, options, value, onChange) {
  const sel = d3.select(`#${id}`);
  sel.selectAll("option").data(options).join("option").attr("value", (d) => d.value).text((d) => d.text);
  sel.property("value", value).on("change", (event) => onChange(event.target.value));
}
/** Both place selects list the eleven places, plus "Picked cell" while the pick is a map cell with no name. */
function syncPlaceSelects() {
  const names = [...Object.keys(PLACES), ...(state.pick.name ? [] : [PICKED])];
  for (const id of ["plan-place", "season-place"]) {
    const sel = d3.select(`#${id}`);
    sel.selectAll("option").data(names).join("option").attr("value", (n) => n).text((n) => n);
    sel.property("value", placeName());
  }
}

const NO_SPLIT = "Not enough scans to split the cloud by height.";
const NO_GROUND = "Too few clear scans to read the ground.";
const clearAt = (month, hour, c) => clearOf(cloudy(month, hour, c));

function update() {
  syncPlaceSelects();
  $("plan-month").value = plan.month;
  $("plan-hour").value = plan.hour;
  const { month, hour } = plan, here = state.pick, place = placeName();
  const clear = clearAt(month, hour, here);
  const head = $("plan-head"), detail = $("plan-detail");
  const k = Number.isNaN(clear) ? 0 : daysOfTen(clear);
  setText(head, Number.isNaN(clear) ? `${place}, ${monthName(month)}, ${hourLabel(hour)}.` : `${place}, ${monthName(month)}, ${hourLabel(hour)}: clear on about ${k} of ${OF_TEN} days.`);
  setText(detail, Number.isNaN(clear) ? NO_READING : `${pct(clear)} clear, from ${meta.monthDays[month - 1]} days.`);
  // Of the days that were not clear, the low marine layer takes its share first; the rest is other cloud.
  const low = hasLayers() ? lowShare(month, hour, here) : NaN;
  const { m, o } = Number.isNaN(clear) || Number.isNaN(low) ? { m: NaN, o: NaN } : splitDays(clear, low);
  d3.select("#plan-marks").selectAll("i").data(d3.range(OF_TEN)).join("i")
    .classed("on", (d) => d < k).classed("low", (d) => d >= k && d < k + m).classed("other", (d) => d >= k + m);
  if (hasLayers()) {
    const ground = groundF(month, hour, here);
    setText($("plan-layers"), Number.isNaN(m) ? NO_SPLIT : `Low marine cloud on about ${m} of ${OF_TEN} days, other cloud on about ${o} of ${OF_TEN}.`);
    setText($("plan-ground"), Number.isNaN(ground) ? NO_GROUND : `Ground on clear days at this hour: about ${ground} degrees F.`);
  }

  bestPlan(month);
  flexible();
  clearBy(month, here, place);
  dayPlan(month);
  clearWindow(month, here);

  // By hour
  const hourRows = meta.hours.map((h) => ({ key: h, label: hourLabel(h), clear: clearAt(month, h, here), on: h === hour, set: () => setPlan({ hour: h }) }));
  chart("plan-by-hour", hourRows, "hour", (best) => `Best: ${hourLabel(best.key)}`, "bar");
  caption("plan-by-hour-caption", hourRows, (b) => `Best hour here in ${monthName(month)}: ${hourLabel(b.key)}, ${pct(b.clear)} clear.`);
  // By place: every named place, clearest first
  const placeRows = Object.keys(PLACES).map((n) => ({ key: n, label: n, clear: clearAt(month, hour, at(n)), on: n === state.pick.name, set: () => pickPlace(n) }))
    .sort((a, b) => (Number.isNaN(a.clear) - Number.isNaN(b.clear)) || b.clear - a.clear);  // clearest first, no reading last
  chart("plan-by-place", placeRows, "place", null, "dot");
  caption("plan-by-place-caption", placeRows, (b) => `Clearest place at ${hourLabel(hour)} in ${monthName(month)}: ${b.label}, ${pct(b.clear)}.`);
  // By month
  const monthRows = meta.months.map((m) => ({ key: m, label: monthShort(m), clear: clearAt(m, hour, here), on: m === month, set: () => setPlan({ month: m }) }));
  chart("plan-by-month", monthRows, "month", (best) => `Best: ${monthName(best.key)}`, "bar");
  caption("plan-by-month-caption", monthRows, (b) => `Best month for ${place} at ${hourLabel(hour)}: ${monthName(b.key)}, ${pct(b.clear)}.`);
  reliability(month, hour, here);
  comfort(month, hour, here);
}

/** The clearest (place, hour) of the given places up to the last hour, earliest hour first on a tie, or null with no reading.
 *  With dir -1 it is the grayest instead. */
export function clearest(month, names, lastHour, dir = 1) {
  const s = asScore(dir);
  let best = null;
  for (const h of meta.hours.filter((h) => h <= lastHour)) {
    for (const n of names) {
      const c = clearAt(month, h, at(n));
      if (!Number.isNaN(c) && (!best || s(c) > s(best.clear))) best = { name: n, hour: h, clear: c };
    }
  }
  return best;
}
/** "In June, the best beach morning: X at 11 AM, 5 in 10. For sun by 9 AM: Y at 9 AM, 8 in 10." Each place and hour is a
 *  button that opens it in the planner. Hidden when neither half has a reading. The sentence depends only on the month
 *  (not the pick or the planner hour), which is what its cache key below relies on. */
function bestPlan(month) {
  const dir = score(), beach = clearest(month, COASTAL, MORNING_LAST, dir), early = clearest(month, Object.keys(PLACES), SUN_BY, dir);
  const odds = (b) => (pref.gray ? grayDays(b.clear) : daysOfTen(b.clear));
  const el = $("plan-best");
  el.hidden = !beach && !early;
  if (el.hidden) return;
  const go = (b) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "plan-go";
    btn.textContent = `${b.name} at ${hourLabel(b.hour)}`;
    btn.addEventListener("click", () => { pickPlace(b.name); setPlan({ hour: b.hour }); });
    return btn;
  };
  const parts = [];
  if (beach) parts.push(`In ${monthName(month)}, the ${BEST_WORD[pref.mode]} beach morning: `, go(beach), `, ${odds(beach)} in ${OF_TEN} days ${pref.gray ? "gray" : "clear"}.`);
  if (early) parts.push(`${beach ? " " : ""}For ${pref.gray ? "gray" : pref.mild ? "a mix" : "sun"} by ${hourLabel(SUN_BY)}: `, go(early), `, ${odds(early)} in ${OF_TEN} days ${pref.gray ? "gray" : "clear"}.`);
  // Rebuilt only when the sentence changes, so a keyboard user's focus on one of its buttons survives other updates.
  const key = JSON.stringify([month, pref.mode, beach, early]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren(...parts);
}

// "I'm flexible": what the reader may change; the rest of the plan is held fixed. Matches the toggles' aria-pressed in index.html.
// within is a radius in km (0 is off): with it, Place searches every map cell that close to the pick instead of the named places.
const flex = { place: true, hour: true, month: false, within: 0 };
const KM_PER_DEG = 111.2;  // km per degree of latitude (and of longitude at the equator), close enough at this scale
const FLEX_TOP = 3;  // how many alternatives to list

/** Every plan that changes only what is flexible, with a reading, clearest first (grayest first with dir -1); on a tie the
 *  earlier hour, then the earlier month, then the place order. The plan itself is left out. A map cell with Place fixed is
 *  ranked as that cell. */
export function alternatives(month, hour, pick, on, dir = 1) {
  const names = Object.keys(PLACES);
  const places = !on.place ? [{ name: pick.name, cell: pick }] : on.within > 0 ? placesWithin(pick, on.within) : names.map((n) => ({ name: n, cell: at(n) }));
  const s = asScore(dir);
  const out = [];
  for (const m of on.month ? meta.months : [month]) {
    for (const h of on.hour ? meta.hours : [hour]) {
      for (const p of places) {
        if (m === month && h === hour && (p.name ? p.name === pick.name : p.cell.i === pick.i && p.cell.j === pick.j)) continue;
        const c = clearAt(m, h, p.cell);
        if (!Number.isNaN(c)) out.push({ ...p, month: m, hour: h, clear: c, order: p.name ? names.indexOf(p.name) : p.order ?? 0 });
      }
    }
  }
  return out.sort((a, b) => s(b.clear, b) - s(a.clear, a) || a.hour - b.hour || a.month - b.month || a.order - b.order);
}

/** "In June, Ramona is clear on 6 or more of 10 days from 9 AM.", or the best hour and its odds when no hour reaches it. */
function clearBy(month, here, place) {
  if (pref.gray) return grayUntil(month, here, place);
  const rows = meta.hours.map((h) => ({ h, k: daysOfTen(clearAt(month, h, here)), clear: clearAt(month, h, here) })).filter((r) => !Number.isNaN(r.clear));
  const first = rows.find((r) => r.k >= CLEAR_BY_DAYS);
  const best = rows.reduce((b, r) => (!b || r.clear > b.clear ? r : b), null);  // earliest hour on a tie
  setText($("plan-by-when"), first ? `In ${monthName(month)}, ${place} is clear on ${CLEAR_BY_DAYS} or more of ${OF_TEN} days from ${hourLabel(first.h)}.`
    : best ? `In ${monthName(month)}, ${place} is never clear on ${CLEAR_BY_DAYS} of ${OF_TEN} days; its best hour is ${hourLabel(best.h)}, about ${best.k} of ${OF_TEN}.` : "");
}

/** Gray mode's "clear by when": "In June, El Cajon stays gray on 6 or more of 10 days through 11 AM.", the last hour of the
 *  unbroken run of such hours from the first hour of the day; empty when the first hour is not that gray or has no reading. */
function grayUntil(month, here, place) {
  let last = null;
  for (const h of meta.hours) {
    const c = clearAt(month, h, here);
    if (Number.isNaN(c) || grayDays(c) < CLEAR_BY_DAYS) break;
    last = h;
  }
  setText($("plan-by-when"), last === null ? `In ${monthName(month)}, ${place} is gray on fewer than ${CLEAR_BY_DAYS} of ${OF_TEN} days at ${hourLabel(meta.hours[0])}.` : `In ${monthName(month)}, ${place} stays gray on ${CLEAR_BY_DAYS} or more of ${OF_TEN} days through ${hourLabel(last)}.`);
}

/** Every unmasked map cell whose center is within km of the pick (a named place's own point, else its cell's center),
 *  each labelled by its distance and direction from the pick, as "4 km NE of Ramona". Distance is equirectangular. */
function placesWithin(pick, km) {
  const lat = pick.name ? PLACES[pick.name][0] : data.lat0 + pick.i * data.step, lon = pick.name ? PLACES[pick.name][1] : data.lon0 + pick.j * data.step;
  const kx = KM_PER_DEG * Math.cos((lat * Math.PI) / 180), out = [];
  for (const n of Object.keys(PLACES)) {
    const d = Math.hypot((PLACES[n][1] - lon) * kx, (PLACES[n][0] - lat) * KM_PER_DEG);
    if (d <= km) out.push({ name: n, cell: at(n), label: d < 0.5 ? n : `${n} (${Math.round(d)} km away)` });
  }
  return out;
}

/** The flexible list: up to three alternatives, each a button that opens it, with its gain over the plan in days of ten. */
function flexible() {
  const { month, hour } = plan, here = state.pick, now = clearAt(month, hour, here);
  const list = $("flex-list"), note = $("flex-note");
  const any = flex.place || flex.hour || flex.month;
  const dir = score(), top = any ? alternatives(month, hour, here, flex, dir).slice(0, FLEX_TOP) : [];
  const best = !Number.isNaN(now) && top.length > 0 && dir(top[0].clear, top[0]) <= dir(now, { cell: here, month, hour });
  // Rebuilt only when the list changes, so a keyboard user's focus on one of its buttons survives other updates.
  const key = JSON.stringify([month, hour, placeName(), here.i, here.j, flex, pref.mode, best ? null : top.map((t) => [t.name, t.cell.i, t.cell.j, t.month, t.hour, t.clear])]);
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  note.hidden = any && top.length > 0 && !best;
  setText(note, !any ? "Turn on Place, Hour or Month to see other plans." : best ? `Your plan is already the ${TOP_WORD[pref.mode]} of these.` : "No other plan here has a reading.");
  list.hidden = !note.hidden;
  list.replaceChildren(...(note.hidden ? top : []).map((t) => {
    const li = document.createElement("li"), btn = document.createElement("button"), what = document.createElement("span");
    const days = pref.gray ? grayDays : daysOfTen, k = days(t.clear), gain = Number.isNaN(now) ? null : k - days(now);
    btn.type = "button";
    btn.className = "plan-go flex-go";
    what.className = "what";
    what.textContent = `${t.label ?? t.name ?? PICKED}, ${monthName(t.month)}, ${hourLabel(t.hour)}`;
    const vs = gain === null || pref.mild ? "" : gain > 0 ? ` (+${gain} vs your plan)` : " (about the same as your plan)";
    btn.append(what, `: ${k} of ${OF_TEN} days ${pref.gray ? "gray" : "clear"}${vs}`);
    btn.addEventListener("click", () => {
      if (t.name && t.name !== state.pick.name) pickPlace(t.name);
      else if (!t.name && (t.cell.i !== state.pick.i || t.cell.j !== state.pick.j)) pickCell(t.cell.i, t.cell.j);
      setPlan({ month: t.month, hour: t.hour });
    });
    li.append(btn);
    return li;
  }));
}

function caption(id, rows, text) {
  const best = rows[argBest(rows.map((r) => r.clear), 1)];
  setText($(id), best ? text(best) : "");
}

/** One small chart: a row per option, each a button that sets that option. kind is "bar" or "dot". */
function chart(id, rows, labelKey, bestText, kind) {
  const { w, row, top, bar, track } = CHART, left = LABEL_W[labelKey], h = top + rows.length * row + top;
  const best = bestText ? argBest(rows.map((r) => r.clear), 1) : -1;
  const svg = d3.select(`#${id}`).attr("viewBox", `0 0 ${w} ${h}`);
  const x = d3.scaleLinear([0, 100], [left, left + track]);
  // The rows are rebuilt on every change; a keyboard user who just activated one keeps their place on it.
  const active = svg.node().contains(document.activeElement) ? d3.select(document.activeElement).datum()?.key : undefined;
  svg.selectAll("*").remove();
  const g = svg.selectAll("g.row").data(rows).join("g").attr("class", (r) => `row${r.on ? " on" : ""}`)
    .attr("transform", (r, k) => `translate(0,${top + k * row})`)
    .attr("role", "button").attr("tabindex", 0).attr("aria-pressed", (r) => r.on)
    .attr("aria-label", (r) => `${r.label}: ${Number.isNaN(r.clear) ? NO_READING : `${pct(r.clear)} clear`}`)
    .on("click", (event, r) => r.set())
    .on("keydown", (event, r) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); r.set(); } });
  // inset by half the focus ring's stroke, so the ring stays inside the chart and is not painted over by the next row
  g.append("rect").attr("class", "hit").attr("x", RING / 2).attr("y", RING / 2).attr("width", w - RING).attr("height", row - RING);
  g.append("text").attr("class", "label").attr("x", left - 6).attr("y", row / 2).attr("dy", "0.32em").attr("text-anchor", "end").text((r) => r.label);
  g.append("line").attr("class", "track").attr("x1", x(0)).attr("x2", x(100)).attr("y1", row / 2).attr("y2", row / 2);
  const ok = g.filter((r) => !Number.isNaN(r.clear));
  if (kind === "bar") ok.append("rect").attr("class", "fill").attr("x", x(0)).attr("y", (row - bar) / 2).attr("height", bar).attr("width", (r) => x(r.clear) - x(0));
  else ok.append("circle").attr("class", "fill").attr("cx", (r) => x(r.clear)).attr("cy", row / 2).attr("r", 5);
  g.append("text").attr("class", "value").attr("x", x(100) + 8).attr("y", row / 2).attr("dy", "0.32em").text((r) => (Number.isNaN(r.clear) ? "-" : pct(r.clear)));
  if (best >= 0) {
    g.filter((r, k) => k === best).append("text").attr("class", "best").attr("x", x(100) + 44).attr("y", row / 2).attr("dy", "0.32em").text(bestText(rows[best]));
  }
  if (active !== undefined) g.filter((r) => r.key === active).node()?.focus();
}

// The day plan: the site's takeaway as one itinerary, an inland morning while the coast is still gray, then the coast once
// the marine layer has burned off. The morning ends at MORNING_LAST (11 AM); the afternoon runs from noon to 4 PM.
const AFTERNOON_FIRST = 12;  // noon: by then the coast has usually cleared, if it is going to that day
const AFTERNOON_LAST = 16;   // 4 PM, the last hour the data covers

/** Like clearest, but only over the hours from firstHour to lastHour, so an afternoon search leaves the morning out. */
function clearestBetween(month, names, firstHour, lastHour, dir = 1) {
  const s = asScore(dir);
  let best = null;
  for (const h of meta.hours.filter((h) => h >= firstHour && h <= lastHour)) {
    for (const n of names) {
      const c = clearAt(month, h, at(n));
      if (!Number.isNaN(c) && (!best || s(c) > s(best.clear))) best = { name: n, hour: h, clear: c };
    }
  }
  return best;
}

/** A button that opens a (place, hour) in the planner and the map, as the best plan line's buttons do. */
function planButton(b) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "plan-go";
  btn.textContent = `${b.name} at ${hourLabel(b.hour)}`;
  btn.addEventListener("click", () => { pickPlace(b.name); setPlan({ hour: b.hour }); });
  return btn;
}

/** "A day in June: Ramona at 9 AM (7 in 10 days clear), then Pacific Beach at 2 PM (6 in 10)." for the preferred sky.
 *  Depends only on the month and the preference, which its cache key relies on. Hidden when neither half has a reading. */
function dayPlan(month) {
  const dir = score(), morning = clearest(month, INLAND, MORNING_LAST, dir), afternoon = clearestBetween(month, COASTAL, AFTERNOON_FIRST, AFTERNOON_LAST, dir);
  const odds = (b) => (pref.gray ? grayDays(b.clear) : daysOfTen(b.clear)), sky = pref.gray ? "gray" : "clear";
  const el = $("plan-day-line");
  el.hidden = !morning && !afternoon;
  const key = JSON.stringify([month, pref.mode, morning, afternoon]);
  if (el.hidden || el.dataset.key === key) return;
  el.dataset.key = key;
  const parts = [`A day in ${monthName(month)}: `];
  if (morning) parts.push(planButton(morning), ` (${odds(morning)} in ${OF_TEN} days ${sky})`);
  if (afternoon) parts.push(morning ? ", then " : "", planButton(afternoon), morning ? ` (${odds(afternoon)} in ${OF_TEN})` : ` (${odds(afternoon)} in ${OF_TEN} days ${sky})`);
  parts.push(".");
  el.replaceChildren(...parts);
}

/** "Usable window: 10 AM to 3 PM (clear on 6+ of 10 days)": the longest unbroken run of hours at which the place is clear
 *  (gray, in Gray mode) on at least CLEAR_BY_DAYS of ten, the earliest run on a tie. An hour with no reading breaks a run. */
function clearWindow(month, here) {
  const days = pref.gray ? grayDays : daysOfTen, sky = pref.gray ? "gray" : "clear";
  let best = null, start = null;
  meta.hours.forEach((h, k) => {
    const c = clearAt(month, h, here);
    if (Number.isNaN(c) || days(c) < CLEAR_BY_DAYS) { start = null; return; }
    if (start === null) start = k;
    if (!best || k - start > best.to - best.from) best = { from: start, to: k };
  });
  const span = best && (best.from === best.to ? `${hourLabel(meta.hours[best.from])} only` : `${hourLabel(meta.hours[best.from])} to ${hourLabel(meta.hours[best.to])}`);
  setText($("plan-window"), best ? `Usable window: ${span} (${sky} on ${CLEAR_BY_DAYS}+ of ${OF_TEN} days)` : `No hour reaches ${CLEAR_BY_DAYS} of ${OF_TEN} days ${sky}.`);
}

// ---- reliability, comfort and activity presets -------------------------------------------------------------------

// "Steady" when each year's odds sit within this many days of ten of the others. About 30 days stand behind each year's
// figure, so chance alone moves an even share by roughly one day in ten either way: a spread of two is noise, three is not.
const STEADY_SPREAD = 2;
const andList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
// data/peryear.json (scripts/export_peryear.py), fetched the first time the planner asks for it: undefined until then,
// "loading" while in flight, then the file, or null when it failed or does not match the year data.
let perYear;
function loadPerYear() {
  perYear = "loading";
  d3.json("data/peryear.json").then((m) => {
    const ok = m && m.places?.length > 0 && m.cloudy?.length === m.years.length * meta.months.length * meta.hours.length * m.places.length
      && m.months.every((v, k) => v === meta.months[k]) && m.hours.every((v, k) => v === meta.hours[k]);
    if (!ok) console.warn("peryear.json does not match year.json");
    perYear = ok ? m : null;
  }, (err) => { console.warn("peryear.json not loaded", err); perYear = null; })
    .then(() => reliability(plan.month, plan.hour, state.pick));
}
/** Each year's share of days clear for a named place, month and hour, as [{ year, clear }], years with no reading left out. */
function clearByYear(name, month, hour) {
  const m = perYear, p = m.places.indexOf(name);
  if (p < 0) return [];
  return m.years.map((year, y) => {
    const v = m.cloudy[((y * m.months.length + (month - m.months[0])) * m.hours.length + (hour - m.hours[0])) * m.places.length + p];
    return { year, clear: v === m.noValue ? NaN : clearOf(v) };
  }).filter((r) => !Number.isNaN(r.clear));
}
/** "Steady: 6, 7 and 6 in 10 days clear across 2023, 2024 and 2025." or "Varies by year: 2 to 8 in 10 days clear (2023 to
 *  2025)." for a named place. Hidden for a picked map cell (only named places and landmarks are exported) and with under two years. */
function reliability(month, hour, here) {
  const el = $("plan-steady");
  if (perYear === undefined) loadPerYear();
  const rows = perYear && perYear !== "loading" && here.name ? clearByYear(here.name, month, hour) : [];
  el.hidden = rows.length < 2;
  if (el.hidden) return;
  const ks = rows.map((r) => daysOfTen(r.clear)), lo = Math.min(...ks), hi = Math.max(...ks), years = rows.map((r) => r.year);
  setText(el, hi - lo <= STEADY_SPREAD ? `Steady: ${andList(ks)} in ${OF_TEN} days clear across ${andList(years)}.`
    : `Varies by year: ${lo} to ${hi} in ${OF_TEN} days clear (${years[0]} to ${years[years.length - 1]}).`);
}

// Comfort bands for the ground (land surface) temperature on clear scans, in degrees F. Sunlit ground runs well above the
// air, so the bands sit higher than air bands would: under 65 F is a jacket hour, 65 to 85 F is a pleasant day in the
// 70s, 85 to 100 F is warm sand and pavement, and over 100 F is where bare feet and a hike in the sun get hard.
const COOL_BELOW = 65, MILD_BELOW = 85, HOT_ABOVE = 100;
const comfortWord = (f) => (f < COOL_BELOW ? "cool" : f < MILD_BELOW ? "mild" : f <= HOT_ABOVE ? "warm" : "hot");
/** "Ground on clear days: about 95 degrees F, warm." Shown once the layers have loaded and the place has a reading. */
function comfort(month, hour, here) {
  const el = $("plan-comfort"), f = hasLayers() ? groundF(month, hour, here) : NaN;
  el.hidden = Number.isNaN(f);
  if (!el.hidden) setText(el, `Comfort on clear days: ${comfortWord(f)} (ground ${f} degrees F).`);
}
// Mild mode marks a plan down by this many points (one day in ten) when its ground on clear days tops HOT_ABOVE: enough to
// put a hot plan behind an equally even comfortable one, not enough to bury a hot plan that is much closer to even.
const HEAT_PENALTY = 10;
/** The Mild penalty for a plan ({ cell, month, hour }); 0 without a plan, without the layers or without a ground reading. */
const heatPenalty = (p) => (p && hasLayers() && groundF(p.month, p.hour, p.cell) > HOT_ABOVE ? HEAT_PENALTY : 0);

// Activity presets: the sky to prefer, the kind of place and the hour. Stargazing is left out: the scans stop at 4 PM.
// Beach wants sun at 1 PM, when the coast has had longest to burn off; a hike wants a mild sky inland or in the hills at
// 9 AM, before the heat; photos want soft, broken light on the coast at 4 PM, the last hour scanned.
const MOUNTAIN = ["Alpine", "Julian"];  // the two named places in the hills east of the valleys, neither coastal nor inland in places.json
const PRESETS = {
  beach: { pref: "sun", hour: 13, places: () => COASTAL },
  hike: { pref: "mild", hour: 9, places: () => [...INLAND, ...MOUNTAIN] },
  photos: { pref: "mild", hour: 16, places: () => COASTAL },
};
function buildPresets() {
  for (const btn of document.querySelectorAll(".presets button")) btn.addEventListener("click", () => {
    applyPreset(PRESETS[btn.dataset.preset]);
    for (const b of document.querySelectorAll(".presets button")) b.setAttribute("aria-pressed", b === btn);
  });
}
/** Sets the preference, then the best place of the preset's kind for the month shown at its hour, then the hour. Place goes
 *  flexible so the list below offers the other places for the day. */
function applyPreset(p) {
  document.querySelector(`.pref-toggles button[data-pref="${p.pref}"]`).click();
  const s = score(), month = plan.month, hour = p.hour;
  let best = null;
  for (const n of p.places().filter((n) => PLACES[n])) {
    const c = clearAt(month, hour, at(n)), v = s(c, { cell: at(n), month, hour });
    if (!Number.isNaN(c) && (!best || v > best.v)) best = { n, v };
  }
  if (!flex.place) {
    flex.place = true;
    document.querySelector('.flex-toggles button[data-flex="place"]').setAttribute("aria-pressed", true);
  }
  if (best && best.n !== state.pick.name) pickPlace(best.n);
  setPlan({ hour });
}
