"""Turn the whole-year GOES-18 clear sky mask cubes into the two files the full-year sections read.

Input:  data/raw-year/acm_year_<year>.npz (from fetch_acm.py --from-month 1 --to-month 12 --last-hour 24):
        bcm[day, hour, lat, lon], 0 clear, 1 cloudy, 255 missing; hours_utc 13 to 24 (24 = 00 UTC next day).
        data/cloud.json (grid and masked cells, so there is one mask and one grid), data/places.json.
Output: data/year.bin  Uint8, [month 1..12][local hour 8..16][lat][lon], round(100 x share of days cloudy),
                       pooled over the years, NO_VALUE where a cell is masked or has fewer than MIN_DAYS scans.
        data/year.json grid, month day counts and the day-by-day series (coast, inland, county).

Run: uv run --with numpy python -I scripts/export_year.py   (or: pnpm data:year)
"""
import glob
import json
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw-year")
CLOUD = os.path.join(ROOT, "data", "cloud.json")
PLACES = os.path.join(ROOT, "data", "places.json")
OUT_BIN = os.path.join(ROOT, "data", "year.bin")
OUT_JSON = os.path.join(ROOT, "data", "year.json")

PACIFIC = ZoneInfo("America/Los_Angeles")  # per scan date, so daylight saving is handled, never a fixed offset
HOURS = list(range(8, 17))  # 8 AM to 4 PM local: same window as cloud.json (the mask is unreliable before 8)
MONTHS = list(range(1, 13))
NO_VALUE = 255  # fits a byte, and shares never exceed 100
MIN_DAYS = 30  # a month-hour-cell with fewer valid scans than this is too thin to quote (about a third of a month)
BOX = 1  # 3 x 3 cells around a place: same as BOX in app.js
SOURCE = "NOAA GOES-18 ABI clear sky mask (ABI-L2-ACMC), first scan of each hour, 2023 to 2025"


def round_half_up(x):
    """Same rounding as JavaScript Math.round, so the page and this script agree on every cell."""
    return np.floor(np.asarray(x, dtype=np.float64) + 0.5)


def cell_of(lat, lon, grid):
    return int(round_half_up((lat - grid["lat0"]) / grid["step"])), int(round_half_up((lon - grid["lon0"]) / grid["step"]))


def box_cells(i, j, grid):
    return {(a, b) for a in range(max(i - BOX, 0), min(i + BOX, grid["nlat"] - 1) + 1)
            for b in range(max(j - BOX, 0), min(j + BOX, grid["nlon"] - 1) + 1)}


def main():
    with open(CLOUD) as fh:
        c = json.load(fh)
    with open(PLACES) as fh:
        pl = json.load(fh)
    grid = {k: c[k] for k in ("lat0", "lon0", "step", "nlat", "nlon")}
    nlat, nlon = grid["nlat"], grid["nlon"]
    masked = np.zeros(nlat * nlon, bool)
    masked[c["masked"]] = True
    masked = masked.reshape(nlat, nlon)

    files = sorted(glob.glob(os.path.join(RAW, "acm_year_*.npz")))
    assert files, "no cubes in data/raw-year"
    years = [int(os.path.basename(f)[9:13]) for f in files]

    cloudy = np.zeros((len(MONTHS), len(HOURS), nlat, nlon), np.int32)
    valid = np.zeros_like(cloudy)
    month_days = np.zeros(len(MONTHS), int)
    all_dates = []
    day_series = {"coast": [], "inland": [], "county": []}
    areas = {}
    for key in ("coastal", "inland"):
        cells = set()
        for name in pl[key]:
            cells |= box_cells(*cell_of(*pl["places"][name], grid), grid)
        areas["coast" if key == "coastal" else "inland"] = cells
    county = ~masked
    area_mask = {}
    for key, cells in areas.items():
        m = np.zeros((nlat, nlon), bool)
        for a, b in cells:
            m[a, b] = True
        area_mask[key] = m & ~masked
    area_mask["county"] = county

    for f, year in zip(files, years):
        z = np.load(f, allow_pickle=False)
        bcm, dates, hours_utc = z["bcm"], [str(d) for d in z["dates"]], z["hours_utc"]
        assert bcm.shape[2:] == (nlat, nlon), "cube grid differs from cloud.json"
        for di, ds in enumerate(dates):
            day = datetime.fromisoformat(ds).replace(tzinfo=timezone.utc)
            month_days[day.month - 1] += 1
            all_dates.append(ds)
            tot = {k: [0, 0] for k in area_mask}  # [cloudy, valid] cell-scans between 8 AM and 4 PM local
            for hi, hu in enumerate(hours_utc):
                local = (day + timedelta(hours=int(hu))).astimezone(PACIFIC)
                if local.hour not in HOURS:
                    continue
                assert local.date().isoformat() == ds, "scan fell on another local date"
                grid_scan = bcm[di, hi]
                ok = (grid_scan < 2) & ~masked
                cl = (grid_scan == 1) & ok
                m, h = local.month - 1, HOURS.index(local.hour)
                cloudy[m, h] += cl
                valid[m, h] += ok
                for k, am in area_mask.items():
                    tot[k][0] += int((cl & am).sum())
                    tot[k][1] += int((ok & am).sum())
            for k, (cn, vn) in tot.items():
                day_series[k].append(NO_VALUE if vn == 0 else int(round_half_up(100 * cn / vn)))

    with np.errstate(invalid="ignore", divide="ignore"):
        share = np.where(valid >= MIN_DAYS, round_half_up(100 * cloudy / valid), NO_VALUE)
    share = np.where(masked, NO_VALUE, share).astype(np.uint8)
    assert share[share != NO_VALUE].max() <= 100
    share.tofile(OUT_BIN)

    start = datetime.fromisoformat(all_dates[0])
    assert all_dates == [(start + timedelta(i)).date().isoformat() for i in range(len(all_dates))], "days not consecutive"
    doc = {
        "source": SOURCE, "years": years, "months": MONTHS, "hours": HOURS, **grid,
        "noValue": NO_VALUE, "minDays": MIN_DAYS, "monthDays": [int(d) for d in month_days],
        "daily": {"start": all_dates[0], "n": len(all_dates), **day_series},
    }
    with open(OUT_JSON, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    print(f"wrote {OUT_BIN} ({os.path.getsize(OUT_BIN)} bytes), {OUT_JSON} ({os.path.getsize(OUT_JSON)} bytes), "
          f"{len(all_dates)} days, {int((share == NO_VALUE).sum())} no-value entries, valid scans "
          f"{int(valid[valid > 0].min())} to {int(valid.max())}")


if __name__ == "__main__":
    main()
