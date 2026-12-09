// The sections that read the full-year data (2, 3, 4 and 6, the takeaway, and the layers figure in 5). Loaded by app.js once section 1 is interactive, so a slow
// or failed download never holds section 1 up.
import { YEAR_FAILED, fitChartText } from "./app.js";
import { loadYear, setYearStatus, showYearBodies } from "./year.js";
import { buildBurn } from "./burn.js";
import { buildHov } from "./hov.js";
import { buildSeason } from "./season.js";
import { buildDaily } from "./daily.js";
import { buildPlanner, showPlannerLayers } from "./planner.js";
import { buildLayers } from "./layers.js";
import { buildRemember } from "./remember.js";
import { buildHook, hideHook } from "./hook.js";
import { applySharedPlan, trackSharedPlan, showPlanner } from "./share.js";

export async function start() {
  try {
    const { layersReady } = await loadYear();
    showYearBodies();  // before drawing: label placement measures text, which needs the sections laid out
    const shared = applySharedPlan();  // a plan in the address sets the pick and the planner before anything is drawn
    buildBurn();
    buildHov();
    buildSeason();
    buildDaily();
    buildPlanner();
    buildRemember();
    buildHook();
    fitChartText();
    setYearStatus(null);
    trackSharedPlan();
    if (shared) showPlanner();
    // The layers are optional and slower than the year data: their parts appear when they arrive, and never delay the rest.
    layersReady.then(() => { buildLayers(); showPlannerLayers(); fitChartText(); }).catch((err) => console.error(err));
  } catch (err) {
    console.error(err);
    setYearStatus(YEAR_FAILED, true);
    for (const el of document.querySelectorAll(".year-body")) el.hidden = true;  // no half-drawn charts
    hideHook();
  }
}
