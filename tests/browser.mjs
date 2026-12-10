// End-to-end check of the page in a real browser: the path a grader walks (load, see the map, use each interaction,
// read the write-up). Run `pnpm test` for the local files, or MAY_GRAY_URL=<url> pnpm test for the published page.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = process.env.MAY_GRAY_SHOTS || join(ROOT, "tests", "shots");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
// Expected readings, taken from the proposal's facts.json (computed there by a separate script from the same cubes).
// The coast at 8 AM is 86.47%, so it shows as 86%; the proposal text says 87% because it rounded 86.5 a second time.
const EXPECT = { cells: 56 * 101, masked: 21, coast8: "86%", coast2: "40%", elCajon8: "76%", ucsd8: "88%", elCajonClears: "10 AM" };
const GRID = { nlat: 56, nlon: 101 };
const MASKED_CELL = { i: 6, j: 42 };  // 32.62 N, 117.16 W, one of the 21 cells left out
const SUBPATH = "/may-gray/";         // GitHub Pages serves the site under this path, so the local server does too

// Full-year expectations, computed here from the data files with code of its own (none of the page's helpers).
const YB = new Uint8Array(await readFile(join(ROOT, "data", "year.bin")));
const YJ = JSON.parse(await readFile(join(ROOT, "data", "year.json"), "utf8"));
const PL = JSON.parse(await readFile(join(ROOT, "data", "places.json"), "utf8"));
Object.assign(PL.places, PL.landmarks);  // the page treats landmarks as places everywhere except the map labels and the averages
// Cloud top height and ground temperature planes, read here with code of its own: plane after plane, laid out like year.bin.
const LB = new Uint8Array(await readFile(join(ROOT, "data", "layers.bin")));
const LJ = JSON.parse(await readFile(join(ROOT, "data", "layers.json"), "utf8"));
const PY = JSON.parse(await readFile(join(ROOT, "data", "peryear.json"), "utf8"));  // per-year cloudy shares of the named places
// The grid before any cell was blanked (whole percent, Uint8 [hour][lat][lon]) and the page's mask, for the filter lab.
const UB = new Uint8Array(await readFile(join(ROOT, "data", "unmasked.bin")));
const UJ = JSON.parse(await readFile(join(ROOT, "data", "unmasked.json"), "utf8"));
const CLOUD = JSON.parse(await readFile(join(ROOT, "data", "cloud.json"), "utf8"));
/** How many cells the hatched-cell rule leaves out: |share - median of the 5 x 5 neighbours with a value| > pts at
 *  minHours or more hours. */
