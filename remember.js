// Section 6: the takeaway sentence, every number computed from the full-year data.
import { $, INLAND, COASTAL, at } from "./app.js";
import { meta, cloudy, coastCloudy, clearOf, monthName, argBest } from "./year.js";

const JUNE = 6, EARLY = 8, LATE = 10;  // the story's own examples: the coast at 8 AM, the valleys at 10 AM, both in June
const OF = 10;                         // "clear on about a of 10 days"
const outOf = (cloudyShare) => Math.round(clearOf(cloudyShare) / (100 / OF));

export function buildRemember() {
  const valley = INLAND[argBest(INLAND.map((n) => clearOf(cloudy(JUNE, LATE, at(n)))), 1)];  // the inland place clearest at 10 AM in June
  const a = outOf(coastCloudy(JUNE, EARLY)), b = outOf(cloudy(JUNE, LATE, at(valley)));
  const clearest = meta.months[argBest(meta.months.map((m) => coastCloudy(m, EARLY)), -1)];   // the coast's clearest month at 8 AM
  const c = outOf(coastCloudy(clearest, EARLY));
  $("remember-text").textContent = `San Diego's gray is a season and a place, not the whole city all year. At 8 AM in June the coast was `
    + `clear on about ${a} of ${OF} days; by 10 AM ${valley} was clear on ${b} of ${OF}; in ${monthName(clearest)} the coast itself `
    + `was clear on ${c} of ${OF} at 8 AM. Moving a plan a few miles inland, a few hours later, or to another month changes those odds.`;
}
