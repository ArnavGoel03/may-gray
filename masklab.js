// "Tune the filter yourself": the hatched-cell rule of scripts/export_data.py, rerun live in the browser on the grid
// before any cell was blanked (data/unmasked.bin, written by scripts/export_unmasked.py). Built the first time the
// lab, under the first chapter, nears the screen, so the page's load is unchanged.
import { $, binColor, hourLabel, drawMapBase, setText, data, state } from "./app.js";

const NB = 2;                  // a 5 x 5 window around each cell, centre excluded: the rule's neighbours
const PAGE = { pts: 20, hours: 3 };  // the values the page uses (OUTLIER_PTS and OUTLIER_MIN_HOURS in export_data.py)
const WAIT_MS = 100, WAIT_TRIES = 150;  // the lab can be opened before app.js has the cloud data: wait up to 15 s for it

// Built when the lab comes within a screen of view, so the page's first load is unchanged.
const LAB_MARGIN = "600px";
const labEl = $("mask-lab");
if (labEl) new IntersectionObserver((entries, obs) => {
  if (entries.some((e) => e.isIntersecting) && !built) { obs.disconnect(); build(); }
}, { rootMargin: LAB_MARGIN }).observe(labEl);
let built = false;

/** The median of a list of numbers, as numpy's nanmedian takes it: the mean of the middle two for an even count. */
function median(xs) {
  const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** For every hour and cell, how far the cell is from the median of its up to 24 neighbours with a value (NaN when the
 *  cell or all its neighbours have none). The rule then only compares these against the chosen threshold. */
export function deviations(bytes, meta) {
  const { nlat, nlon, noValue } = meta, size = nlat * nlon;
  const dev = new Float32Array(meta.hours.length * size);
  for (let h = 0; h < meta.hours.length; h++) {
    const base = h * size;
    for (let i = 0; i < nlat; i++) for (let j = 0; j < nlon; j++) {
      const v = bytes[base + i * nlon + j], nb = [];
      for (let di = -NB; di <= NB; di++) for (let dj = -NB; dj <= NB; dj++) {
        const a = i + di, b = j + dj;
        if ((di || dj) && a >= 0 && a < nlat && b >= 0 && b < nlon && bytes[base + a * nlon + b] !== noValue) nb.push(bytes[base + a * nlon + b]);
      }
      dev[base + i * nlon + j] = v === noValue || !nb.length ? NaN : Math.abs(v - median(nb));
    }
  }
  return dev;
}

/** The cells the rule leaves out: more than pts points from the neighbours' median at minHours or more hours. */
export function excluded(dev, hours, size, pts, minHours) {
  const out = new Set();
  for (let k = 0; k < size; k++) {
    let n = 0;
    for (let h = 0; h < hours; h++) if (dev[h * size + k] > pts) n++;  // NaN is never above, as in numpy
    if (n >= minHours) out.add(k);
  }
  return out;
}

async function build() {
  built = true;
  const host = $("mask-lab");
  const status = host.querySelector(".lab-status");
  try {
    for (let n = 0; !data && n < WAIT_TRIES; n++) await new Promise((r) => setTimeout(r, WAIT_MS));
    if (!data) throw new Error("cloud data not loaded");
    const [meta, buf] = await Promise.all([d3.json("data/unmasked.json"), d3.buffer("data/unmasked.bin")]);
    const bytes = new Uint8Array(buf), size = meta.nlat * meta.nlon;
    if (bytes.length !== meta.hours.length * size || meta.nlat !== data.nlat || meta.nlon !== data.nlon) {
      throw new Error("unmasked.bin does not match unmasked.json and cloud.json");
    }
    const dev = deviations(bytes, meta);

    const svg = d3.select("#lab-map");
    drawMapBase(svg, "hatch-lab", "frame-lab");
    const cells = svg.select(".cells").selectAll("rect");
    const pts = $("lab-pts"), hrs = $("lab-hours"), hour = $("lab-hour");
    hrs.max = meta.hours.length;
    d3.select(hour).selectAll("option").data(meta.hours).join("option").attr("value", (_, h) => h).text(hourLabel);
    hour.value = String(Math.min(state.hour, meta.hours.length - 1));
    const page = excluded(dev, meta.hours.length, size, PAGE.pts, PAGE.hours).size;

    const render = () => {
      const p = +pts.value, m = +hrs.value, h = +hour.value;
      setText($("lab-pts-out"), String(p));
      setText($("lab-hours-out"), String(m));
      const out = excluded(dev, meta.hours.length, size, p, m);
      cells.classed("masked", (k) => out.has(k)).attr("fill", (k) => {
        const v = bytes[h * size + k];
        return out.has(k) || v === meta.noValue ? "url(#hatch-lab)" : binColor(v);
      });
      setText($("lab-count"), `${out.size} squares left out (the page uses ${PAGE.pts} points at ${PAGE.hours} hours: ${page} squares)`);
    };
    for (const el of [pts, hrs, hour]) el.addEventListener("input", render);
    render();
    host.querySelector(".lab-body").hidden = false;
    status.hidden = true;
    host.dataset.ready = "true";
  } catch (err) {
    console.error(err);
    status.textContent = "The cloud data could not be loaded. Reload the page to try again.";
    status.classList.add("error");
    built = false;  // a later open tries again
  }
}
