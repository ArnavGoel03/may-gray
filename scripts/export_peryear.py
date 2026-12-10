"""Per-year cloud shares for the named places and landmarks, for the planner's "steady or varies by year" line.

Input:  data/raw-year/acm_year_<year>.npz (the same cubes export_year.py reads), data/cloud.json, data/places.json.
Output: data/peryear.json  {years, months, hours, places, noValue, minDays, cloudy}: cloudy is a flat list indexed
        [year][month][hour][place], round(100 x share of days cloudy) averaged over the 3 x 3 box around each place,
        noValue when no cell in the box has MIN_DAYS valid scans that year.

Only the named places and landmarks are exported: the whole grid per year would be about 1.8 MB, and the line is
about plans people name. A picked map cell gets no per-year line.

Run: uv run --with numpy python -I scripts/export_peryear.py   (or: pnpm data:peryear)
"""
import glob
import json
import os
import sys
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I leaves the script's folder off the path
from export_year import HOURS, MONTHS, NO_VALUE, PACIFIC, box_cells, cell_of, round_half_up  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw-year")
OUT = os.path.join(ROOT, "data", "peryear.json")
# export_year.py asks for 30 scans over three years (about ten a year); one year alone gets the same ten.
MIN_DAYS = 10


def main():
    with open(os.path.join(ROOT, "data", "cloud.json")) as fh:
        c = json.load(fh)
    with open(os.path.join(ROOT, "data", "places.json")) as fh:
        pl = json.load(fh)
    grid = {k: c[k] for k in ("lat0", "lon0", "step", "nlat", "nlon")}
    nlat, nlon = grid["nlat"], grid["nlon"]
    masked = np.zeros(nlat * nlon, bool)
    masked[c["masked"]] = True
    masked = masked.reshape(nlat, nlon)
    names = list(pl["places"]) + list(pl.get("landmarks", {}))  # the page lists landmarks as places too (app.js)
    coords = {**pl["places"], **pl.get("landmarks", {})}
    boxes = [sorted(box_cells(*cell_of(*coords[n], grid), grid)) for n in names]

    files = sorted(glob.glob(os.path.join(RAW, "acm_year_*.npz")))
    assert files, "no cubes in data/raw-year"
    years = [int(os.path.basename(f)[9:13]) for f in files]
    out = np.full((len(years), len(MONTHS), len(HOURS), len(names)), NO_VALUE, np.int64)
    for yi, f in enumerate(files):
        z = np.load(f, allow_pickle=False)
        bcm, dates, hours_utc = z["bcm"], [str(d) for d in z["dates"]], z["hours_utc"]
        cloudy = np.zeros((len(MONTHS), len(HOURS), nlat, nlon), np.int32)
        valid = np.zeros_like(cloudy)
        for di, ds in enumerate(dates):
            day = datetime.fromisoformat(ds).replace(tzinfo=timezone.utc)
            for hi, hu in enumerate(hours_utc):
                local = (day + timedelta(hours=int(hu))).astimezone(PACIFIC)
                if local.hour not in HOURS:
                    continue
                scan = bcm[di, hi]
                ok = (scan < 2) & ~masked
                m, h = local.month - 1, HOURS.index(local.hour)
                cloudy[m, h] += (scan == 1) & ok
                valid[m, h] += ok
        with np.errstate(invalid="ignore", divide="ignore"):
            share = np.where(valid >= MIN_DAYS, round_half_up(100 * cloudy / valid), np.nan)
        # The same box mean of rounded cell shares the page makes from year.bin, rounded once at the end.
        for pi, box in enumerate(boxes):
            vals = np.stack([share[:, :, a, b] for a, b in box], axis=-1)
            n = (~np.isnan(vals)).sum(axis=-1)
            mean = np.where(n > 0, np.nansum(vals, axis=-1) / np.maximum(n, 1), np.nan)
            out[yi, :, :, pi] = np.where(np.isnan(mean), NO_VALUE, round_half_up(np.nan_to_num(mean)))
    doc = {"years": years, "months": MONTHS, "hours": HOURS, "places": names, "noValue": NO_VALUE, "minDays": MIN_DAYS,
           "cloudy": [int(v) for v in out.ravel()]}
    with open(OUT, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    print(f"wrote {OUT} ({os.path.getsize(OUT)} bytes), {int((out == NO_VALUE).sum())} no-value entries")


if __name__ == "__main__":
    main()
