// Section 6: the takeaway sentence, every number computed from the full-year data.
import { $, INLAND, COASTAL, PLACES, at, hourLabel } from "./app.js";
import { clearest as clearestPlan, MORNING_LAST, SUN_BY } from "./planner.js";
import { meta, cloudy, coastCloudy, clearOf, monthName, argBest, STORY, OF_TEN, daysOfTen } from "./year.js";

const { month: JUNE, earlyHour: EARLY, lateHour: LATE } = STORY;  // the coast at 8 AM, the valleys at 10 AM, both in June
const outOf = (cloudyShare) => daysOfTen(clearOf(cloudyShare));

export function buildRemember() {
  // Without a reading for these places and months there is no honest sentence: throwing shows the failure line instead.
  const best = (vals, sign) => { const k = argBest(vals, sign); if (k < 0) throw new Error("no reading for the takeaway"); return k; };
  const valley = INLAND[best(INLAND.map((n) => clearOf(cloudy(JUNE, LATE, at(n)))), 1)];  // the inland place clearest at 10 AM in June
  const a = outOf(coastCloudy(JUNE, EARLY)), b = outOf(cloudy(JUNE, LATE, at(valley)));
  const clearest = meta.months[best(meta.months.map((m) => coastCloudy(m, EARLY)), -1)];   // the coast's clearest month at 8 AM
  const c = outOf(coastCloudy(clearest, EARLY));
  if ([a, b, c].some(Number.isNaN)) throw new Error("no reading for the takeaway");
  // The same best-plan search as the planner's line, so the ending and the planner can never disagree.
  const beach = clearestPlan(JUNE, COASTAL, MORNING_LAST), early = clearestPlan(JUNE, Object.keys(PLACES), SUN_BY);
  if (!beach || !early) throw new Error("no reading for the takeaway");
  const plan = (b) => `${b.name} at ${hourLabel(b.hour)} (${daysOfTen(b.clear)} of ${OF_TEN} days)`;
  // The takeaway as one big line, then short lines; the method note waits in a details. Every number is computed above.
  const line = (cls, text) => { const el = document.createElement("p"); el.className = cls; el.textContent = text; return el; };
  const why = document.createElement("details");
  why.className = "method";
  why.append(Object.assign(document.createElement("summary"), { textContent: "More on these charts" }),
    line("", "Why the charts show it: each square on the map is a 2 km patch of ground counted on every day of 2023 to 2025, so the"
      + " coast-to-inland pattern is measured where it happens instead of averaged over a city, and the line chart and the month-by-hour"
      + " squares read the same counts by hour and by month."));
  $("remember-text").replaceChildren(
    line("finding", "San Diego's gray is a season and a place, not the whole city all year."),
    line("prose", `At ${hourLabel(EARLY)} in ${monthName(JUNE)} the coast was clear on about ${a} of ${OF_TEN} days; by ${hourLabel(LATE)} ${valley} `
      + `was clear on ${b} of ${OF_TEN}; in ${monthName(clearest)} the coast itself was clear on ${c} of ${OF_TEN} at ${hourLabel(EARLY)}.`),
    line("prose", "Moving a plan a few miles inland, a few hours later, or to another month changes those odds."),
    line("prose", `For a June trip that means the clearest beach morning was ${plan(beach)} and the earliest sun was ${plan(early)}; `
      + "the planner above works it out for any place, month and hour."),
    why);
}