function labExpected(pts, minHours) {
  const { nlat, nlon, noValue } = UJ;
  let count = 0;
  for (let i = 0; i < nlat; i++) for (let j = 0; j < nlon; j++) {
    let off = 0;
    UJ.hours.forEach((_, h) => {
      const at = (a, b) => UB[(h * nlat + a) * nlon + b];
      if (at(i, j) === noValue) return;
      const nb = [];
      for (let a = i - 2; a <= i + 2; a++) for (let b = j - 2; b <= j + 2; b++) {
        if ((a !== i || b !== j) && a >= 0 && a < nlat && b >= 0 && b < nlon && at(a, b) !== noValue) nb.push(at(a, b));
      }
      if (!nb.length) return;
      nb.sort((x, y) => x - y);
      const n = nb.length, med = n % 2 ? nb[(n - 1) / 2] : (nb[n / 2 - 1] + nb[n / 2]) / 2;
      if (Math.abs(at(i, j) - med) > pts) off++;
    });
    if (off >= minHours) count++;
  }
  return count;
}
const MONTH_NAMES =["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const HOUR_NAMES = Object.fromEntries(YJ.hours.map((h) => [h, h === 12 ? "noon" : `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`]));
const FULL_YEAR_FAILED = "The full-year data could not be loaded. Reload to try again.";
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rnd = Math.round;
/** Cloudy share (percent) of one place: the 3 x 3 box around its grid cell, months 1 to 12, hours 8 to 16. */
function boxRaw(place, month, hour) {
  const [lat, lon] = PL.places[place];
  const ci = rnd((lat - YJ.lat0) / YJ.step), cj = rnd((lon - YJ.lon0) / YJ.step), vals = [];
  const base = ((month - 1) * YJ.hours.length + (hour - YJ.hours[0])) * YJ.nlat * YJ.nlon;
  for (let i = Math.max(ci - 1, 0); i <= Math.min(ci + 1, YJ.nlat - 1); i++) {
    for (let j = Math.max(cj - 1, 0); j <= Math.min(cj + 1, YJ.nlon - 1); j++) if (YB[base + i * YJ.nlon + j] !== YJ.noValue) vals.push(YB[base + i * YJ.nlon + j]);
  }
  return vals.length ? mean(vals) : NaN;
}
// The page rounds the cloudy share once and takes clear as 100 minus it, so these are whole numbers too.
/** The index of one cell of a layers.bin plane, for month 1 to 12 and hour 8 to 16. */
const layerIndex = (plane, month, hour, i, j) => LJ.planes.indexOf(plane) * LJ.months.length * LJ.hours.length * LJ.nlat * LJ.nlon
  + ((month - 1) * LJ.hours.length + (hour - LJ.hours[0])) * LJ.nlat * LJ.nlon + i * LJ.nlon + j;
/** The 3 x 3 box around a place, as [i, j] pairs. */
const boxCells = (place) => {
  const [lat, lon] = PL.places[place], ci = rnd((lat - YJ.lat0) / YJ.step), cj = rnd((lon - YJ.lon0) / YJ.step);
  return [-1, 0, 1].flatMap((di) => [-1, 0, 1].map((dj) => [ci + di, cj + dj]));
};
/** A layer reading of one place (the mean of its box, unrounded), or NaN when no cell has one. */
function layerBox(plane, place, month, hour) {
  const vals = boxCells(place).map(([i, j]) => LB[layerIndex(plane, month, hour, i, j)]).filter((v) => v !== LJ.noValue);
  return vals.length ? mean(vals) : NaN;
}
/** A layer reading averaged over several places, unrounded, skipping places with no reading. */
function layerGroup(plane, places, month, hour) {
  const vals = places.map((n) => layerBox(plane, n, month, hour)).filter((v) => !Number.isNaN(v));
  return vals.length ? mean(vals) : NaN;
}
const boxCloudy = (place, month, hour) => rnd(boxRaw(place, month, hour));
const coastCloudy = (m, h) => rnd(mean(PL.coastal.map((n) => boxRaw(n, m, h))));
/** One cell's cloudy share (percent) in year.bin, or NaN: month 1 to 12, hour 8 to 16. */
const yearCell = (month, hour, i, j) => {
  const v = YB[((month - 1) * YJ.hours.length + (hour - YJ.hours[0])) * YJ.nlat * YJ.nlon + i * YJ.nlon + j];
  return v === YJ.noValue ? NaN : v;
};
/** The burn-off class of a day's readings: the index of the first hour under half of days cloudy, the number of hours for
 *  never, -1 when there is no reading at the first hour. */
const firstClear = (vals) => {
  if (Number.isNaN(vals[0])) return -1;
  const k = vals.findIndex((v) => v < 50);
  return k < 0 ? vals.length : k;
};
const BURN_LABELS = ["By 8 AM", "9 AM", "10 AM", "11 AM", "noon", "1 PM", "2 PM", "3 PM", "4 PM", "Not by 4 PM"];
const BURN_HATCH = "url(#hatch-burn)";
let seed = 106;  // a fixed seed, so the same cells are checked on every run
const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
/** Words of a place's burn-off class, as the page's annotations write them. */
const burnWords = (c) => (c === YJ.hours.length ? "not by 4 PM" : `by ${HOUR_NAMES[YJ.hours[c]]}`);
const placeBurn = (place, month) => firstClear(YJ.hours.map((h) => boxCloudy(place, month, h)));
// Section 5's Hovmoller figure: the transect Pacific Beach, El Cajon, Alpine sampled every 0.02 degrees, read here with code of its own.
const HOV_PLACES = ["Pacific Beach", "El Cajon", "Alpine"];
const haversineKm = ([la1, lo1], [la2, lo2]) => {
  const r = (d) => (d * Math.PI) / 180;
  const a = Math.sin(r(la2 - la1) / 2) ** 2 + Math.cos(r(la1)) * Math.cos(r(la2)) * Math.sin(r(lo2 - lo1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
};
/** Sample points {lat, lon, km, i, j} of the two legs, each split into equal parts of at most one grid step; `at` maps a place to its sample. */
function hovTransect() {
  const pts = HOV_PLACES.map((n) => PL.places[n]), out = [], at = {};
  for (let leg = 0; leg < 2; leg++) {
    const [a, b] = [pts[leg], pts[leg + 1]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / YJ.step - 1e-9);
    for (let k = leg ? 1 : 0; k <= n; k++) {
      const lat = a[0] + (b[0] - a[0]) * k / n, lon = a[1] + (b[1] - a[1]) * k / n, prev = out[out.length - 1];
      out.push({ lat, lon, km: prev ? prev.km + haversineKm([prev.lat, prev.lon], [lat, lon]) : 0, i: rnd((lat - YJ.lat0) / YJ.step), j: rnd((lon - YJ.lon0) / YJ.step) });
    }
    at[HOV_PLACES[leg + 1]] = out.length - 1;
  }
  at[HOV_PLACES[0]] = 0;
  return { cols: out, at };
}
/** The share cloudy (rounded) at each hour for the 3 x 3 box around one grid cell, NaN where no cell has a value. */
const hovReadings = (c, month) => YJ.hours.map((h) => {
  const vals = [];
  for (let i = Math.max(c.i - 1, 0); i <= Math.min(c.i + 1, YJ.nlat - 1); i++) for (let j = Math.max(c.j - 1, 0); j <= Math.min(c.j + 1, YJ.nlon - 1); j++) { const v = yearCell(month, h, i, j); if (!Number.isNaN(v)) vals.push(v); }
  return vals.length ? rnd(mean(vals)) : NaN;
});
const hovCaption = (month, valley, coast) => `In ${MONTH_NAMES[month - 1]}, El Cajon ${valley === YJ.hours.length ? "was usually still gray at 4 PM" : `was usually clear ${burnWords(valley)}`}; `
  + `Pacific Beach ${coast === YJ.hours.length ? "was usually still gray at 4 PM" : burnWords(coast)}.`;
/** The labels on the burn-off map and its legend, measured in the browser: every one inside its svg and none touching another. */
const burnProblems = (pg) => pg.evaluate(() => {
  const out = [];
  for (const id of ["burn", "burn-scale"]) {
    const svg = document.getElementById(id).getBoundingClientRect();
    const ts = [...document.querySelectorAll(`#${id} text`)].filter((t) => t.textContent).map((t) => [t.textContent, t.getBoundingClientRect()]);
    for (const [name, r] of ts) if (r.left < svg.left - 0.5 || r.right > svg.right + 0.5 || r.top < svg.top - 0.5 || r.bottom > svg.bottom + 0.5) out.push(`${name} is outside ${id}`);
    for (let a = 0; a < ts.length; a++) for (let b = a + 1; b < ts.length; b++) {
      const [p, q] = [ts[a][1], ts[b][1]];
      if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) out.push(`${ts[a][0]} touches ${ts[b][0]}`);
    }
  }
  return out;
});
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const MONTHS_1 = range(1, 12);
const argmax = (xs) => xs.reduce((b, v, k) => (v > xs[b] ? k : b), 0);
const argmin = (xs) => xs.reduce((b, v, k) => (v < xs[b] ? k : b), 0);
const DAY_MS = 864e5;
const dayDate = (k) => new Date(Date.parse(YJ.daily.start) + k * DAY_MS);
const dayIndex = (y, m, d) => rnd((Date.UTC(y, m - 1, d) - Date.parse(YJ.daily.start)) / DAY_MS);  // m is 1 to 12
const HILARY_INDEX = dayIndex(2023, 8, 20);
const windowLength = (y) => range(0, YJ.daily.n - 1).filter((k) => dayDate(k).getUTCFullYear() === y && [4, 5].includes(dayDate(k).getUTCMonth())).length;
const dayName = (k) => `${dayDate(k).getUTCDate()} ${MONTH_NAMES[dayDate(k).getUTCMonth()]} ${dayDate(k).getUTCFullYear()}`;
const failures = [];
const check = (name, ok, detail = "") => { if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ""}`); };

let server, baseURL = process.env.MAY_GRAY_URL;
if (!baseURL) {
  server = createServer(async (req, res) => {
    const full = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (!full.startsWith(SUBPATH)) { res.writeHead(404); res.end("not found"); return; }
    const path = normalize(full.slice(SUBPATH.length - 1)).replace(/^(\.\.[/\\])+/, "");
    try {
      const body = await readFile(join(ROOT, path.endsWith("/") ? `${path}index.html` : path));
      res.writeHead(200, { "content-type": TYPES[extname(path)] || (path.endsWith("/") ? "text/html" : "application/octet-stream") });
      res.end(body);
    } catch { res.writeHead(404); res.end("not found"); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${server.address().port}${SUBPATH}`;
}

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  const bad = [];
  page.on("response", (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  const offOrigin = [];
  page.on("request", (r) => { if (new URL(r.url()).origin !== new URL(baseURL).origin) offOrigin.push(r.url()); });

  await page.goto(baseURL, { waitUntil: "networkidle" });
  await page.waitForSelector("#map .cells rect[fill]", { timeout: 15000 });

  // Loaded state
  check("status hidden after load", await page.locator("#status").isHidden());
  check("cell count", (await page.locator("#map .cells rect").count()) === EXPECT.cells);
  check("masked count", (await page.locator("#map .cells rect.masked").count()) === EXPECT.masked);
  const howto = await page.locator("#howto").textContent();
  check("intro numbers", howto.includes(`8 AM on ${EXPECT.coast8}`) && howto.includes(`2 PM on ${EXPECT.coast2}`), howto);
  check("All years is selected at the start", await page.locator('#year-radios input[value="all"]').isChecked());
  check("hour readout starts at 8 AM", (await page.locator("#hour-out").textContent()) === "8 AM");
  const cap0 = await page.locator("#line-caption").textContent();
  check("default place reading", cap0.includes(`El Cajon was cloudy on ${EXPECT.elCajon8}`) && cap0.includes(`${EXPECT.coast8} at the coast`), cap0);
  check("default clearing hour", cap0.includes(`El Cajon usually clears by ${EXPECT.elCajonClears}`), cap0);
  check("caption gives the 4 PM floor", /At 4 PM, El Cajon was still cloudy on \d+% of days and the coast on \d+%\./.test(cap0), cap0);
  // the label wraps the hour readout before the slider, so without for="hour" the slider would have no name
  check("slider is named", (await page.getByRole("slider", { name: "Hour of day" }).count()) === 1);
  await page.screenshot({ path: join(SHOTS, "desktop-8am.png"), fullPage: true });

  // Interaction 1: the hour slider recolours the map and moves the chart
  const fills = () => page.$$eval("#map .cells rect", (rs) => rs.map((r) => r.getAttribute("fill")).join("|"));
  const before = await fills();
  await page.locator("#hour").fill("6");
  check("slider changes hour readout", (await page.locator("#hour-out").textContent()) === "2 PM");
  check("slider recolours the map", (await fills()) !== before);
  // The ramp is stepped: the 8 AM map shows at least 8 of the ten 10 point bins and never more than ten colours.
  const bins8 = new Set(before.split("|").filter((f) => f !== "")).size;
  check("map uses at least 8 of the 10 bins", bins8 >= 8 && bins8 <= 10, `${bins8} colours`);
  check("caption follows the hour", (await page.locator("#map-caption").textContent()).includes("at 2 PM"));
  check("chart caption follows the hour", (await page.locator("#line-caption").textContent()).startsWith("At 2 PM"));
  await page.screenshot({ path: join(SHOTS, "desktop-2pm.png") });

  // Interaction 2: Play advances the hour and stops at the last one; moving the slider pauses it
  await page.locator("#hour").fill("0");
  await page.locator("#play").click();
  check("play button says Pause while playing", (await page.locator("#play").textContent()) === "Pause");
  await page.waitForFunction(() => document.getElementById("hour").value !== "0", null, { timeout: 4000 });
  await page.locator("#hour").fill("3");
  check("slider input pauses play", (await page.locator("#play").textContent()) === "Play");
  await page.waitForTimeout(1200);
  check("hour holds after pause", (await page.locator("#hour").inputValue()) === "3");
  await page.locator("#hour").fill("7");
  await page.locator("#play").click();
  await page.waitForFunction(() => document.getElementById("play").textContent === "Play", null, { timeout: 4000 });
  check("play stops at the last hour", (await page.locator("#hour-out").textContent()) === "4 PM");
  check("caption is announced again after play", (await page.locator("#line-caption").getAttribute("aria-live")) === "polite");
  await page.locator("#play").click();
  check("play from the end restarts at the first hour", (await page.locator("#hour-out").textContent()) === "8 AM");
  await page.locator("#play").click();

  // Interaction 3: picking a place (mouse and keyboard) redraws the chart
  await page.locator("#hour").fill("0");
  await page.locator('#map .place[data-name="UC San Diego"]').click();
  check("place click sets the chart title", (await page.locator("#line-title").textContent()) === "UC San Diego against the coast");
  check("place reading", (await page.locator("#line-caption").textContent()).includes(`UC San Diego was cloudy on ${EXPECT.ucsd8}`));
  check("picked place is marked", (await page.locator("#map .place.on").count()) === 1);
  await page.locator('#map .place[data-name="Julian"]').focus();
  await page.keyboard.press("Enter");
  check("keyboard picks a place", (await page.locator("#line-title").textContent()) === "Julian against the coast");
  check("Julian is not gray at 8 AM", (await page.locator("#line-caption").textContent()).includes("Julian is cloudy on fewer than half of days even at 8 AM"));

  // Interaction 4: clicking any cell picks it; hovering shows a tooltip
  const box = await page.locator("#map").boundingBox();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.35);
  check("tooltip shows on hover", await page.locator("#tip").isVisible());
  check("tooltip names the reading", /Cloudy on \d+% of days at 8 AM\./.test(await page.locator("#tip").textContent()));
  await page.locator("#hour").press("ArrowRight");
  check("tooltip follows the hour", /at 9 AM\./.test(await page.locator("#tip").textContent()), await page.locator("#tip").textContent());
  await page.locator("#hour").press("ArrowLeft");
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.35);
  check("cell click sets a coordinate title", /^\d+\.\d\d N, \d+\.\d\d W against the coast$/.test(await page.locator("#line-title").textContent()));
  check("no place marked after a cell click", (await page.locator("#map .place.on").count()) === 0);
  await page.mouse.move(2, 2);
  check("tooltip hides off the map", await page.locator("#tip").isHidden());
  const titleBeforeDrag = await page.locator("#line-title").textContent();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
  check("a drag across the map does not pick", (await page.locator("#line-title").textContent()) === titleBeforeDrag);
  await page.mouse.move(2, 2);
  // put the whole map in view just under the pinned hour bar, so the click lands whatever the header height
  for (let pass = 0; pass < 2; pass++) {  // twice: the bar only pins once the page has scrolled, which moves its bottom edge
    const gap = await page.evaluate(() => document.getElementById("map").getBoundingClientRect().top - document.getElementById("timebar").getBoundingClientRect().bottom);
    await page.evaluate((dy) => scrollBy(0, dy), gap - 8);
  }
  const mapBox = await page.locator("#map").boundingBox();
  const cellXY = ({ i, j }) => [mapBox.x + ((j + 0.5) / GRID.nlon) * mapBox.width, mapBox.y + (1 - (i + 0.5) / GRID.nlat) * mapBox.height];
  await page.mouse.click(...cellXY(MASKED_CELL));
  check("masked cell tooltip", (await page.locator("#tip").textContent()).includes("Not counted"));
  check("masked cell caption says so", (await page.locator("#line-caption").textContent()).includes("The picked cell itself is not counted"));
  await page.mouse.move(2, 2);

  // A reading printed as 50% is never also called cleared (UC San Diego at noon is 49.9%)
  await page.locator('#map .place[data-name="UC San Diego"]').click();
  await page.locator("#hour").fill("4");
  const ucsdNoon = await page.locator("#line-caption").textContent();
  check("UC San Diego at noon", ucsdNoon.includes("cloudy on 50% of days") && ucsdNoon.includes("UC San Diego usually clears by 1 PM"), ucsdNoon);
  // UC San Diego ends within a point of the coast, so the two end labels have to be pushed apart
  const ends = await page.$$eval("#line .end", (ts) => ts.map((t) => t.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  check("chart end labels do not overlap", ends[0][1] <= ends[1][0] || ends[1][1] <= ends[0][0], JSON.stringify(ends));
  await page.locator("#hour").fill("0");

  // Interaction 5: the year buttons switch the data
  await page.locator('#map .place[data-name="El Cajon"]').click();
  const all = await page.locator("#line-caption").textContent();
  await page.locator("#year-radios label", { hasText: "2023" }).click();
  const y23 = await page.locator("#line-caption").textContent();
  check("year changes the reading", y23 !== all, y23);
  check("year named in the map caption", (await page.locator("#map-caption").textContent()).includes("May and June 2023 (61 days)"));
  await page.locator("#year-radios label", { hasText: "All years" }).click();
  check("back to all years", (await page.locator("#line-caption").textContent()) === all);

  // Pressing the chart sets the hour
  await page.locator("#play").click();
  const now = await page.locator("#line .now").boundingBox();          // the hour rule sits at the first hour
  const tick = await page.locator("#line text", { hasText: "2 PM" }).boundingBox();
  await page.mouse.click(tick.x + tick.width / 2, now.y + now.height / 2);
  check("chart press sets the exact hour", (await page.locator("#hour-out").textContent()) === "2 PM", await page.locator("#hour-out").textContent());
  check("chart press pauses play", (await page.locator("#play").textContent()) === "Play");

  // The filter lab in "How this was counted": nothing fetched until opened, then the rule rerun live. Expected counts are
  // computed here from data/unmasked.bin with code of its own, and the default must equal cloud.json's masked list.
  const labFetched = () => page.evaluate(() => performance.getEntriesByType("resource").some((e) => e.name.includes("unmasked.bin")));
  check("filter lab is visible without opening a menu", (await page.locator("#mask-lab").locator("xpath=ancestor::details").count()) === 0);
  await page.locator("#mask-lab").scrollIntoViewIfNeeded();
  await page.waitForSelector("#mask-lab[data-ready]", { timeout: 10000 });
  const labCount = async () => +(await page.locator("#lab-count").textContent()).match(/^(\d+) squares left out/)?.[1];
  const labText = await page.locator("#lab-count").textContent();
  check("filter lab default equals the page's mask", (await labCount()) === CLOUD.masked.length && (await page.locator("#lab-map .cells rect.masked").count()) === CLOUD.masked.length, labText);
  check("filter lab names the page's rule", labText.endsWith(`(the page uses 20 points at 3 hours: ${CLOUD.masked.length} squares)`), labText);
  check("filter lab controls are named", (await page.getByRole("slider", { name: /neighbours by more than/ }).count()) === 1
    && (await page.getByRole("slider", { name: /or more hours/ }).count()) === 1);
  await page.locator("#lab-pts").fill("50");
  const at50 = await labCount();
  check("filter lab: 50 points leaves out fewer", at50 < CLOUD.masked.length && at50 === labExpected(50, 3), `${at50}, expected ${labExpected(50, 3)}`);
  await page.locator("#lab-pts").focus();
  for (let k = 0; k < 45; k++) await page.keyboard.press("ArrowLeft");  // keyboard down to the minimum, 5
  const at5 = await labCount();
  check("filter lab: 5 points leaves out more", at5 > CLOUD.masked.length && at5 === labExpected(5, 3), `${at5}, expected ${labExpected(5, 3)}`);
  await page.locator("#lab-pts").fill("20");

  const body = await page.locator("body").innerText();
  // Dashes are matched by code point (8211 en, 8212 em), so this file holds no literal dash.
  check("no em or en dashes on the page", ![8211, 8212].some((c) => body.includes(String.fromCharCode(c))));
  check("demo video link present", (await page.locator('footer a[href="https://youtu.be/o-W77APwl2w"]').count()) === 1);
  check("repo link present", (await page.locator('footer a[href="https://github.com/ArnavGoel03/may-gray"]').count()) === 1);

  // Phone width: nothing wider than the screen, map still drawn
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  phone.on("pageerror", (e) => errors.push(`phone: ${e}`));
  await phone.goto(baseURL, { waitUntil: "networkidle" });
  await phone.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 15000 });
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("no sideways scroll on a phone", overflow <= 0, `${overflow}px`);
  await phone.locator('#map .place[data-name="Ramona"]').tap();
  check("tap picks a place", (await phone.locator("#line-title").textContent()) === "Ramona against the coast");
  check("no tooltip left after a tap", await phone.locator("#tip").isHidden());
  // the 1010-unit map is drawn about 360 px wide here, so the place targets are scaled up to stay finger-sized
  const hit = await phone.locator("#map .place .hit").first().boundingBox();
  check("place targets are at least 28 px on a phone", hit.width >= 27.5, `${hit.width}px`);
  const pb = await phone.locator("#map").boundingBox();
  await phone.touchscreen.tap(pb.x + pb.width * 0.5, pb.y + pb.height * 0.15);
  check("a tapped cell shows its reading", await phone.locator("#tip").isVisible());
  await phone.mouse.wheel(0, 300);
  await phone.waitForFunction(() => document.getElementById("tip").hidden, null, { timeout: 2000 }).catch(() => {});
  check("the reading hides when the page scrolls", await phone.locator("#tip").isHidden());
  const tapCell = async () => {
    await phone.locator("#map").scrollIntoViewIfNeeded();
    const m = await phone.locator("#map").boundingBox();
    await phone.touchscreen.tap(m.x + m.width * 0.5, m.y + m.height * 0.15);
  };
  await tapCell();
  await phone.locator('#map .place[data-name="Escondido"]').tap();
  check("a place tap clears an earlier cell reading", await phone.locator("#tip").isHidden());
  await tapCell();
  await phone.locator("#year-radios label", { hasText: "2024" }).tap();
  check("a tap off the map clears the cell reading", await phone.locator("#tip").isHidden());
  // the dot grows on a phone, so each label must still start clear of its dot
  const touching = await phone.$$eval("#map .place", (gs) => gs.filter((g) => {
    const d = g.querySelector(".dot").getBoundingClientRect();
    const t = document.querySelector(`#map .place-label[data-name="${g.dataset.name}"]`).getBoundingClientRect();
    return t.left < d.right && t.right > d.left;  // a label may sit on either side of its dot
  }).map((g) => g.dataset.name));
  check("place labels clear their dots on a phone", touching.length === 0, touching.join(", "));
  const overlaps = await phone.$$eval("#map .place-label", (ts) => {
    const r = ts.map((t) => [t.textContent, t.getBoundingClientRect()]), out = [];
    for (let a = 0; a < r.length; a++) for (let b = a + 1; b < r.length; b++) {
      const [p, q] = [r[a][1], r[b][1]];
      if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) out.push(`${r[a][0]}/${r[b][0]}`);
    }
    return out;
  });
  check("place labels do not overlap on a phone", overlaps.length === 0, overlaps.join(", "));
  await phone.locator('#map .place[data-name="UC San Diego"]').tap();
  const clipped = await phone.$$eval("#line text", (ts) => {
    const svg = document.getElementById("line").getBoundingClientRect();
    return ts.filter((t) => { const r = t.getBoundingClientRect(); return r.right > svg.right || r.left < svg.left; }).map((t) => t.textContent);
  });
  check("chart labels fit on a phone", clipped.length === 0, clipped.join(", "));
  // a neighbour's long label (UC San Diego) reaches into El Cajon's target; labels sit under every target
  const ec = await phone.locator('#map .place[data-name="El Cajon"] .dot').boundingBox();
  const above = await phone.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".place")?.dataset.name, [ec.x + ec.width / 2, ec.y + ec.height / 2 - 11]);
  check("a tap just above El Cajon picks El Cajon", above === "El Cajon", String(above));
  await phone.screenshot({ path: join(SHOTS, "phone.png"), fullPage: true });
  for (const id of ["s1b", "s2", "s3", "s4", "s5", "s6"]) await phone.locator(`section[aria-labelledby=${id}]`).screenshot({ path: join(SHOTS, `section-${id}-390.png`) });
  check("the burn-off labels and legend fit and keep apart on a phone", (await burnProblems(phone)).length === 0, (await burnProblems(phone)).join(", "));
  const phoneClipped = await phone.$$eval("#heat-place text, #heat-coast text, #strip text, .rows text, .layer text", (ts) => ts.filter((t) => {
    const box = t.ownerSVGElement.getBoundingClientRect(), r = t.getBoundingClientRect();
    return r.left < box.left - 0.5 || r.right > box.right + 0.5;
  }).map((t) => t.textContent));
  check("year chart labels fit on a phone", phoneClipped.length === 0, phoneClipped.join(", "));
  check("no sideways scroll on a phone after the year charts", (await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  const hovBox = await phone.locator("#hov-chart").boundingBox(), crossBox = await phone.locator(".cross").boundingBox(), monthsBox = await phone.locator("#hov-months").boundingBox();
  check("the section 5 figure has no sideways scroll at 390 px", hovBox.x + hovBox.width <= 390.5 && monthsBox.x + monthsBox.width <= 390.5, `${hovBox.x + hovBox.width} ${monthsBox.x + monthsBox.width}`);
  check("the marine layer sketch stacks under the figure on a phone", crossBox.y >= hovBox.y + hovBox.height && Math.abs(crossBox.width - (await phone.locator("#hov-chart").evaluate((e) => e.closest("figure").getBoundingClientRect().width))) < 1);
  const hovClipped = await phone.$$eval("#hov-chart text", (ts) => ts.filter((t) => { const box = t.ownerSVGElement.getBoundingClientRect(), r = t.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5; }).map((t) => t.textContent));
  check("the figure's labels fit on a phone", hovClipped.length === 0, hovClipped.join(", "));
  // Every chart label renders at the page's floor (--fs-chart-min) on a phone: the drawings scale down, so this is the screen size, not the drawing's
  const small = await phone.evaluate(() => {
    const floor = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--fs-chart-min"));
    if (!(floor > 0)) return ["--fs-chart-min is not defined"];
    return [...document.querySelectorAll("svg text")].filter((t) => t.textContent && t.getBoundingClientRect().width)
      .map((t) => [t.textContent, parseFloat(getComputedStyle(t).fontSize) * t.ownerSVGElement.getScreenCTM().a])
      .filter(([, px]) => px < floor - 0.05).map(([name, px]) => `${name} ${px.toFixed(1)}px`);
  });
  check("every chart label renders at the minimum size on a phone", small.length === 0, `${small.length}: ${small.slice(0, 4).join(", ")}`);
  const phoneNotes = await phone.$$eval("#strip text.note", (ts) => ts.map((t) => { const r = t.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  check("strip labels do not overlap on a phone", phoneNotes.length === 2 && phoneNotes.every((a, i) => phoneNotes.every((b, j) => j <= i || a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1])), JSON.stringify(phoneNotes));
  await phone.close();

  // Chromium's tap adjustment snaps to the nearest target; a long label must not be one on a touch screen
  const pixel = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  await pixel.goto(baseURL, { waitUntil: "networkidle" });
  await pixel.waitForSelector("#map .cells rect[fill]", { timeout: 15000 });
  await pixel.locator('#map .place[data-name="El Cajon"]').scrollIntoViewIfNeeded();
  for (const name of ["El Cajon", "Ramona"]) {
    const d = await pixel.locator(`#map .place[data-name="${name}"] .dot`).boundingBox();
    await pixel.touchscreen.tap(d.x + d.width / 2, d.y + d.height / 2 - 11);
    check(`a tap just above ${name} picks it`, (await pixel.locator("#line-title").textContent()) === `${name} against the coast`, await pixel.locator("#line-title").textContent());
  }
  await pixel.close();

  // If the script never runs, no blank space is kept for controls that will never come
  for (const [name, opts, block] of [["JavaScript off", { javaScriptEnabled: false }, null], ["app.js blocked", {}, "**/app.js"]]) {
    const dead = await browser.newPage(opts);
    if (block) await dead.route(block, (r) => r.abort());
    await dead.goto(baseURL, { waitUntil: "load" });
    await dead.waitForTimeout(200);
    const shown = await dead.$$eval(".pending", (els) => els.filter((e) => getComputedStyle(e).display !== "none").length);
    check(`no blank space kept with ${name}`, shown === 0, `${shown}`);
    await dead.close();
  }

  // 320 px (a small phone, or 400% zoom): nothing sideways, years all inside the bar, hour labels apart
  const tiny = await browser.newPage({ viewport: { width: 320, height: 568 } });
  await tiny.goto(baseURL, { waitUntil: "networkidle" });
  await tiny.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 15000 });
  check("no sideways scroll at 320 px", await tiny.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const fit = await tiny.evaluate(() => {
    const bar = document.getElementById("timebar").getBoundingClientRect();
    const out = [...document.querySelectorAll("#year-radios label")].filter((l) => l.getBoundingClientRect().right > bar.right).map((l) => l.textContent);
    const boxes = [...document.querySelectorAll("#hour-ticks span")].filter((s) => s.style.visibility !== "hidden").map((s) => {
      const r = document.createRange(); r.selectNodeContents(s); return r.getBoundingClientRect();
    });
    const hits = boxes.filter((r, k) => k > 0 && r.left < boxes[k - 1].right).length;
    return { out, hits, shown: boxes.length };
  });
  check("years fit the bar at 320 px", fit.out.length === 0, fit.out.join(", "));
  check("hour labels do not collide at 320 px", fit.hits === 0 && fit.shown >= 2, JSON.stringify(fit));
  await tiny.screenshot({ path: join(SHOTS, "phone-320.png") });
  await tiny.setViewportSize({ width: 640, height: 360 });  // phone held sideways, or 200% zoom
  await tiny.waitForFunction(() => getComputedStyle(document.getElementById("timebar")).position === "static", null, { timeout: 2000 }).catch(() => {});
  check("a tall bar on a short window scrolls away", await tiny.evaluate(() => getComputedStyle(document.getElementById("timebar")).position === "static"));
  await tiny.setViewportSize({ width: 1280, height: 900 });
  await tiny.waitForFunction(() => getComputedStyle(document.getElementById("timebar")).position === "sticky", null, { timeout: 2000 }).catch(() => {});
  check("the bar pins again on a tall window", await tiny.evaluate(() => getComputedStyle(document.getElementById("timebar")).position === "sticky"));
  // The hour readout stays on one line for every hour at every width: a wrapped "10 AM" doubled the bar's height
  // mid-Play and covered the section heading under the pinned bar (found while filming the demo video).
  for (const width of [1280, 900, 641, 640, 401, 400, 320]) {
    await tiny.setViewportSize({ width, height: 900 });
    const out = await tiny.evaluate(() => {
      const o = document.getElementById("hour-out"), s = document.getElementById("hour"), bad = [];
      const h0 = o.getBoundingClientRect().height;
      for (let v = 0; v <= +s.max; v++) {
        s.value = v; s.dispatchEvent(new Event("input"));
        const r = document.createRange(); r.selectNodeContents(o);
        const lines = r.getClientRects().length, box = o.getBoundingClientRect(), text = r.getBoundingClientRect();
        if (lines !== 1 || box.height !== h0 || text.right > box.right + 0.5) bad.push(`${o.textContent}: ${lines} lines, ${box.height}px tall, text ${text.width.toFixed(0)}px in ${box.width.toFixed(0)}px`);
      }
      return bad;
    });
    check(`hour readout fits on one line at ${width} px`, out.length === 0, out.join("; "));
  }
  // A browser minimum font size of 24 px (Firefox setting, low-vision users) enlarges the readout past its column;
  // it must push the slider over, never sit on top of it. Simulated by forcing the size, as CI runs Chromium only.
  const bigFont = await tiny.addStyleTag({ content: "#hour-out { font-size: 24px !important; }" });
  for (const width of [1280, 640, 401]) {
    await tiny.setViewportSize({ width, height: 900 });
    const hit = await tiny.evaluate(() => {
      const o = document.getElementById("hour-out"), s = document.getElementById("hour"), bad = [];
      for (let v = 0; v <= +s.max; v++) {
        s.value = v; s.dispatchEvent(new Event("input"));
        const r = document.createRange(); r.selectNodeContents(o);
        const text = r.getBoundingClientRect(), slider = s.getBoundingClientRect();
        if (r.getClientRects().length !== 1 || text.right > slider.left) bad.push(`${o.textContent}: text ends ${text.right.toFixed(0)}, slider starts ${slider.left.toFixed(0)}`);
      }
      return bad;
    });
    check(`hour readout at a 24 px minimum font clears the slider at ${width} px`, hit.length === 0, hit.join("; "));
  }
  await bigFont.evaluate((el) => el.remove());
  await tiny.close();

  // The page must not jump when the data arrives (Cumulative Layout Shift under 0.1, the "good" threshold)
  const cls = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await cls.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; })
      .observe({ type: "layout-shift", buffered: true });
  });
  await cls.goto(baseURL, { waitUntil: "networkidle" });
  await cls.waitForSelector("#map .cells rect[fill]", { timeout: 15000 });
  await cls.waitForTimeout(300);
  const shift = await cls.evaluate(() => window.__cls);
  check("no layout jump on load", shift < 0.1, shift.toFixed(3));
  await cls.close();

  // ---- sections 2 to 6: the full-year data -------------------------------------------------------------------
  const yr = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  yr.on("console", (m) => { if (m.type() === "error") errors.push(`year page: ${m.text()}`); });
  yr.on("pageerror", (e) => errors.push(`year page: ${e}`));
  await yr.goto(baseURL, { waitUntil: "networkidle" });
  await yr.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 15000 });
  const text = async (sel) => (await yr.locator(sel).textContent()).trim();
  check("tag reads DSC 106 Final Project", (await text(".tag")) === "DSC 106 Final Project");
  check("no placeholders left", !(await yr.locator("body").innerText()).includes("Planned for the final version") && (await yr.locator(".planned").count()) === 0);
  check("year sections are not left loading", await yr.locator(".year-status").evaluateAll((els) => els.length === 6 && els.every((e) => e.hidden)));
  check("footer carries the full-year sentence", (await text("#source")).includes("Sections 2 to 6 use the same product for every day of 2023 to 2025, binned by Pacific local time."));
  // stepped ramp: ten legend steps, a tick at 50% in the middle of the bar, and a hatch for the cells left out
  check("legend has ten steps", (await yr.locator("#legend rect").count()) === 10);
  const legendCut = await yr.$$eval(".scale", (svgs) => svgs.flatMap((s) => { const b = s.getBoundingClientRect(); return [...s.querySelectorAll("text")].filter((t) => { const r = t.getBoundingClientRect(); return r.width && (r.left < b.left - 0.5 || r.right > b.right + 0.5); }).map((t) => `${s.id}: ${t.textContent}`); }));
  check("every scale label sits inside its legend", legendCut.length === 0, legendCut.join(", "));
  const legend = await yr.$$eval("#legend rect", (rs) => rs.map((r) => [+r.getAttribute("x"), +r.getAttribute("width")]));
  const mid = +(await yr.locator("#legend .tick.mid").getAttribute("x1"));
  check("legend has a tick at 50%", (await yr.locator("#legend .tick.mid").count()) === 1 && Math.abs(mid - (legend[0][0] + legend[9][0] + legend[9][1]) / 2) < 0.5, String(mid));
  // the hatch is sized in screen px: the same stripe in the map, the heat maps and the strip (4 px apart)
  const stripe = (id) => yr.$eval(id, (svg) => { const p = svg.querySelector("pattern"); return +p.getAttribute("width") * svg.clientWidth / svg.viewBox.baseVal.width; });
  for (const id of ["#map", "#heat-place", "#strip"]) { const px = await stripe(id); check(`hatch is 4 px apart in ${id}`, Math.abs(px - 4) < 0.15, `${px}`); }
  check("planner captions are not live regions and the headline is", (await yr.locator("#plan-by-hour-caption, #plan-by-place-caption, #plan-by-month-caption").evaluateAll((els) => els.every((e) => !e.hasAttribute("aria-live"))))
    && (await yr.locator("#plan-head").getAttribute("aria-live")) === "polite");
  check("left-out cells are hatched", (await yr.locator("#map .cells rect.masked").first().evaluate((r) => getComputedStyle(r).fill)).includes("#hatch"));

  // Section 2: the heat maps
  for (const id of ["heat-place", "heat-coast"]) check(`${id} draws 108 squares`, (await yr.locator(`#${id} .cells rect`).count()) === 108);
  const elCajon = MONTHS_1.map((m) => boxCloudy("El Cajon", m, 8)), coast8 = MONTHS_1.map((m) => coastCloudy(m, 8));
  const [hiM, loM] = [argmax(elCajon), argmin(elCajon)];
  check("heat map caption for a named place", (await text("#season-caption")) === `At 8 AM, El Cajon was cloudy on ${rnd(elCajon[hiM])}% of days in ${MONTH_NAMES[hiM]} and ${rnd(elCajon[loM])}% in ${MONTH_NAMES[loM]}. The coast: ${rnd(coast8[hiM])}% and ${rnd(coast8[loM])}%.`, await text("#season-caption"));
  check("heat map title names the place", (await text("#heat-place-title")) === "El Cajon");
  const coastAvg = MONTHS_1.map((m) => mean(YJ.hours.map((h) => coastCloudy(m, h)))), pair = argmax(coastAvg.slice(1).map((v, k) => v + coastAvg[k]));
  const coastNotes = await yr.locator("#heat-coast .note").allTextContents();
  check("bracket is placed from the data", coastNotes[0] === (pair === 4 ? "May Gray and June Gloom" : `${MONTH_NAMES[pair]} and ${MONTH_NAMES[pair + 1]}`), coastNotes[0]);
  const bracketX = await yr.$eval("#heat-coast .bracket", (p) => p.getBBox().x + p.getBBox().width / 2);
  const cells = await yr.$$eval("#heat-coast .cells rect", (rs) => rs.map((r) => +r.getAttribute("x")));
  check("bracket spans the two months it names", Math.abs(bracketX - (cells[pair * 9] + 30)) < 1.5, `${bracketX} vs ${cells[pair * 9] + 30}`);
  check("clearest month marker on the coast", coastNotes[1] === `Clearest: ${MONTH_NAMES[argmin(coastAvg)]}`, coastNotes[1]);
  const elAvg = MONTHS_1.map((m) => mean(YJ.hours.map((h) => boxCloudy("El Cajon", m, h))));
  check("clearest month marker on the place", (await text("#heat-place .note")) === `Clearest: ${MONTH_NAMES[argmin(elAvg)]}`, await text("#heat-place .note"));
  const inside = async (svgSel) => yr.$$eval(`${svgSel} text`, (ts, sel) => {
    const box = document.querySelector(sel).getBoundingClientRect();
    return ts.filter((t) => { const r = t.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5; }).map((t) => t.textContent);
  }, svgSel);
  for (const id of ["#heat-place", "#heat-coast", "#strip"]) check(`labels stay inside ${id}`, (await inside(id)).length === 0, (await inside(id)).join(", "));
  const cellAt = (id, m, h) => yr.locator(`#${id} .cells rect`).nth((m - 1) * 9 + (h - 8));
  await cellAt("heat-place", 6, 8).hover();  // the first hover may scroll the page, which (by design) hides a tooltip
  await yr.mouse.move(2, 2);
  await cellAt("heat-place", 6, 8).hover();
  check("hovering a square shows its tooltip", (await yr.locator("#tip").isVisible()) && (await text("#tip")).includes(`June, 8 AM: cloudy on ${rnd(boxCloudy("El Cajon", 6, 8))}% of days`), await text("#tip"));
  check("hovering a square puts its reading in the caption", (await text("#season-caption")).includes(`June, 8 AM: cloudy on ${rnd(boxCloudy("El Cajon", 6, 8))}% of days`));
  check("a hover reading is not announced", (await yr.locator("#season-caption").getAttribute("aria-live")) === "off");
  const writes = (sel) => yr.evaluate((s) => { window.__w = 0; new MutationObserver((l) => { window.__w += l.length; }).observe(document.querySelector(s), { childList: true, characterData: true, subtree: true }); }, sel);
  await writes("#season-caption");
  const hbx = await cellAt("heat-place", 6, 8).boundingBox();
  for (const dx of [0.3, 0.6, 0.9, 1.2]) await yr.mouse.move(hbx.x + hbx.width / 2 + dx, hbx.y + hbx.height / 2);
  check("the caption is not rewritten while the pointer stays on one square", (await yr.evaluate(() => window.__w)) === 0, `${await yr.evaluate(() => window.__w)} writes`);
  await yr.mouse.move(2, 2);
  check("announcing is back on once the pointer leaves", (await yr.locator("#season-caption").getAttribute("aria-live")) === "polite");
  await yr.locator("#heat-place .cells rect[tabindex='0']").focus();
  check("focus reads the first square", (await text("#season-caption")).includes(`January, 8 AM: cloudy on ${rnd(boxCloudy("El Cajon", 1, 8))}% of days`));
  await yr.keyboard.press("ArrowRight");
  await yr.keyboard.press("ArrowDown");
  check("arrow keys move between squares", (await yr.evaluate(() => document.activeElement.getAttribute("aria-label"))) === `February, 9 AM: cloudy on ${rnd(boxCloudy("El Cajon", 2, 9))}% of days`);
  check("the caption follows the focused hour", (await text("#season-caption")).startsWith("At 9 AM, El Cajon was cloudy on"));
  await yr.keyboard.press("Enter");
  check("Enter sends the square to the planner and moves focus there", (await yr.locator("#plan-month").inputValue()) === "2" && (await yr.locator("#plan-hour").inputValue()) === "9"
    && (await yr.evaluate(() => document.activeElement.id)) === "plan-month");
  await cellAt("heat-coast", 3, 15).click();
  check("a click sets the planner without moving focus", (await yr.locator("#plan-month").inputValue()) === "3" && (await yr.locator("#plan-hour").inputValue()) === "15"
    && (await yr.evaluate(() => document.activeElement.id)) !== "plan-month");
  await yr.mouse.move(2, 2);
  // the place is shared: the select, the map and the planner move together
  await yr.selectOption("#season-place", "Julian");
  check("the place select sets the map pick", (await text("#line-title")) === "Julian against the coast" && (await yr.locator("#plan-place").inputValue()) === "Julian" && (await text("#heat-place-title")) === "Julian");
  await yr.locator("#map").scrollIntoViewIfNeeded();
  const mb = await yr.locator("#map").boundingBox();
  await yr.mouse.click(mb.x + mb.width * 0.55, mb.y + mb.height * 0.35);
  check("a map cell shows as Picked cell", (await yr.locator("#season-place").inputValue()) === "Picked cell" && (await text("#heat-place-title")) === "Picked cell" && (await yr.locator("#plan-place").inputValue()) === "Picked cell");
  await yr.mouse.move(2, 2);

  // Section 3: the daily strip
  check("the strip draws 1,096 bars", (await yr.locator("#strip rect.day").count()) === YJ.daily.n);
  check("the Hilary marker is drawn", (await yr.locator("#strip line.marker").count()) === 1 && (await yr.locator("#strip text.note", { hasText: "20 August 2023: Tropical Storm Hilary" }).count()) === 1);
  const dayBox = (k) => yr.locator("#strip rect.day").nth(k).boundingBox();
  const markX = await yr.$eval("#strip line.marker", (l) => l.getBoundingClientRect().x);
  const hb = await dayBox(HILARY_INDEX);
  check("the marker sits on 20 August 2023", Math.abs(markX - (hb.x + hb.width / 2)) < 1.5, `${markX} vs ${hb.x + hb.width / 2}`);
  const bands = await yr.$$eval("#strip rect.band", (rs) => rs.map((r) => [r.getBoundingClientRect().x, r.getBoundingClientRect().right]));
  const may1 = await dayBox(dayIndex(2023, 5, 1)), jul1 = await dayBox(dayIndex(2023, 7, 1));
  check("a band behind May and June in each year", bands.length === 3 && Math.abs(bands[0][0] - may1.x) < 1 && Math.abs(bands[0][1] - jul1.x) < 1, JSON.stringify(bands[0]));
  const bracket = await yr.$eval("#strip .bracket", (p) => { const r = p.getBoundingClientRect(); return [r.left, r.right]; }).catch(() => null);
  check("a bracket spans the May and June band", bracket !== null && Math.abs(bracket[0] - bands[0][0]) < 1.5 && Math.abs(bracket[1] - bands[0][1]) < 1.5, JSON.stringify(bracket));
  const noneDays = (series) => YJ.daily[series].some((v) => v === YJ.noValue);
  check("the key for hatched days shows only when the series has them", (await yr.locator("#strip-none-key").isVisible()) === noneDays("coast") && (await text("#strip-none-key")) === "no scans that day", String(noneDays("coast")));
  check("the band is labelled", (await yr.locator("#strip text.note", { hasText: /^May and June$/ }).count()) === 1);
  const noteBoxes = await yr.$$eval("#strip text.note", (ts) => ts.map((t) => { const r = t.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  check("strip labels do not overlap", noteBoxes.every((a, i) => noteBoxes.every((b, j) => j <= i || a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1])), JSON.stringify(noteBoxes));
  // Concentric corners: where a rounded box sits inside a rounded ancestor near its corner, its radius is the ancestor's minus the
  // inset between them, so both curves share a centre. Measured from the rendered page; pills and circles are skipped.
  const nested = await yr.evaluate(() => {
    const radius = (el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, bad = [];
    for (const el of document.querySelectorAll("body *")) {
      const ri = radius(el), b = el.getBoundingClientRect();
      if (!ri || ri > b.height / 2 - 0.5 || !b.width || getComputedStyle(el).visibility === "hidden") continue;  // none, or a pill or circle
      let up = el.parentElement;
      while (up && !radius(up)) up = up.parentElement;
      if (!up) continue;
      const ro = radius(up), a = up.getBoundingClientRect();
      if (ro > a.height / 2 - 0.5) continue;
      for (const [dx, dy] of [[b.left - a.left, b.top - a.top], [a.right - b.right, b.top - a.top], [b.left - a.left, a.bottom - b.bottom], [a.right - b.right, a.bottom - b.bottom]]) {
        if (dx > ro || dy > ro) continue;  // this corner is not inside the ancestor's curve
        const want = Math.max(ro - Math.min(dx, dy), 0);
        if (Math.abs(ri - want) > 1) { bad.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : ""} r${ri} in r${ro}, inset ${Math.round(Math.min(dx, dy))}`); break; }
      }
    }
    return bad;
  });
  check("nested rounded corners are concentric", nested.length === 0, nested.join("; "));
  const daysIn = (series, y) => range(0, YJ.daily.n - 1).filter((k) => dayDate(k).getUTCFullYear() === y && [4, 5].includes(dayDate(k).getUTCMonth()) && YJ.daily[series][k] !== YJ.noValue && YJ.daily[series][k] > 50).length;
  const stripCaption = (series, name) => `In May and June, the ${name} ${name.endsWith("s") ? "were" : "was"} more than half cloudy on ${daysIn(series, 2023)} of ${windowLength(2023)} days in 2023, ${daysIn(series, 2024)} in 2024 and ${daysIn(series, 2025)} in 2025.`;
  check("strip caption for the coast", (await text("#strip-caption")) === stripCaption("coast", "coast"), await text("#strip-caption"));
  await yr.locator("#strip").focus();
  check("focus reads the first day", (await text("#strip-caption")).endsWith(`1 January 2023: cloudy for ${YJ.daily.coast[0]}% of the day.`), await text("#strip-caption"));
  await yr.keyboard.press("ArrowRight");
  check("Right moves one day", (await text("#strip-caption")).endsWith(`2 January 2023: cloudy for ${YJ.daily.coast[1]}% of the day.`));
  await yr.keyboard.press("PageDown");
  check("Page Down moves one month", (await text("#strip-caption")).endsWith(`2 February 2023: cloudy for ${YJ.daily.coast[dayIndex(2023, 2, 2)]}% of the day.`), await text("#strip-caption"));
  await yr.keyboard.press("End");
  check("End goes to the last day", (await text("#strip-caption")).includes(`31 December 2025: cloudy for ${YJ.daily.coast[YJ.daily.n - 1]}% of the day`), await text("#strip-caption"));
  await yr.keyboard.press("Home");
  await yr.keyboard.press("PageUp");
  check("Home goes to the first day and Page Up stays inside the data", (await text("#strip-caption")).includes("1 January 2023: cloudy for"));
  await yr.locator("#strip").evaluate((el) => el.blur());
  await yr.locator("#strip rect.day").nth(HILARY_INDEX).scrollIntoViewIfNeeded();
  const hb2 = await dayBox(HILARY_INDEX);
  await yr.mouse.move(hb2.x + hb2.width / 2, hb2.y + hb2.height / 2);
  check("hovering a day reads it", (await text("#strip-caption")).includes(`20 August 2023: cloudy for ${YJ.daily.coast[HILARY_INDEX]}% of the day`) && (await yr.locator("#tip").isVisible()), await text("#strip-caption"));
  check("a day reading is not announced", (await yr.locator("#strip-caption").getAttribute("aria-live")) === "off");
  await writes("#strip-caption");
  for (const dx of [0.1, 0.2, 0.3]) await yr.mouse.move(hb2.x + hb2.width / 2 + dx, hb2.y + hb2.height / 2);
  check("the strip caption is not rewritten while the pointer stays on one day", (await yr.evaluate(() => window.__w)) === 0, `${await yr.evaluate(() => window.__w)} writes`);
  await yr.mouse.click(hb2.x + hb2.width / 2, hb2.y + hb2.height / 2);
  await yr.mouse.move(2, 2);
  check("a mouse click on the strip leaves no day reading behind", !(await text("#strip-caption")).includes("1 January 2023"), await text("#strip-caption"));
  await yr.keyboard.press("ArrowRight");
  check("the first key after a click starts at the first day", (await text("#strip-caption")).includes("1 January 2023: cloudy for"), await text("#strip-caption"));
  await yr.locator("#strip").evaluate((el) => el.blur());
  for (const [label, series] of [["Inland valleys", "inland"], ["Whole county", "county"], ["Coast", "coast"]]) {
    await yr.locator("#series-radios label", { hasText: label }).click();
    check(`the no-scans key follows the ${series} series`, (await yr.locator("#strip-none-key").isVisible()) === noneDays(series), String(noneDays(series)));
  }
  await yr.mouse.move(2, 2);
  await yr.locator("#series-radios label", { hasText: "Inland valleys" }).click();
  check("the series control changes the caption", (await text("#strip-caption")) === stripCaption("inland", "inland valleys"), await text("#strip-caption"));
  await yr.locator("#series-radios label", { hasText: "Whole county" }).click();
  check("the whole county series", (await text("#strip-caption")) === stripCaption("county", "whole county"), await text("#strip-caption"));

  // Section 5: the planner
  const planner = async (place, month, hour) => {
    await yr.selectOption("#plan-place", place);
    await yr.selectOption("#plan-month", String(month));
    await yr.selectOption("#plan-hour", String(hour));
    const clear = 100 - boxCloudy(place, month, hour);
    check(`planner headline: ${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}`, (await text("#plan-head")) === `${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}: clear on about ${rnd(clear / 10)} of 10 days.`, await text("#plan-head"));
    check(`planner detail: ${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}`, (await text("#plan-detail")) === `${rnd(clear)}% clear, from ${YJ.monthDays[month - 1]} days.` && (await yr.locator("#plan-marks i.on").count()) === rnd(clear / 10), await text("#plan-detail"));
    // the cloudy days split into low marine cloud first, then other cloud; the three kinds of mark add up to ten
    const k = rnd(clear / 10), low = rnd(layerBox("low", place, month, hour)), ground = rnd(layerBox("ground", place, month, hour));
    const m = Math.min(10 - k, rnd(low / 10)), o = 10 - k - m;
    const marks = await yr.locator("#plan-marks").evaluate((el) => ["on", "low", "other"].map((c) => el.querySelectorAll(`i.${c}`).length).concat(el.querySelectorAll("i").length));
    check(`planner low cloud line: ${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}`, (await text("#plan-layers")) === `Low marine cloud on about ${m} of 10 days, other cloud on about ${o} of 10.`, await text("#plan-layers"));
    check(`planner ground line: ${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}`, (await text("#plan-ground")) === `Ground on clear days at this hour: about ${ground} degrees F.`, await text("#plan-ground"));
    check(`planner marks split ${k} clear, ${m} low, ${o} other: ${place}, ${MONTH_NAMES[month - 1]}, ${HOUR_NAMES[hour]}`, JSON.stringify(marks) === JSON.stringify([k, m, o, 10]), JSON.stringify(marks));
  };
  await planner("Pacific Beach", 6, 8);   // coastal: gray
  await planner("Ramona", 6, 10);         // inland: mostly clear
  await planner("Julian", 10, 12);
  await planner("Ramona", 6, 10);
  const byHour = YJ.hours.map((h) => 100 - boxCloudy("Ramona", 6, h)), hb1 = argmax(byHour);
  check("by hour: best hour", (await text("#plan-by-hour-caption")) === `Best hour here in June: ${HOUR_NAMES[YJ.hours[hb1]]}, ${rnd(byHour[hb1])}% clear.` && (await text("#plan-by-hour .best")) === `Best: ${HOUR_NAMES[YJ.hours[hb1]]}`, await text("#plan-by-hour-caption"));
  const byPlace = Object.keys(PL.places).map((n) => [n, 100 - boxCloudy(n, 6, 10)]).sort((a, b) => b[1] - a[1]);
  check("by place: clearest place", (await text("#plan-by-place-caption")) === `Clearest place at 10 AM in June: ${byPlace[0][0]}, ${rnd(byPlace[0][1])}%.`, await text("#plan-by-place-caption"));
  check("by place: rows are sorted clearest first", JSON.stringify(await yr.locator("#plan-by-place .label").allTextContents()) === JSON.stringify(byPlace.map((p) => p[0])));
  const byMonth = MONTHS_1.map((m) => 100 - boxCloudy("Ramona", m, 10)), mb1 = argmax(byMonth);
  check("by month: best month", (await text("#plan-by-month-caption")) === `Best month for Ramona at 10 AM: ${MONTH_NAMES[mb1]}, ${rnd(byMonth[mb1])}%.` && (await text("#plan-by-month .best")) === `Best: ${MONTH_NAMES[mb1]}`, await text("#plan-by-month-caption"));
  check("the chosen row is highlighted", (await yr.locator("#plan-by-hour .row.on .label").textContent()) === "10 AM" && (await yr.locator("#plan-by-month .row.on .label").textContent()) === "Jun" && (await yr.locator("#plan-by-place .row.on .label").textContent()) === "Ramona");
  await yr.locator("#plan-by-hour .row").nth(6).click();
  check("clicking an hour bar sets the hour", (await yr.locator("#plan-hour").inputValue()) === "14" && (await text("#plan-head")).startsWith("Ramona, June, 2 PM:"), await text("#plan-head"));
  await yr.locator("#plan-by-month .row").nth(9).click();
  check("clicking a month bar sets the month", (await yr.locator("#plan-month").inputValue()) === "10");
  await yr.locator("#plan-by-place .row").first().click();
  const clearestAt = Object.keys(PL.places).map((n) => [n, 100 - boxCloudy(n, 10, 14)]).sort((a, b) => b[1] - a[1])[0][0];
  check("clicking a place row sets the place", (await yr.locator("#plan-place").inputValue()) === clearestAt && (await text("#line-title")) === `${clearestAt} against the coast`, await yr.locator("#plan-place").inputValue());
  await yr.locator("#plan-by-month .row").nth(2).focus();
  await yr.keyboard.press("Enter");
  check("a bar can be set from the keyboard", (await yr.locator("#plan-month").inputValue()) === "3");
  check("the activated bar keeps keyboard focus after the chart redraws", await yr.evaluate(() => document.activeElement.closest("#plan-by-month") !== null && document.activeElement.textContent.startsWith("Mar")), await yr.evaluate(() => String(document.activeElement.id || document.activeElement.tagName)));
  await yr.locator("#plan-by-place .row").nth(4).focus();
  const placeKey = await yr.evaluate(() => document.activeElement.querySelector(".label").textContent);
  await yr.keyboard.press("Enter");
  check("a place row keeps focus when the rows are re-sorted", await yr.evaluate((n) => document.activeElement.closest("#plan-by-place") !== null && document.activeElement.querySelector(".label").textContent === n, placeKey));
  const ring = await yr.$eval("#plan-by-hour .row .hit", (r) => { const v = r.ownerSVGElement.viewBox.baseVal; return { x: +r.getAttribute("x"), y: +r.getAttribute("y"), right: +r.getAttribute("x") + +r.getAttribute("width"), bottom: +r.getAttribute("y") + +r.getAttribute("height"), w: v.width }; });
  check("the planner row's focus ring stays inside its row", ring.x >= 1 && ring.y >= 1 && ring.right <= ring.w - 1 && ring.bottom <= 21, JSON.stringify(ring));

  // Section 4: the layers figure
  const KM = `${+(LJ.lowTopM / 1000).toFixed(1)} km`;
  check("the layers paragraph names the low cloud limit from the data", (await text("#layers-intro")) === `The satellite also measures how high each cloud's top is and, where the sky is clear, how warm the ground is. Cloud with its top under ${KM} counts as low cloud, which in late spring is the marine layer; the charts below follow it and the ground through the day.`, await text("#layers-intro"));
  check("the layers figure is shown, with Low gray and ground titles", (await yr.locator("#layers").isVisible()) && (await yr.locator("#layers h3").allTextContents()).join("|") === "Low gray|Ground temperature on clear scans");
  check("both layer charts draw two lines", (await yr.locator("#layers-low .series path").count()) === 2 && (await yr.locator("#layers-ground .series path").count()) === 2);
  check("the month control has the twelve short names and starts on June", JSON.stringify(await yr.locator("#layers-months label").allTextContents()) === JSON.stringify(MONTH_NAMES.map((n) => n.slice(0, 3))) && (await yr.locator('#layers-months input:checked').getAttribute("value")) === "6");
  const layerWords = (month) => {
    const at8 = (plane, names) => rnd(layerGroup(plane, names, month, 8)), name = MONTH_NAMES[month - 1];
    const [lc, li, gc, gi] = [at8("low", PL.coastal), at8("low", PL.inland), at8("ground", PL.coastal), at8("ground", PL.inland)];
    const a = `In ${name}, at 8 AM the low deck covered the coast on ${lc}% of days and the inland valleys on ${li}%.`;
    const d = gi - gc;
    const b = d === 0 ? "On clear scans that hour the inland and coastal ground were the same temperature."
      : `On clear scans that hour the inland ground was ${Math.abs(d)} ${Math.abs(d) === 1 ? "degree" : "degrees"} F ${d > 0 ? "warmer" : "cooler"} than the coast's.`;
    return { a, b };
  };
  // June is warmer inland, April the same, January and October cooler (the sign of the gap changes through the year)
  for (const month of [6, 1, 4, 10, 8]) {
    await yr.locator("#layers-months label", { hasText: new RegExp(`^${MONTH_NAMES[month - 1].slice(0, 3)}$`) }).click();
    const { a, b } = layerWords(month);
    check(`layers caption for ${MONTH_NAMES[month - 1]}`, (await text("#layers-caption")) === [a, b].filter(Boolean).join(" "), await text("#layers-caption"));
    check(`layer chart labels for ${MONTH_NAMES[month - 1]} state the readings`, (await yr.locator("#layers-low").getAttribute("aria-label")) === `Low gray. ${a}`
      && (await yr.locator("#layers-ground").getAttribute("aria-label")) === (b ? `Ground temperature on clear scans. ${b}` : "Ground temperature on clear scans"), await yr.locator("#layers-ground").getAttribute("aria-label"));
    check(`layer charts are images in ${MONTH_NAMES[month - 1]}`, (await yr.locator("#layers svg").evaluateAll((els) => els.every((e) => e.getAttribute("role") === "img"))));
  }
  // the lines follow the data: the coast's low share at 8 AM and 4 PM in August sits where the scale puts it
  const lowY = await yr.$$eval("#layers-low .series.coast circle", (cs) => cs.map((c) => +c.getAttribute("cy")));
  // the 0% and 100% lines are read from the svg itself, so no chart margin is copied into the test
  const gridY = await yr.$$eval("#layers-low .grid line", (ls) => ls.map((l) => +l.getAttribute("y1")));
  const vbH = await yr.$eval("#layers-low", (svg) => svg.viewBox.baseVal.height);
  const [y100, y0] = [Math.min(...gridY), Math.max(...gridY)];
  const lowVals = YJ.hours.map((h) => layerGroup("low", PL.coastal, 8, h));
  check("the low gray chart's 0 and 100% lines sit inside it and span most of its height", gridY.length === 5 && y100 >= 0 && y0 <= vbH && y0 - y100 > vbH / 2, JSON.stringify(gridY));
  check("the coast line is drawn at its data values", lowY.length === 9 && lowY.every((y, k) => Math.abs(y - (y0 - (lowVals[k] / 100) * (y0 - y100))) < 0.01), JSON.stringify(lowY));
  // the split of the ten marks never has the low deck take more days than were not clear
  const splits = await yr.evaluate(async (href) => { const y = await import(new URL("year.js", href).href); return [[85, 40], [95, 40], [60, 30], [50, 80]].map(([c, l]) => y.splitDays(c, l)); }, yr.url());
  check("the split gives the low deck only the days left over", JSON.stringify(splits) === JSON.stringify([{ k: 9, m: 1, o: 0 }, { k: 10, m: 0, o: 0 }, { k: 6, m: 3, o: 1 }, { k: 5, m: 5, o: 0 }]), JSON.stringify(splits));
  const labelBoxes = await yr.$$eval("#layers .series text", (ts) => ts.map((t) => { const r = t.getBoundingClientRect(), s = t.ownerSVGElement.getBoundingClientRect(); return { id: t.ownerSVGElement.id, text: t.textContent, r: [r.left, r.top, r.right, r.bottom], s: [s.left, s.right] }; }));
  check("each layer chart labels its lines Coast and Inland valleys", JSON.stringify(labelBoxes.map((b) => b.text)) === JSON.stringify(["Coast", "Inland valleys", "Coast", "Inland valleys"]), JSON.stringify(labelBoxes.map((b) => b.text)));
  check("layer end labels stay inside their charts", labelBoxes.length === 4 && labelBoxes.every((b) => b.r[0] >= b.s[0] - 0.5 && b.r[2] <= b.s[1] + 0.5), JSON.stringify(labelBoxes));
  check("layer end labels do not overlap", ["layers-low", "layers-ground"].every((id) => { const [p, q] = labelBoxes.filter((b) => b.id === id).map((b) => b.r); return p[3] <= q[1] || q[3] <= p[1]; }), JSON.stringify(labelBoxes));
  check("the footer names both layer sources", (await text("#source")).endsWith(` ${LJ.sources.low}. ${LJ.sources.ground}.`), await text("#source"));
  check("the planner intro says the marks split the cloud", (await text("#plan-forecast")) === "It is not a forecast. The ten marks split cloudy days into the low marine layer and higher cloud.");

  // Section 2: when it clears, each square coloured by the first hour under half of days cloudy (expectations from year.bin, read above)
  const burnFills = () => yr.$$eval("#burn .cells rect", (rs) => rs.map((r) => r.getAttribute("fill")));
  const swatches = await yr.$$eval("#burn-scale rect", (rs) => rs.map((r) => r.getAttribute("fill")));
  const legendText = await yr.$$eval("#burn-scale text", (ts) => ts.map((t) => t.textContent));  // the first line of each name, then the second
  check("the burn-off paragraph", (await text("section[aria-labelledby=s1b] .prose")) === "Each square is colored by the first hour, from 8 AM on, when it was clear on more than half the days of the month you pick, 2023 to 2025 counted together: lighter means earlier.");
  check("the burn-off details keep the years note", (await text("section[aria-labelledby=s1b] .method p")) === "All three years, 2023 to 2025, are counted together.");
  // The guess-first hook: choices enabled once the year data loads; a pick reveals the answer read from the data
  const hookBtns = yr.locator("#hook button");
  check("the hook offers three enabled choices", (await hookBtns.count()) === 3 && (await hookBtns.evaluateAll((bs) => bs.every((b) => !b.disabled))) && (await yr.locator("#hook-answer").isHidden()));
  await hookBtns.nth(0).click();
  const hookAnswer = await text("#hook-answer");
  check("a hook pick reveals the June 8 AM Pacific Beach answer and marks the right choice", /^Most people guess sunnier\. About \d+ days? in 10\. Drag the hour to see where it clears first\.$/.test(hookAnswer)
    && (await hookBtns.evaluateAll((bs) => bs.every((b) => b.disabled) && bs.filter((b) => b.classList.contains("right")).length === 1 && bs[0].classList.contains("picked") && bs[2].classList.contains("right"))), hookAnswer);
  check("the burn-off section is numbered 2 and the later ones follow", (await yr.locator("h2 .num").allTextContents()).join(",") === "1,2,3,4,5,6" && (await text("#s1b")) === "2 But inland, it clears hours sooner");
  check("the burn-off legend has ten swatches named in order", swatches.length === 10 && JSON.stringify(BURN_LABELS.map((_, c) => [legendText[c], legendText[10 + c]].filter(Boolean).join(" "))) === JSON.stringify(BURN_LABELS), JSON.stringify(legendText));
  const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+(\.\d+)?/g).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  check("the ten swatches are distinct and run from light to dark", swatches.every((c, k) => k === 0 || lum(c) < lum(swatches[k - 1])), swatches.join("|"));
  check("the burn-off month control has twelve months and starts on June", JSON.stringify(await yr.locator("#burn-months label").allTextContents()) === JSON.stringify(MONTH_NAMES.map((n) => n.slice(0, 3))) && (await yr.locator("#burn-months input:checked").getAttribute("value")) === "6");
  const cellsAt = Array.from({ length: 20 }, () => Math.floor(rand() * YJ.nlat * YJ.nlon));
  const burnFill = (month, k) => { const c = firstClear(YJ.hours.map((h) => yearCell(month, h, Math.floor(k / YJ.nlon), k % YJ.nlon))); return c < 0 ? BURN_HATCH : swatches[c]; };
  const burnWordsFor = (month) => {
    const [ec, uc] = ["El Cajon", "UC San Diego"].map((n) => placeBurn(n, month));
    const clause = (c, by) => (c === YJ.hours.length ? "was usually still gray at 4 PM" : by ? `was usually clear ${burnWords(c)}` : burnWords(c));
    return { notes: [`UC San Diego: ${burnWords(uc)}`, `El Cajon: ${burnWords(ec)}`], caption: `In ${MONTH_NAMES[month - 1]}, El Cajon ${clause(ec, true)}; UC San Diego ${clause(uc, false)}.` };
  };
  const fillsByMonth = {};
  for (const month of [6, 10, 1]) {
    await yr.locator("#burn-months label", { hasText: new RegExp(`^${MONTH_NAMES[month - 1].slice(0, 3)}$`) }).click();
    const fills = fillsByMonth[month] = await burnFills();
    const wrong = cellsAt.filter((k) => fills[k] !== burnFill(month, k));
    check(`burn-off colours of 20 random cells in ${MONTH_NAMES[month - 1]}`, wrong.length === 0, wrong.map((k) => `${k}: ${fills[k]} vs ${burnFill(month, k)}`).join(" | "));
    const wholeMap = fills.filter((f, k) => f !== burnFill(month, k)).length;
    check(`every square of the burn-off map in ${MONTH_NAMES[month - 1]}`, fills.length === YJ.nlat * YJ.nlon && wholeMap === 0, `${wholeMap} differ`);
    const { notes, caption } = burnWordsFor(month);
    check(`burn-off annotations in ${MONTH_NAMES[month - 1]}`, JSON.stringify(await yr.locator("#burn text.note").allTextContents()) === JSON.stringify(notes), (await yr.locator("#burn text.note").allTextContents()).join(" | "));
    check(`burn-off caption in ${MONTH_NAMES[month - 1]}`, (await text("#burn-caption")) === caption, await text("#burn-caption"));
    check(`the burn-off map says the same in its label in ${MONTH_NAMES[month - 1]}`, (await yr.locator("#burn").getAttribute("aria-label")) === caption && (await yr.locator("#burn").getAttribute("role")) === "img");
  }
  check("the burn-off caption for June reads as the spec words it", burnWordsFor(6).caption === "In June, El Cajon was usually clear by 10 AM; UC San Diego by noon.", burnWordsFor(6).caption);
  check("switching the month redraws the burn-off map", new Set(Object.values(fillsByMonth).map((f) => f.join("|"))).size === 3);
  check("the burn-off labels and legend fit and keep apart on a desktop", (await burnProblems(yr)).length === 0, (await burnProblems(yr)).join(", "));
  await yr.locator("#burn-months label", { hasText: /^Jun$/ }).click();  // back to the default for the sections below

  // Section 5: the Hovmoller figure (distance along the transect by hour)
  const HOV = hovTransect();
  const legendFills = await yr.$$eval("#legend rect", (rs) => rs.map((r) => r.getAttribute("fill")));
  const hovRects = () => yr.$$eval("#hov-chart .cells rect", (rs) => rs.map((r) => ({ col: +r.dataset.col, hour: +r.dataset.hour, cloudy: r.dataset.cloudy, fill: r.getAttribute("fill"), y: +r.getAttribute("y"), h: +r.getAttribute("height") })));
  const hovPickCols = [0, HOV.at["El Cajon"], Math.floor(HOV.cols.length / 2)];
  const hovSeen = {};
  check("the figure has one column per sample and one row per hour", (await yr.locator("#hov-chart .cells rect").count()) === HOV.cols.length * YJ.hours.length, `${await yr.locator("#hov-chart .cells rect").count()} vs ${HOV.cols.length * YJ.hours.length}`);
  for (const month of [6, 10, 1]) {
    await yr.locator("#hov-months label", { hasText: new RegExp(`^${MONTH_NAMES[month - 1].slice(0, 3)}$`) }).click();
    const rects = await hovRects();
    hovSeen[month] = rects.map((r) => r.cloudy).join("|");
    if (month !== 1) {
      const wrong = [];
      for (const ci of hovPickCols) YJ.hours.forEach((h, k) => {
        const want = hovReadings(HOV.cols[ci], month)[k], r = rects.find((q) => q.col === ci && q.hour === h);
        const fill = Number.isNaN(want) ? "url(#hatch-hov)" : legendFills[Math.min(9, Math.floor(want / 10))];
        if (r.cloudy !== (Number.isNaN(want) ? "" : String(want)) || r.fill !== fill) wrong.push(`${MONTH_NAMES[month - 1]} col ${ci} ${h}h: ${r.cloudy} ${r.fill} vs ${want} ${fill}`);
      });
      check(`the figure's cells at three sample positions in ${MONTH_NAMES[month - 1]}`, wrong.length === 0, wrong.slice(0, 3).join("; "));
    }
    // the step line: the first hour under half of days cloudy in every column, drawn at the top edge of that hour's row
    const wantSteps = HOV.cols.map((c) => firstClear(hovReadings(c, month)));
    const gotSteps = (await yr.locator("#hov-chart .burn-line").getAttribute("data-steps")).split(",").map((v) => (v === "" ? -1 : +v));
    check(`the burn-off step in every column in ${MONTH_NAMES[month - 1]}, El Cajon at ${wantSteps[HOV.at["El Cajon"]]} and Pacific Beach at ${wantSteps[0]}`, JSON.stringify(gotSteps) === JSON.stringify(wantSteps), gotSteps.join(","));
    const d = await yr.locator("#hov-chart .burn-line").getAttribute("d");
    const ys = [...d.matchAll(/[MV][\d.]*?(?:,)?([\d.]+)(?=[HV]|$)/g)].map((m) => +m[1]);
    const wantY = HOV.cols.map((c, ci) => { const k = wantSteps[ci]; const r = k === YJ.hours.length ? rects.find((q) => q.col === ci && q.hour === YJ.hours[k - 1]) : rects.find((q) => q.col === ci && q.hour === YJ.hours[k]); return k === YJ.hours.length ? r.y + r.h - 0.5 : r.y; });
    check(`the step line is drawn at each column's first clear hour in ${MONTH_NAMES[month - 1]} (the bottom edge when never)`, ys.length === wantY.length && ys.every((y, ci) => Math.abs(y - wantY[ci]) < 0.05), `${ys.slice(0, 5)} vs ${wantY.slice(0, 5)}`);
    const caption = hovCaption(month, wantSteps[HOV.at["El Cajon"]], wantSteps[0]);
    check(`the figure caption in ${MONTH_NAMES[month - 1]}`, (await text("#hov-caption")) === caption, `${await text("#hov-caption")} vs ${caption}`);
    check(`the figure says the same in its label in ${MONTH_NAMES[month - 1]}`, (await yr.locator("#hov-chart").getAttribute("aria-label")) === caption && (await yr.locator("#hov-chart").getAttribute("role")) === "img");
    if (month === 6) check("the June caption reads as the spec words it", caption === "In June, El Cajon was usually clear by 10 AM; Pacific Beach by noon.", caption);
    if (month === 1) check("the January caption is the spec's words for a clearing place", caption === "In January, El Cajon was usually clear by 8 AM; Pacific Beach by 8 AM.", caption);
  }
  check("switching the month redraws the figure", new Set(Object.values(hovSeen)).size === 3);
  check("the figure's title is the one the owner will approve", (await text("#hov-title")) === "Pacific Beach to Alpine, hour by hour");
  const hovX = await yr.$$eval("#hov-chart .places line", (ls) => ls.map((l) => +l.getAttribute("x1")));
  const kmOf = HOV_PLACES.map((n) => HOV.cols[HOV.at[n]].km);
  check("the three places sit on the axis at their distances", JSON.stringify(await yr.locator("#hov-chart .places text").allTextContents()) === JSON.stringify(HOV_PLACES)
    && Math.abs((hovX[1] - hovX[0]) / (hovX[2] - hovX[0]) - kmOf[1] / kmOf[2]) < 0.002, `${hovX} vs ${kmOf}`);
  check("axis ticks every 10 km", JSON.stringify(await yr.locator("#hov-chart .axis text").allTextContents()) === JSON.stringify(range(0, Math.floor((kmOf[2] - 1e-9) / 10)).map((k) => `${k * 10} km`)));
  check("the hours run 8 AM at the top to 4 PM at the bottom", JSON.stringify(await yr.locator("#hov-chart .hours text").allTextContents()) === JSON.stringify(YJ.hours.map((h) => HOUR_NAMES[h])));
  await yr.locator("#hov-months label", { hasText: /^Jun$/ }).click();
  const hovCell = yr.locator(`#hov-chart rect[data-col="${HOV.at["El Cajon"]}"][data-hour="10"]`);
  await hovCell.scrollIntoViewIfNeeded();
  await hovCell.hover();
  await yr.mouse.move(2, 2);
  await hovCell.hover();
  const hovWant = hovReadings(HOV.cols[HOV.at["El Cajon"]], 6)[2];
  check("hovering a cell shows the page's reading sentence", (await yr.locator("#tip").isVisible()) && (await text("#tip")).includes(`Cloudy on ${hovWant}% of days at 10 AM.`), await text("#tip"));
  await yr.mouse.move(2, 2);
  check("the figure's tooltip hides when the pointer leaves", await yr.locator("#tip").isHidden());
  check("the figure's labels stay inside it", (await inside("#hov-chart")).length === 0, (await inside("#hov-chart")).join(", "));

  // Section 6: the takeaway
  const june8 = rnd((100 - coastCloudy(6, 8)) / 10);
  const valleys = PL.inland.map((n) => [n, 100 - boxCloudy(n, 6, 10)]).sort((a, b) => b[1] - a[1])[0];
  const clearestM = argmin(MONTHS_1.map((m) => coastCloudy(m, 8)));
  {
    const best = (names, last) => { let b = null; for (const h of YJ.hours.filter((h) => h <= last)) for (const n of names) { const c = 100 - rnd(boxRaw(n, 6, h)); if (!Number.isNaN(c) && (!b || c > b.c)) b = { n, h, c }; } return b; };
    const be = best(PL.coastal, 11), ea = best(Object.keys(PL.places), 9);
    check("takeaway explains why the charts show it and gives the June plan", (await text("#remember-text")).includes("Why the charts show it:")
      && (await text("#remember-text")).includes(`the clearest beach morning was ${be.n} at ${HOUR_NAMES[be.h]} (${rnd(be.c / 10)} of 10 days) and the earliest sun was ${ea.n} at ${HOUR_NAMES[ea.h]} (${rnd(ea.c / 10)} of 10 days)`), await text("#remember-text"));
  }
  check("takeaway numbers come from the data", (await text("#remember-text")).includes(`At 8 AM in June the coast was clear on about ${june8} of 10 days; by 10 AM ${valleys[0]} was clear on ${rnd(valleys[1] / 10)} of 10; in ${MONTH_NAMES[clearestM]} the coast itself was clear on ${rnd((100 - coastCloudy(clearestM + 1, 8)) / 10)} of 10 at 8 AM.`), await text("#remember-text"));
  for (const id of ["s1b", "s2", "s3", "s4", "s5", "s6"]) await yr.locator(`section[aria-labelledby=${id}]`).screenshot({ path: join(SHOTS, `section-${id}-1440.png`) });
  // the hour bar belongs to section 1: pinned while it is on screen, gone when the reader has scrolled past it
  const barInView = () => yr.evaluate(() => { const r = document.getElementById("timebar").getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
  await yr.evaluate(() => window.scrollTo(0, document.getElementById("map").getBoundingClientRect().top + scrollY + 200));
  const midTop = await yr.evaluate(() => document.getElementById("timebar").getBoundingClientRect().top);
  check("the hour bar stays pinned inside section 1", (await barInView()) && midTop >= 0 && midTop < 40, `${midTop}`);
  await yr.locator("#s5").scrollIntoViewIfNeeded();
  check("the hour bar is gone once section 5 is on screen", !(await barInView()));
  // a map reading survives the strip redrawing (a resize) and the year data loading
  await yr.locator("#map").scrollIntoViewIfNeeded();
  await yr.waitForTimeout(200);
  const mb2 = await yr.locator("#map").boundingBox();
  await yr.mouse.move(mb2.x + mb2.width * 0.5, mb2.y + mb2.height * 0.5);
  const tipUp = await yr.locator("#tip").isVisible();
  const narrow = await yr.addStyleTag({ content: "#strip { width: 700px; }" });  // the strip is below the map: it redraws, nothing above it moves
  await yr.waitForTimeout(300);
  check("a map reading is not wiped when the strip redraws", tipUp && (await yr.locator("#tip").isVisible()), `${tipUp}`);
  await yr.mouse.move(2, 2);
  await narrow.evaluate((el) => el.remove());
  // the strip follows the window: at phone width it is redrawn at that width, with every bar and label inside
  await yr.setViewportSize({ width: 390, height: 844 });
  await yr.waitForTimeout(300);
  const fit390 = await yr.$eval("#strip", (svg) => ({ vb: svg.viewBox.baseVal.width, w: svg.clientWidth }));
  check("the strip redraws at the new width", Math.abs(fit390.vb - fit390.w) < 1 && (await yr.locator("#strip rect.day").count()) === YJ.daily.n, JSON.stringify(fit390));
  check("strip labels stay inside after a resize", (await inside("#strip")).length === 0, (await inside("#strip")).join(", "));
  await yr.close();

  // The Hilary marker is drawn only when the county series backs the label
  const noStorm = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await noStorm.route("**/data/year.json", async (route) => {
    const j = JSON.parse(await (await route.fetch()).text());
    j.daily.county[HILARY_INDEX] = 50;
    j.daily.coast = j.daily.coast.map((v) => (v === YJ.noValue ? 50 : v));  // a coast series with no gaps
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(j) });
  });
  await noStorm.goto(baseURL, { waitUntil: "networkidle" });
  await noStorm.waitForSelector("#strip rect.day", { timeout: 10000 });
  check("no key for hatched days when the series has none", await noStorm.locator("#strip-none-key").isHidden());
  check("no Hilary marker when the county series does not support it", (await noStorm.locator("#strip line.marker").count()) === 0 && (await noStorm.locator("#strip text", { hasText: "Hilary" }).count()) === 0);
  await noStorm.close();

  // A cell with no value: the planner says so instead of showing a number
  const thin = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  thin.on("pageerror", (e) => errors.push(`thin page: ${e}`));
  await thin.route("**/data/year.bin", async (route) => {
    const bytes = new Uint8Array(await (await route.fetch()).body());
    const [lat, lon] = PL.places["El Cajon"], ci = rnd((lat - YJ.lat0) / YJ.step), cj = rnd((lon - YJ.lon0) / YJ.step);
    for (let k = 0; k < YJ.months.length * YJ.hours.length; k++) {
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) bytes[k * YJ.nlat * YJ.nlon + i * YJ.nlon + j] = YJ.noValue;
    }
    await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(bytes) });
  });
  await thin.goto(baseURL, { waitUntil: "networkidle" });
  await thin.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 10000 });
  check("a place with no scans says so", (await thin.locator("#plan-detail").textContent()) === "Not enough scans to say." && !(await thin.locator("#plan-head").textContent()).includes("clear on about"), await thin.locator("#plan-detail").textContent());
  check("squares with no value are hatched", (await thin.locator("#heat-place .cells rect.none").count()) === 108);
  await thin.close();

  // year.json that does not add up is refused as a whole, with the failure line
  for (const [name, edit] of [["a short daily series", (j) => j.daily.county.pop()], ["month day counts of the wrong length", (j) => j.monthDays.pop()]]) {
    const bad = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await bad.route("**/data/year.json", async (route) => {
      const j = JSON.parse(await (await route.fetch()).text());
      edit(j);
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(j) });
    });
    await bad.goto(baseURL, { waitUntil: "networkidle" });
    check(`year.json with ${name} shows the failure line`, await bad.waitForFunction((m) => [...document.querySelectorAll(".year-status")].every((e) => e.textContent === m), FULL_YEAR_FAILED, { timeout: 5000 }).then(() => true, () => false));
    await bad.close();
  }
  const editBin = async (page, edit) => page.route("**/data/year.bin", async (route) => {
    const bytes = new Uint8Array(await (await route.fetch()).body());
    edit(bytes);
    await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(bytes) });
  });
  const cellIndex = (month, hour, [i, j]) => ((month - 1) * YJ.hours.length + (hour - YJ.hours[0])) * YJ.nlat * YJ.nlon + i * YJ.nlon + j;
  // a place that never clears, one that clears at the first hour and one with no reading: the other words of the burn-off map
  const never = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  never.on("pageerror", (e) => errors.push(`never page: ${e}`));
  await editBin(never, (bytes) => {
    for (const h of YJ.hours) {
      for (const c of boxCells("El Cajon")) bytes[cellIndex(6, h, c)] = 80;
      for (const c of boxCells("UC San Diego")) bytes[cellIndex(1, h, c)] = 80;
    }
    for (const c of boxCells("El Cajon")) bytes[cellIndex(3, 8, c)] = YJ.noValue;
  });
  await never.goto(baseURL, { waitUntil: "networkidle" });
  await never.waitForSelector("#burn .cells rect[fill]", { timeout: 10000 });
  const pickMonth = (page, m) => page.locator("#burn-months label", { hasText: new RegExp(`^${MONTH_NAMES[m - 1].slice(0, 3)}$`) }).click();
  const never6 = [await never.locator("#burn-caption").textContent(), await never.locator("#burn text.note").allTextContents()];
  check("a place that never clears is called still gray at 4 PM", never6[0] === "In June, El Cajon was usually still gray at 4 PM; UC San Diego by noon." && never6[1][1] === "El Cajon: not by 4 PM", JSON.stringify(never6));
  await pickMonth(never, 1);
  check("the coast never clearing reads the same way", (await never.locator("#burn-caption").textContent()) === "In January, El Cajon was usually clear by 8 AM; UC San Diego was usually still gray at 4 PM." && (await never.locator("#burn text.note").first().textContent()) === "UC San Diego: not by 4 PM", await never.locator("#burn-caption").textContent());
  await pickMonth(never, 3);
  const none = (await never.locator("#burn-caption").textContent());
  const hatched = await never.$$eval("#burn .cells rect", (rs) => rs.filter((r) => r.getAttribute("fill") === "url(#hatch-burn)").length);
  // the cells the data leaves out, plus the nine of El Cajon's box the route above blanked (they had a reading before)
  const hatchExpected = Array.from({ length: YJ.nlat * YJ.nlon }, (_, k) => k).filter((k) => Number.isNaN(yearCell(3, 8, Math.floor(k / YJ.nlon), k % YJ.nlon))).length
    + boxCells("El Cajon").filter(([i, j]) => !Number.isNaN(yearCell(3, 8, i, j))).length;
  check("a place with no reading at 8 AM says so and its squares are hatched", none === "Not enough scans to say." && !none.includes("NaN") && hatched === hatchExpected, `${none} / ${hatched} of ${hatchExpected}`);
  // the figure's other words: a column that never clears runs along the bottom edge, and a column with no reading is hatched and breaks the line
  const hovNever = HOV.at["El Cajon"];
  const neverRects = async () => never.$$eval("#hov-chart .cells rect", (rs) => rs.map((r) => ({ col: +r.dataset.col, hour: +r.dataset.hour, fill: r.getAttribute("fill"), y: +r.getAttribute("y"), h: +r.getAttribute("height") })));
  const hovSteps = async () => (await never.locator("#hov-chart .burn-line").getAttribute("data-steps")).split(",");
  const june = await hovSteps(), juneRects = await neverRects(), bottom = juneRects.filter((r) => r.col === hovNever && r.hour === 16)[0];
  const juneYs = [...(await never.locator("#hov-chart .burn-line").getAttribute("d")).matchAll(/[MV][\d.]*?(?:,)?([\d.]+)(?=[HV]|$)/g)].map((m) => +m[1]);
  check("a column that never clears is a step on the bottom edge and the caption says still gray", june[hovNever] === String(YJ.hours.length) && Math.abs(juneYs[hovNever] - (bottom.y + bottom.h - 0.5)) < 0.05
    && (await never.locator("#hov-caption").textContent()) === "In June, El Cajon was usually still gray at 4 PM; Pacific Beach by noon.", `${june[hovNever]} ${juneYs[hovNever]} ${await never.locator("#hov-caption").textContent()}`);
  await never.locator("#hov-months label", { hasText: /^Mar$/ }).click();
  const marSteps = await hovSteps(), marRects = await neverRects();
  check("a column with no reading at 8 AM is hatched and breaks the step line", marSteps[hovNever] === "" && marSteps[hovNever - 1] !== "" && marSteps[hovNever + 1] !== ""
    && marRects.find((r) => r.col === hovNever && r.hour === 8).fill === "url(#hatch-hov)" && (await never.locator("#hov-caption").textContent()) === "Not enough scans to say."
    && ((await never.locator("#hov-chart .burn-line").getAttribute("d")).match(/M/g) || []).length === 2, marSteps.join(","));
  await never.close();
  // The best plan line and the plan in the address (both computed here with code of its own)
  const clearRaw = (n, m, h) => 100 - rnd(boxRaw(n, m, h));
  const bestOf = (m, names, last) => { let b = null; for (const h of YJ.hours.filter((h) => h <= last)) for (const n of names) { const c = clearRaw(n, m, h); if (!Number.isNaN(c) && (!b || c > b.c)) b = { n, h, c }; } return b; };
  const bestLine = (m) => { const a = bestOf(m, PL.coastal, 11), e = bestOf(m, Object.keys(PL.places), 9);
    return `In ${MONTH_NAMES[m - 1]}, the best beach morning: ${a.n} at ${HOUR_NAMES[a.h]}, ${rnd(a.c / 10)} in 10 days clear. For sun by 9 AM: ${e.n} at ${HOUR_NAMES[e.h]}, ${rnd(e.c / 10)} in 10 days clear.`; };
  const sh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  sh.on("pageerror", (e) => errors.push(`share page: ${e}`));
  sh.on("console", (m) => { if (m.type() === "error") errors.push(`share page: ${m.text()}`); });
  await sh.goto(baseURL, { waitUntil: "networkidle" });
  await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  check("the best plan line for June", (await sh.locator("#plan-best").textContent()) === bestLine(6), await sh.locator("#plan-best").textContent());
  check("the page address is untouched until the reader changes something", new URL(sh.url()).search === "");
  // "Clear by when" for the opening plan (El Cajon in June), computed here: the first hour clear on 6 or more of 10 days
  const ecJune = YJ.hours.map((h) => ({ h, c: clearRaw("El Cajon", 6, h) })).filter((r) => !Number.isNaN(r.c)), ecFirst = ecJune.find((r) => rnd(r.c / 10) >= 6);
  const ecBest = ecJune.reduce((b, r) => (!b || r.c > b.c ? r : b), null);
  check("clear by when", (await sh.locator("#plan-by-when").textContent()) === (ecFirst ? `In June, El Cajon is clear on 6 or more of 10 days from ${HOUR_NAMES[ecFirst.h]}.`
    : `In June, El Cajon is never clear on 6 of 10 days; its best hour is ${HOUR_NAMES[ecBest.h]}, about ${rnd(ecBest.c / 10)} of 10.`), await sh.locator("#plan-by-when").textContent());
  // The day plan and the usable window, computed here with code of their own: an inland morning (8 to 11 AM) then the
  // clearest coast from noon to 4 PM; the window is the longest run of hours at 6 or more of 10 days, the earliest on a tie
  const sideOf = (m, names, first, last, better) => { let b = null; for (const h of YJ.hours.filter((h) => h >= first && h <= last)) for (const n of names) { const c = clearRaw(n, m, h); if (!Number.isNaN(c) && (!b || better(c, b.c))) b = { n, h, c }; } return b; };
  const dayLine = (m, gray) => { const better = gray ? (c, b) => c < b : (c, b) => c > b, a = sideOf(m, PL.inland, 8, 11, better), p = sideOf(m, PL.coastal, 12, 16, better);
    const k = (b) => (gray ? 10 - rnd(b.c / 10) : rnd(b.c / 10));
    return `A day in ${MONTH_NAMES[m - 1]}: ${a.n} at ${HOUR_NAMES[a.h]} (${k(a)} in 10 days ${gray ? "gray" : "clear"}), then ${p.n} at ${HOUR_NAMES[p.h]} (${k(p)} in 10).`; };
  const windowLine = (n, m, gray) => {
    let run = null, from = null;
    YJ.hours.forEach((h, k) => { const c = clearRaw(n, m, h), d = gray ? 10 - rnd(c / 10) : rnd(c / 10);
      if (Number.isNaN(c) || d < 6) { from = null; return; } if (from === null) from = k; if (!run || k - from > run[1] - run[0]) run = [from, k]; });
    const sky = gray ? "gray" : "clear";
    if (!run) return `No hour reaches 6 of 10 days ${sky}.`;
    return `Usable window: ${run[0] === run[1] ? `${HOUR_NAMES[YJ.hours[run[0]]]} only` : `${HOUR_NAMES[YJ.hours[run[0]]]} to ${HOUR_NAMES[YJ.hours[run[1]]]}`} (${sky} on 6+ of 10 days)`; };
  check("the day plan for June", (await sh.locator("#plan-day-line").textContent()) === dayLine(6, false), `${await sh.locator("#plan-day-line").textContent()} want ${dayLine(6, false)}`);
  check("the usable window for El Cajon in June", (await sh.locator("#plan-window").textContent()) === windowLine("El Cajon", 6, false), `${await sh.locator("#plan-window").textContent()} want ${windowLine("El Cajon", 6, false)}`);
  // a place and month where no hour reaches 6 of 10 (the first found here), opened by its address
  const noRun = Object.keys(PL.places).flatMap((n) => MONTHS_1.map((m) => ({ n, m }))).find(({ n, m }) => windowLine(n, m, false).startsWith("No hour"));
  check("some place and month has no usable window", !!noRun);
  if (noRun) {
    await sh.goto(`${baseURL}?place=${encodeURIComponent(noRun.n)}&month=${noRun.m}&hour=10`, { waitUntil: "networkidle" });
    await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
    check("a place with no usable window says so", (await sh.locator("#plan-window").textContent()) === "No hour reaches 6 of 10 days clear.", `${JSON.stringify(noRun)} ${await sh.locator("#plan-window").textContent()}`);
    await sh.goto(baseURL, { waitUntil: "networkidle" });
    await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  }
  await sh.selectOption("#plan-month", "10");
  check("the best plan line follows the month", (await sh.locator("#plan-best").textContent()) === bestLine(10), await sh.locator("#plan-best").textContent());
  check("the day plan and the window follow the month", (await sh.locator("#plan-day-line").textContent()) === dayLine(10, false)
    && (await sh.locator("#plan-window").textContent()) === windowLine("El Cajon", 10, false), `${await sh.locator("#plan-day-line").textContent()} / ${await sh.locator("#plan-window").textContent()}`);
  const beach10 = bestOf(10, PL.coastal, 11);
  await sh.locator("#plan-best .plan-go").first().click();
  const q = new URL(sh.url()).searchParams;
  check("a best plan button opens it in the planner and the map", (await sh.locator("#plan-head").textContent()).startsWith(`${beach10.n}, October, ${HOUR_NAMES[beach10.h]}:`)
    && (await sh.locator("#line-title").textContent()) === `${beach10.n} against the coast`, await sh.locator("#plan-head").textContent());
  check("the address holds the plan", q.get("place") === beach10.n && q.get("month") === "10" && q.get("hour") === String(beach10.h), sh.url());
  // The flexible list, ranked here with code of its own: every place and hour in October, the plan itself left out
  const flexTop = (fixMonth, fixHour, fixPlace, on) => {
    const names = Object.keys(PL.places), out = [];
    for (const m of on.month ? YJ.months : [fixMonth]) for (const h of on.hour ? YJ.hours : [fixHour]) for (const n of on.place ? names : [fixPlace]) {
      if (m === fixMonth && h === fixHour && n === fixPlace) continue;
      const c = clearRaw(n, m, h);
      if (!Number.isNaN(c)) out.push({ n, m, h, c, o: names.indexOf(n) });
    }
    return out.sort((a, b) => b.c - a.c || a.h - b.h || a.m - b.m || a.o - b.o);
  };
  const flexLine = (t, cur) => { const g = rnd(t.c / 10) - rnd(cur / 10); return `${t.n}, ${MONTH_NAMES[t.m - 1]}, ${HOUR_NAMES[t.h]}: ${rnd(t.c / 10)} of 10 days clear${g > 0 ? ` (+${g} vs your plan)` : " (about the same as your plan)"}`; };
  const cur10 = clearRaw(beach10.n, 10, beach10.h), flex10 = flexTop(10, beach10.h, beach10.n, { place: true, hour: true });
  if (flex10[0].c > cur10) {
    check("the flexible list ranks every place and hour", JSON.stringify(await sh.locator("#flex-list li").allTextContents()) === JSON.stringify(flex10.slice(0, 3).map((t) => flexLine(t, cur10))), JSON.stringify(await sh.locator("#flex-list li").allTextContents()));
  } else check("the flexible list says the plan is already the clearest", (await sh.locator("#flex-note").textContent()) === "Your plan is already the clearest of these." && (await sh.locator("#flex-list li").count()) === 0);
  await sh.locator(".flex-toggles button", { hasText: "Place" }).click();
  await sh.locator(".flex-toggles button", { hasText: "Month" }).click();
  const flexHM = flexTop(10, beach10.h, beach10.n, { hour: true, month: true });
  check("the toggles hold the place and free the month", (await sh.locator(".flex-toggles button", { hasText: "Place" }).getAttribute("aria-pressed")) === "false"
    && (await sh.locator("#flex-list li").first().textContent()) === flexLine(flexHM[0], cur10), await sh.locator("#flex-list li").first().textContent());
  await sh.locator("#flex-list li button").first().click();
  check("a flexible row opens it in the planner", (await sh.locator("#plan-head").textContent()).startsWith(`${flexHM[0].n}, ${MONTH_NAMES[flexHM[0].m - 1]}, ${HOUR_NAMES[flexHM[0].h]}:`), await sh.locator("#plan-head").textContent());
  // Within 10 km: every named place or landmark that close to the place, ranked here with code of its own
  await sh.goto(`${baseURL}?place=Pacific%20Beach&month=6&hour=8`, { waitUntil: "networkidle" });
  const flexOn = {};
  for (const k of ["Hour", "Month"]) flexOn[k] = (await sh.locator(".flex-toggles button", { hasText: k }).getAttribute("aria-pressed")) === "true";
  const home = { n: "Pacific Beach", m: 6, h: 8 }, [hLat, hLon] = PL.places[home.n], NAMES = Object.keys(PL.places), near = [];
  for (const n of NAMES) {
    const d = Math.hypot((PL.places[n][1] - hLon) * 111.2 * Math.cos((hLat * Math.PI) / 180), (PL.places[n][0] - hLat) * 111.2);
    if (d > 10) continue;
    for (const m of flexOn.Month ? YJ.months : [home.m]) for (const h of flexOn.Hour ? YJ.hours : [home.h]) {
      if (m === home.m && h === home.h && n === home.n) continue;
      const c = clearRaw(n, m, h);
      if (!Number.isNaN(c)) near.push({ n, m, h, c, d, o: NAMES.indexOf(n) });
    }
  }
  near.sort((a, b) => b.c - a.c || a.h - b.h || a.m - b.m || a.o - b.o);
  await sh.selectOption("#flex-within", "10");
  const homeClear = clearRaw(home.n, home.m, home.h), nearGain = rnd(near[0].c / 10) - rnd(homeClear / 10), nearText = await sh.locator("#flex-list li").first().textContent();
  const nearLabel = near[0].d < 0.5 ? near[0].n : `${near[0].n} (${rnd(near[0].d)} km away)`;
  check("within 10 km ranks the named places around the place", (await sh.locator(".flex-toggles button", { hasText: "Place" }).getAttribute("aria-pressed")) === "true"
    && nearText === `${nearLabel}, ${MONTH_NAMES[near[0].m - 1]}, ${HOUR_NAMES[near[0].h]}: ${rnd(near[0].c / 10)} of 10 days clear${nearGain > 0 ? ` (+${nearGain} vs your plan)` : " (about the same as your plan)"}`, `${nearText} want ${JSON.stringify(near[0])}`);
  await sh.locator("#flex-list li button").first().click();
  check("a nearby row picks that place", (await sh.locator("#plan-place").inputValue()) === near[0].n
    && (await sh.locator("#plan-head").textContent()).startsWith(`${near[0].n}, ${MONTH_NAMES[near[0].m - 1]}, ${HOUR_NAMES[near[0].h]}:`), await sh.locator("#plan-head").textContent());
  // Mild: the flexible list ranks by closeness to an even split of clear and cloudy days
  await sh.locator(".pref-toggles button", { hasText: "Mild" }).click();
  const mildRows = await sh.locator("#flex-list li").allTextContents(), mildK = mildRows.map((t) => +t.match(/: (\d+) of 10 days clear/)[1]);
  check("Mild ranks the even split first", mildRows.length > 0 && mildK.every((k, i) => i === 0 || Math.abs(k - 5) >= Math.abs(mildK[i - 1] - 5) - 1)
    && (await sh.locator("#plan-best").textContent()).includes("most even beach morning"), JSON.stringify(mildRows));
  await sh.locator(".pref-toggles button", { hasText: "Sun" }).click();
  await sh.goto(`${baseURL}?place=Ramona&month=7&hour=9`, { waitUntil: "networkidle" });
  await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  check("a shared link opens the plan, the map pick and the planner in view", (await sh.locator("#plan-head").textContent()).startsWith("Ramona, July, 9 AM:")
    && (await sh.locator("#line-title").textContent()) === "Ramona against the coast" && (await sh.locator("#heat-place-title").textContent()) === "Ramona"
    && (await sh.evaluate(() => { const r = document.getElementById("plan-place").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })), await sh.locator("#plan-head").textContent());
  await sh.goto(`${baseURL}?cell=20,60&month=1&hour=8`, { waitUntil: "networkidle" });
  await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  check("a shared link can name a map cell", (await sh.locator("#plan-place").inputValue()) === "Picked cell" && (await sh.locator("#plan-head").textContent()).startsWith("Picked cell, January, 8 AM:"));
  await sh.goto(`${baseURL}?place=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E&cell=999,1&month=13&hour=99`, { waitUntil: "networkidle" });
  await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  check("an address with unknown values opens the page as usual", (await sh.locator("#plan-head").textContent()).startsWith("El Cajon, June, 10 AM:")
    && (await sh.evaluate(() => scrollY)) === 0 && (await sh.locator("#plan-best img, #plan-head img").count()) === 0);
  // The per-year file agrees with the pooled year data: the three years' mean sits within a few points of the pooled share
  const pyAt = (y, n, m, h) => PY.cloudy[((y * 12 + (m - 1)) * YJ.hours.length + (h - YJ.hours[0])) * PY.places.length + PY.places.indexOf(n)];
  const pyOff = [];
  for (const n of PY.places) for (const m of YJ.months) for (const h of YJ.hours) {
    const vs = PY.years.map((y, k) => pyAt(k, n, m, h)).filter((v) => v !== PY.noValue), pooled = boxCloudy(n, m, h);
    if (vs.length === 3 && !Number.isNaN(pooled) && Math.abs(mean(vs) - pooled) > 3) pyOff.push(`${n} ${m} ${h}`);
  }
  check("the per-year file matches the pooled year data", JSON.stringify(PY.places) === JSON.stringify(Object.keys(PL.places)) && JSON.stringify(PY.years) === JSON.stringify(YJ.years) && pyOff.length === 0, `${pyOff.length} off: ${pyOff.slice(0, 5).join("; ")} places ${Object.keys(PL.places).length}`);
  // Activity presets, reliability and comfort, computed here with code of its own
  const pr = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  pr.on("pageerror", (e) => errors.push(`presets page: ${e}`));
  pr.on("console", (m) => { if (m.type() === "error") errors.push(`presets page: ${m.text()}`); });
  await pr.goto(baseURL, { waitUntil: "networkidle" });
  await pr.waitForSelector("#plan-ground:not([hidden])", { timeout: 15000 });
  const groundAt = (n, m, h) => rnd(layerBox("ground", n, m, h));
  const mildScore = (n, m, h) => -Math.abs(clearRaw(n, m, h) - 50) - (groundAt(n, m, h) > 100 ? 10 : 0);
  const presetBest = (names, m, h, sc) => names.reduce((b, n) => (Number.isNaN(clearRaw(n, m, h)) || (b && sc(n, m, h) <= sc(b, m, h)) ? b : n), null);
  const comfortOf = (f) => (f < 65 ? "cool" : f < 85 ? "mild" : f <= 100 ? "warm" : "hot");
  const steadyOf = (n, m, h) => {
    const rows = PY.years.map((y, k) => ({ y, v: pyAt(k, n, m, h) })).filter((r) => r.v !== PY.noValue), ks = rows.map((r) => rnd((100 - r.v) / 10));
    const and = (xs) => `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`, lo = Math.min(...ks), hi = Math.max(...ks);
    return hi - lo <= 2 ? `Steady: ${and(ks)} in 10 days clear across ${and(rows.map((r) => r.y))}.` : `Varies by year: ${lo} to ${hi} in 10 days clear (${rows[0].y} to ${rows[rows.length - 1].y}).`;
  };
  await pr.locator(".flex-toggles button", { hasText: "Place" }).click();  // off, so the preset has to turn it back on
  const presets = [["Beach", "Sun", 13, PL.coastal, (n, m, h) => clearRaw(n, m, h)], ["Hike", "Mild", 9, [...PL.inland, "Alpine", "Julian"], mildScore], ["Photos", "Mild", 16, PL.coastal, mildScore]];
  for (const [label, prefer, h, names, sc] of presets) {
    await pr.locator(".presets button", { hasText: label }).click();
    const n = presetBest(names, 6, h, sc), head = (await pr.locator("#plan-head").textContent()).trim();
    check(`the ${label} preset sets the place, the hour and the preference`, head.startsWith(`${n}, June, ${HOUR_NAMES[h]}:`)
      && (await pr.locator(".pref-toggles button[aria-pressed=true]").textContent()) === prefer
      && (await pr.locator(".flex-toggles button", { hasText: "Place" }).getAttribute("aria-pressed")) === "true", `${head} (expected ${n})`);
    check(`reliability line: ${n}, June, ${HOUR_NAMES[h]}`, (await pr.locator("#plan-steady").textContent()) === steadyOf(n, 6, h) && (await pr.locator("#plan-steady").isVisible()), await pr.locator("#plan-steady").textContent());
    const f = groundAt(n, 6, h);
    check(`comfort line: ${n}, June, ${HOUR_NAMES[h]}`, (await pr.locator("#plan-comfort").textContent()) === `Comfort on clear days: ${comfortOf(f)} (ground ${f} degrees F).`, await pr.locator("#plan-comfort").textContent());
  }
  // Mild's flexible list marks down plans whose ground tops 100 F. Mt Laguna in August, hour only: its near-even afternoon
  // hours are over 100 F, so the penalty reorders them (checked below, so the case keeps testing something)
  await pr.goto(`${baseURL}?place=Mt%20Laguna&month=8&hour=8`, { waitUntil: "networkidle" });
  await pr.waitForSelector("#plan-ground:not([hidden])", { timeout: 15000 });
  await pr.locator(".pref-toggles button", { hasText: "Mild" }).click();
  if ((await pr.locator(".flex-toggles button", { hasText: "Place" }).getAttribute("aria-pressed")) === "true") await pr.locator(".flex-toggles button", { hasText: "Place" }).click();
  if ((await pr.locator(".flex-toggles button", { hasText: "Month" }).getAttribute("aria-pressed")) === "true") await pr.locator(".flex-toggles button", { hasText: "Month" }).click();
  const lagunaTop = (pen) => YJ.hours.filter((h) => h !== 8 && !Number.isNaN(clearRaw("Mt Laguna", 8, h)))
    .map((h) => ({ h, s: -Math.abs(clearRaw("Mt Laguna", 8, h) - 50) - (pen && groundAt("Mt Laguna", 8, h) > 100 ? 10 : 0) }))
    .sort((a, b) => b.s - a.s || a.h - b.h).slice(0, 3).map((t) => `Mt Laguna, August, ${HOUR_NAMES[t.h]}: ${rnd(clearRaw("Mt Laguna", 8, t.h) / 10)} of 10 days clear`);
  check("Mild's flexible list prefers comfortable ground", JSON.stringify(await pr.locator("#flex-list li").allTextContents()) === JSON.stringify(lagunaTop(true))
    && JSON.stringify(lagunaTop(true)) !== JSON.stringify(lagunaTop(false)), JSON.stringify(await pr.locator("#flex-list li").allTextContents()));
  await pr.selectOption("#plan-place", "Ramona");
  await pr.evaluate(() => document.getElementById("plan-steady").scrollIntoView({ block: "center" }));
  await pr.locator(".plan-result").screenshot({ path: join(SHOTS, "planner-head-1440.png") });
  await pr.screenshot({ path: join(SHOTS, "planner-1440.png") });
  await pr.close();
  // Prefer Gray: the best plan line, the flexible list and "clear by when" rank by cloud, computed here with code of its own
  await sh.goto(baseURL, { waitUntil: "networkidle" });
  await sh.waitForSelector("#plan-best:not([hidden])", { timeout: 15000 });
  await sh.locator(".pref-toggles button", { hasText: "Gray" }).click();
  const grayOf = (m, names, last) => { let b = null; for (const h of YJ.hours.filter((h) => h <= last)) for (const n of names) { const c = clearRaw(n, m, h); if (!Number.isNaN(c) && (!b || c < b.c)) b = { n, h, c }; } return b; };
  const grayLine = (m) => { const a = grayOf(m, PL.coastal, 11), e = grayOf(m, Object.keys(PL.places), 9);
    return `In ${MONTH_NAMES[m - 1]}, the grayest beach morning: ${a.n} at ${HOUR_NAMES[a.h]}, ${10 - rnd(a.c / 10)} in 10 days gray. For gray by 9 AM: ${e.n} at ${HOUR_NAMES[e.h]}, ${10 - rnd(e.c / 10)} in 10 days gray.`; };
  check("Gray is pressed and the best plan line for June is the grayest", (await sh.locator(".pref-toggles button", { hasText: "Gray" }).getAttribute("aria-pressed")) === "true"
    && (await sh.locator(".pref-toggles button", { hasText: "Sun" }).getAttribute("aria-pressed")) === "false"
    && (await sh.locator("#plan-best").textContent()) === grayLine(6), await sh.locator("#plan-best").textContent());
  const ecCur = clearRaw("El Cajon", 6, 10), grayTop = [];
  for (const h of YJ.hours) for (const n of Object.keys(PL.places)) { const c = clearRaw(n, 6, h); if (!(h === 10 && n === "El Cajon") && !Number.isNaN(c)) grayTop.push({ n, h, c, o: Object.keys(PL.places).indexOf(n) }); }
  grayTop.sort((a, b) => a.c - b.c || a.h - b.h || a.o - b.o);
  const gt = grayTop[0], gGain = (10 - rnd(gt.c / 10)) - (10 - rnd(ecCur / 10));
  check("Gray puts the grayest plan at the top of the flexible list", gt.c < ecCur
    ? (await sh.locator("#flex-list li").allTextContents())[0] === `${gt.n}, June, ${HOUR_NAMES[gt.h]}: ${10 - rnd(gt.c / 10)} of 10 days gray${gGain > 0 ? ` (+${gGain} vs your plan)` : " (about the same as your plan)"}`
    : (await sh.locator("#flex-note").textContent()) === "Your plan is already the grayest of these.", `${(await sh.locator("#flex-list li").allTextContents())[0]} want ${JSON.stringify(gt)}`);
  let ecGray = null;
  for (const h of YJ.hours) { const c = clearRaw("El Cajon", 6, h); if (Number.isNaN(c) || 10 - rnd(c / 10) < 6) break; ecGray = h; }
  check("Gray says how long El Cajon stays gray", (await sh.locator("#plan-by-when").textContent()) === (ecGray === null ? "" : `In June, El Cajon stays gray on 6 or more of 10 days through ${HOUR_NAMES[ecGray]}.`), await sh.locator("#plan-by-when").textContent());
  check("Gray turns the day plan and the window to gray days", (await sh.locator("#plan-day-line").textContent()) === dayLine(6, true)
    && (await sh.locator("#plan-window").textContent()) === windowLine("El Cajon", 6, true), `${await sh.locator("#plan-day-line").textContent()} / ${await sh.locator("#plan-window").textContent()}`);
  const dayPM = sideOf(6, PL.coastal, 12, 16, (c, b) => c < b);
  await sh.locator("#plan-day-line .plan-go").last().click();
  check("a day plan button opens it in the planner", (await sh.locator("#plan-head").textContent()).startsWith(`${dayPM.n}, June, ${HOUR_NAMES[dayPM.h]}:`)
    && (await sh.locator("#plan-window").textContent()) === windowLine(dayPM.n, 6, true), `${await sh.locator("#plan-head").textContent()} / ${await sh.locator("#plan-window").textContent()}`);
  await sh.locator(".pref-toggles button", { hasText: "Sun" }).click();
  check("Sun brings the best plan line back", (await sh.locator("#plan-best").textContent()) === bestLine(6) && ((await sh.locator("#flex-list li").allTextContents())[0] ?? "").includes("days clear"), await sh.locator("#plan-best").textContent());
  await sh.close();
  // the layers are slower than the year data: the year sections draw first and the layers parts appear when they arrive
  const late = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  late.on("pageerror", (e) => errors.push(`late page: ${e}`));
  await late.route("**/data/layers.bin", async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
  await late.goto(baseURL, { waitUntil: "load" });
  await late.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 2000 });
  check("the year sections are drawn before the layers arrive", (await late.locator("#burn .cells rect[fill]").count()) === YJ.nlat * YJ.nlon && (await late.locator("#plan-head").textContent()).includes("clear on about") && (await late.locator(".year-status").evaluateAll((els) => els.every((e) => e.hidden))));
  check("the layers parts wait for the layers", await late.locator("#layers, #plan-layers, #plan-ground, #layers-intro").evaluateAll((els) => els.length === 4 && els.every((e) => e.hidden)) && (await late.locator("#plan-marks.split").count()) === 0);
  await late.waitForSelector("#layers:not([hidden])", { timeout: 8000 });
  check("the layers parts appear when they arrive", (await late.locator("#plan-layers").isVisible()) && (await late.locator("#plan-marks.split").count()) === 1 && (await late.locator("#plan-layers").textContent()).startsWith("Low marine cloud on about") && (await late.locator("#layers-low .series path").count()) === 2);
  await late.close();
  // no coastal reading at all: the takeaway has nothing to say, so the failure line shows and not "NaN"
  const noCoast2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await editBin(noCoast2, (bytes) => {
    for (const n of PL.coastal) for (const c of boxCells(n)) for (const m of YJ.months) for (const h of YJ.hours) bytes[cellIndex(m, h, c)] = YJ.noValue;
  });
  await noCoast2.goto(baseURL, { waitUntil: "networkidle" });
  check("a takeaway with no coastal readings shows the failure line", await noCoast2.waitForFunction((m) => [...document.querySelectorAll(".year-status")].every((e) => e.textContent === m), FULL_YEAR_FAILED, { timeout: 5000 }).then(() => true, () => false)
    && !(await noCoast2.locator("#remember-text").textContent()).includes("NaN") && (await noCoast2.locator("#remember-text").isHidden()));
  await noCoast2.close();
  // a mean of exactly 15.5: cloudy is rounded once (16%), so clear is 84% and the two add up to 100
  const half = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await editBin(half, (bytes) => {
    const cells = boxCells("El Cajon");
    cells.forEach((c, k) => { bytes[cellIndex(6, 8, c)] = k === 0 ? 15 : k === 1 ? 16 : YJ.noValue; });
  });
  await half.goto(baseURL, { waitUntil: "networkidle" });
  await half.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 10000 });
  await half.selectOption("#plan-month", "6");
  await half.selectOption("#plan-hour", "8");
  const reading = await half.locator("#heat-place .cells rect").nth(5 * 9).getAttribute("aria-label");
  check("cloudy and clear add up to 100 on a half", reading.includes("cloudy on 16% of days") && (await half.locator("#plan-detail").textContent()).startsWith("84% clear"), `${reading} / ${await half.locator("#plan-detail").textContent()}`);
  await half.close();

  // Loading never blocks section 1, and a failed download leaves it working
  const slow = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await slow.route("**/data/year.bin", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  await slow.goto(baseURL, { waitUntil: "load" });
  await slow.waitForSelector("#map .cells rect[fill]", { timeout: 10000 });
  check("section 1 is ready while the year data loads", await slow.locator("#status").isHidden());
  check("sections say the year data is loading", (await slow.locator(".year-status").evaluateAll((els) => els.length === 6 && els.every((e) => !e.hidden && e.textContent === "Loading the full-year data."))) && (await slow.locator(".year-body").evaluateAll((els) => els.every((e) => e.hidden))));
  await slow.waitForFunction(() => [...document.querySelectorAll(".year-status")].every((e) => e.hidden), null, { timeout: 10000 });
  await slow.close();
  const noYear = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await noYear.route("**/data/year.bin", (route) => route.abort());
  await noYear.goto(baseURL, { waitUntil: "networkidle" });
  await noYear.waitForFunction((msg) => [...document.querySelectorAll(".year-status")].every((e) => e.textContent === msg), FULL_YEAR_FAILED, { timeout: 10000 });
  check("year data failure says so in every year section", await noYear.locator(".year-status").evaluateAll((els) => els.length === 6 && els.every((e) => !e.hidden && e.classList.contains("error"))) && (await noYear.locator(".year-body").evaluateAll((els) => els.every((e) => e.hidden))));
  check("year data failure hides the guess-first hook", await noYear.locator("#hook").isHidden());
  check("year data failure shows the failure line in the section 5 figure", (await noYear.locator(".hov-col .year-status").textContent()) === FULL_YEAR_FAILED && (await noYear.locator(".hov-col .year-status").isVisible()) && (await noYear.locator("figure.hov").isHidden()));
  await noYear.locator("#hour").fill("3");
  check("section 1 still works without the year data", (await noYear.locator("#hour-out").textContent()) === "11 AM" && (await noYear.locator("#status").isHidden()) && (await noYear.locator("#views").isVisible()));
  await noYear.close();

  // The layers are optional: when their request fails every existing reading holds and the new parts are not shown
  const noLayers = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const layerErrors = [];
  noLayers.on("console", (m) => { if (m.type() === "error") layerErrors.push(m.text()); });
  noLayers.on("pageerror", (e) => layerErrors.push(String(e)));
  await noLayers.route("**/data/layers.bin", (route) => route.abort());
  await noLayers.goto(baseURL, { waitUntil: "networkidle" });
  await noLayers.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 10000 });
  await noLayers.selectOption("#plan-place", "Pacific Beach");
  await noLayers.selectOption("#plan-month", "6");
  await noLayers.selectOption("#plan-hour", "8");
  const pbClear = 100 - boxCloudy("Pacific Beach", 6, 8);
  check("without the layers the planner headline is still right", (await noLayers.locator("#plan-head").textContent()) === `Pacific Beach, June, 8 AM: clear on about ${rnd(pbClear / 10)} of 10 days.`, await noLayers.locator("#plan-head").textContent());
  check("without the layers the marks are plain", (await noLayers.locator("#plan-marks i.on").count()) === rnd(pbClear / 10) && (await noLayers.locator("#plan-marks i.low, #plan-marks i.other, #plan-marks.split").count()) === 0);
  check("without the layers the new lines and the figure are hidden", await noLayers.locator("#plan-layers, #plan-ground, #layers, #layers-intro").evaluateAll((els) => els.length === 4 && els.every((e) => e.hidden)));
  check("without the layers the intro keeps its sentence", (await noLayers.locator("#plan-forecast").textContent()) === "It is not a forecast, and the satellite counts any cloud, including thin high cloud.");
  check("without the layers the footer is unchanged", !(await noLayers.locator("#source").textContent()).includes("cloud top height"));
  check("without the layers the year sections still show", await noLayers.locator(".year-status").evaluateAll((els) => els.every((e) => e.hidden)));
  await noLayers.locator("#hour").fill("3");
  check("without the layers section 1 works", (await noLayers.locator("#hour-out").textContent()) === "11 AM" && (await noLayers.locator("#status").isHidden()));
  check("a failed layers request is the only console error", layerErrors.length === 1 && /Failed to load resource/.test(layerErrors[0]), layerErrors.join(" | "));
  await noLayers.close();
  // a layers file that does not fit the grid is refused the same way
  const oddLayers = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await oddLayers.route("**/data/layers.json", async (route) => {
    const j = JSON.parse(await (await route.fetch()).text());
    j.nlat += 1;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(j) });
  });
  await oddLayers.goto(baseURL, { waitUntil: "networkidle" });
  await oddLayers.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 10000 });
  check("layers that do not match the grid are left out", await oddLayers.locator("#plan-layers, #layers").evaluateAll((els) => els.every((e) => e.hidden)));
  await oddLayers.close();
  // no reading: El Cajon's box at 8 AM in June has none, and no place has a ground reading at noon in June
  const gappy = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  gappy.on("pageerror", (e) => errors.push(`gappy page: ${e}`));
  await gappy.route("**/data/layers.bin", async (route) => {
    const bytes = new Uint8Array(await (await route.fetch()).body());
    for (const plane of LJ.planes) for (const [i, j] of boxCells("El Cajon")) bytes[layerIndex(plane, 6, 8, i, j)] = LJ.noValue;
    for (const n of Object.keys(PL.places)) for (const [i, j] of boxCells(n)) bytes[layerIndex("ground", 6, 12, i, j)] = LJ.noValue;
    await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(bytes) });
  });
  await gappy.goto(baseURL, { waitUntil: "networkidle" });
  await gappy.waitForSelector("#heat-coast .cells rect[fill]", { timeout: 10000 });
  await gappy.selectOption("#plan-month", "6");
  await gappy.selectOption("#plan-hour", "8");
  check("a place with no low cloud reading says so", (await gappy.locator("#plan-layers").textContent()) === "Not enough scans to split the cloud by height." && (await gappy.locator("#plan-marks i.low, #plan-marks i.other").count()) === 0, await gappy.locator("#plan-layers").textContent());
  check("a place with no ground reading says so", (await gappy.locator("#plan-ground").textContent()) === "Too few clear scans to read the ground.", await gappy.locator("#plan-ground").textContent());
  const sub = (await gappy.locator("#layers-ground .series.coast path").getAttribute("d")).split("M").length - 1;
  const dots = await gappy.locator("#layers-ground .series.coast circle").count();
  check("a ground line breaks where the reading is missing", sub === 2 && dots === 8, `${sub} pieces, ${dots} points`);
  await gappy.close();

  // Failure modes: without the cloud data the page says so and shows no dead controls; without the coastline it still works
  const broken = await browser.newPage();
  await broken.route("**/data/cloud.json", (route) => route.abort());
  await broken.goto(baseURL, { waitUntil: "load" });
  await broken.waitForFunction(() => document.getElementById("status").classList.contains("error"), null, { timeout: 10000 });
  check("data failure hides the controls", (await broken.locator("#timebar, #views").count()) === 2
    && (await broken.locator("#timebar").isHidden()) && (await broken.locator("#views").isHidden()));
  await broken.close();
  const noCoast = await browser.newPage();
  await noCoast.route("**/data/coast.json", (route) => route.abort());
  await noCoast.goto(baseURL, { waitUntil: "load" });
  check("map draws without the coastline", await noCoast.waitForSelector("#map .cells rect[fill]", { timeout: 10000 }).then(() => true, () => false));
  await noCoast.close();

  check("no console errors", errors.length === 0, errors.join(" | "));
  check("no failed requests", bad.length === 0, bad.join(" | "));
  check("nothing loaded from another host", offOrigin.length === 0, offOrigin.join(" | "));
} finally {
  await browser.close();
  server?.close();
}

console.log(JSON.stringify({ url: baseURL, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
