// The guess-first hook under the lede: the reader guesses how often the coast is clear on a June morning, then the
// answer is read from the data. Wording approved by the owner 2026-12-05; the question and choices live in index.html.
// The choices stay disabled until sections.js has loaded the year data and calls buildHook; the hook is hidden if that fails.
import { $, at } from "./app.js";
import { STORY, cloudy, clearOf, daysOfTen, OF_TEN } from "./year.js";

const PLACE = "Pacific Beach";
// Which "clear on k of 10 days" each choice in index.html covers, in its order: most days, about half, about 1 in 10.
const FITS = [(k) => k >= 8, (k) => k >= 3 && k <= 7, (k) => k <= 2];
// The lead says whether the guess was right; the choices run sunniest first, so a wrong pick before the right one guessed sunnier.
const lead = (picked, right) => picked === right ? "You got it. " : picked < right ? "Most people guess sunnier. " : "";
const reveal = (k, picked, right) => `${lead(picked, right)}About ${k} ${k === 1 ? "day" : "days"} in ${OF_TEN}. Drag the hour to see where it clears first.`;

export function buildHook() {
  const k = daysOfTen(clearOf(cloudy(STORY.month, STORY.earlyHour, at(PLACE))));
  const choices = [...$("hook").querySelectorAll("button")], answer = $("hook-answer");
  if (Number.isNaN(k) || choices.length !== FITS.length) { hideHook(); return; }
  for (const b of choices) {
    b.disabled = false;
    b.addEventListener("click", () => {
      choices.forEach((c, n) => { c.disabled = true; c.classList.toggle("picked", c === b); c.classList.toggle("right", FITS[n](k)); });
      answer.textContent = reveal(k, choices.indexOf(b), FITS.findIndex((fits) => fits(k)));
      answer.hidden = false;
    });
  }
}

export const hideHook = () => { $("hook").hidden = true; };
