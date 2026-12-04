# When Does the May Gray Burn Off?

DSC 106 (UC San Diego, Fall 2026) final project by Yash Goel: an explorable explanation of when and where
San Diego's May Gray and June Gloom clear, built with D3.

Live page: https://arnavgoel03.github.io/may-gray/

The page has six parts. Section 1 (the map with the hour slider, Play, year buttons, clickable places and the
linked chart) covers May and June. Section 2 shows two heat maps, month by hour, for a chosen place and for the
coastal average. Section 3 shows every day of 2023 to 2025 as a thin bar, one row per year, for the coast, the inland
valleys or the whole county. Section 4 explains the marine layer with a cross-section. Section 5 is a planner: pick a
place, a month and an hour to see how often the sky was clear, with charts by hour, place and month. Section 6 is the
takeaway. The cloud share is drawn with one stepped ramp of ten 10 point bins everywhere, and cells left out of every
number are hatched. Sections 2, 3, 5 and 6 load `data/year.bin` and `data/year.json` after section 1 is interactive
(`sections.js`, `season.js`, `daily.js`, `planner.js`, `remember.js`, with shared readings in `year.js`).

## Data

NOAA GOES-18 ABI Level 2 Clear Sky Mask (ABI-L2-ACMC, Pacific US sector), from the
[NOAA GOES-R registry on AWS](https://registry.opendata.aws/noaa-goes/). For every day of May and June in 2023,
2024 and 2025 (183 days), the first scan of each hour is put on a 0.02 degree grid over San Diego County.

- `scripts/fetch_acm.py` downloads one year (6 AM to 4 PM) and writes a cube:
  `uv run --with numpy --with h5py python scripts/fetch_acm.py --year 2023 --out data/raw/acm_2023.npz`.
- `scripts/export_data.py` turns the cubes into `data/cloud.json`, the share of days each cell was cloudy at each
  hour from 8 AM to 4 PM Pacific Daylight Time, pooled and per year. It also marks 21 cells that read far cloudier
  than their neighbours for several hours of the day; they are drawn hatched and left out of every number.
- `data/coast.json` is the Natural Earth 10 m coastline clipped to the map.
- `data/raw-year/acm_year_<year>.npz` are the same cubes for all twelve months, UTC hours 13 to 24 (24 is 00 UTC of
  the next day, so that 4 PM exists in winter). The `fetch-clear-sky-year` workflow builds them as run artifacts:
  `python scripts/fetch_acm.py --year 2023 --from-month 1 --to-month 12 --last-hour 24 --out acm_year_2023.npz`.
- `scripts/export_year.py` turns them into `data/year.bin` (share of days cloudy for every month, hour from 8 AM to
  4 PM Pacific local time, and grid cell, one byte each) and `data/year.json` (grid, day counts and a day-by-day
  series for the coast, the inland valleys and the whole county). It uses the same grid and the same 21 left-out
  cells as `data/cloud.json`.
- `data/places.json` holds the named places and which of them count as coastal and inland. It is the one list of places: the page reads it too, so section 1 needs this file as well as `data/cloud.json`.

- `scripts/fetch_layer.py` downloads GOES-18 cloud top height (ABI-L2-ACHAC) or land surface temperature
  (ABI-L2-LSTC) for the same grid, days and hours; the `fetch-layers-year` workflow builds
  `achac_year_<year>.npz` and `lstc_year_<year>.npz` as run artifacts. Put them in `data/raw-layers/` (gitignored,
  about 45 MB).
- `scripts/export_layers.py` (`pnpm data:layers`) turns them, with the clear sky cubes, into `data/layers.bin`
  (share of scans with low cloud, top under 3.5 km, and median clear-sky ground temperature in degrees F, by month,
  hour and cell) and `data/layers.json`.

The mask counts any cloud, not only the marine layer; the cloud top height separates the two.

## Run it

It is a static page: serve the folder (`python3 -m http.server`) and open it.

```
pnpm install      # Playwright, for the browser test only
pnpm data         # rebuild data/cloud.json from data/raw (needs uv)
pnpm data:year    # rebuild data/year.bin and data/year.json from data/raw-year (needs uv)
pnpm test         # browser test against the local files
MAY_GRAY_URL=https://arnavgoel03.github.io/may-gray/ pnpm test   # same test against the published page
```
