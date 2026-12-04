// The sections that read the full-year data (2, 3, 5 and 6, and the layers figure in 4). Loaded by app.js once section 1 is interactive, so a slow
// or failed download never holds section 1 up.
import { YEAR_FAILED } from "./app.js";
import { loadYear, setYearStatus, showYearBodies } from "./year.js";
import { buildSeason } from "./season.js";
import { buildDaily } from "./daily.js";
import { buildPlanner } from "./planner.js";
import { buildLayers } from "./layers.js";
import { buildRemember } from "./remember.js";

export async function start() {
  try {
    await loadYear();
    showYearBodies();  // before drawing: label placement measures text, which needs the sections laid out
    buildSeason();
    buildDaily();
    buildLayers();
    buildPlanner();
    buildRemember();
    setYearStatus(null);
  } catch (err) {
    console.error(err);
    setYearStatus(YEAR_FAILED, true);
    for (const el of document.querySelectorAll(".year-body")) el.hidden = true;  // no half-drawn charts
  }
}
