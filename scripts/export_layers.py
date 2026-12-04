"""Turn the cloud top height and land surface temperature cubes into data/layers.bin and data/layers.json.

Input:  data/raw-year/acm_year_<year>.npz     clear sky mask (fetch_acm.py, whole year)
        data/raw-layers/achac_year_<year>.npz cloud top height, metres (fetch_layer.py --product ACHAC)
        data/raw-layers/lstc_year_<year>.npz  land surface temperature, 0.1 K (fetch_layer.py --product LSTC)
        data/cloud.json (grid and left-out cells), data/year.json (months and hours of year.bin)
Output: data/layers.bin  two Uint8 planes, each [month 1..12][local hour 8..16][lat][lon] like year.bin:
          plane 0 "low":    round(100 x share of scans with LOW cloud, top under LOW_TOP_M), out of the scans whose
                            sky is known (clear, or cloudy with a height). NO_VALUE under MIN_DAYS such scans.
          plane 1 "ground": median land surface temperature in whole degrees Fahrenheit over the scans that had a
                            reading (the product only reads the ground where the sky is clear). NO_VALUE under MIN_LST.
        data/layers.json  what the planes are, the thresholds and the sources.

A scan is paired across products only when the S3 keys share their scan start time ("_s<YYYYJJJHHMMSSs>").

Run: uv run --with numpy python -I scripts/export_layers.py   (or: pnpm data:layers)
"""
import glob
import json
import os
import re
import warnings
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW_ACM = os.path.join(ROOT, "data", "raw-year")
RAW_LAYERS = os.path.join(ROOT, "data", "raw-layers")
CLOUD = os.path.join(ROOT, "data", "cloud.json")
YEAR = os.path.join(ROOT, "data", "year.json")
OUT_BIN = os.path.join(ROOT, "data", "layers.bin")
OUT_JSON = os.path.join(ROOT, "data", "layers.json")

PACIFIC = ZoneInfo("America/Los_Angeles")
MISSING = 65535  # fetch_layer.py
NO_VALUE = 255
# Tops under this height count as the low deck, anything higher as other cloud. Heights are above sea level.
# The marine layer is usually under 1.5 km deep, and over the ocean the product puts its top near 0.8 km. Over land it
# reads the same deck higher (most May and June land tops fall between 0.5 and 3.5 km, then the count drops sharply,
# while winter adds a separate cluster of high cloud at 7 to 11 km), so the cut sits at that drop, not at 1.5 km.
LOW_TOP_M = 3500
MIN_DAYS = 30  # same floor as year.bin: fewer known scans than this is too thin to quote
# The ground is only read under clear sky, so a gray month-hour on the coast has few readings. Ten is the least that
# gives a usable median; below it the planner says there is not enough to say.
MIN_LST = 10
SOURCES = {
    "low": "NOAA GOES-18 ABI cloud top height (ABI-L2-ACHAC) with the clear sky mask (ABI-L2-ACMC), first scan of each hour, 2023 to 2025",
    "ground": "NOAA GOES-18 ABI land surface temperature (ABI-L2-LSTC), first scan of each hour, 2023 to 2025",
}
START = re.compile(r"_s(\d{14})")


def round_half_up(x):
    return np.floor(np.asarray(x, dtype=np.float64) + 0.5)


def starts(files):
    """Scan start time of each (day, hour) key, '' when there was no file."""
    out = np.full(files.shape, "", dtype=object)
    for idx, k in np.ndenumerate(files):
        m = START.search(str(k))
        out[idx] = m.group(1) if m else ""
    return out


def load(path, field):
    z = np.load(path, allow_pickle=False)
    return z[field], [str(d) for d in z["dates"]], [int(h) for h in z["hours_utc"]], starts(z["files"])


def main():
    with open(CLOUD) as fh:
        c = json.load(fh)
    with open(YEAR) as fh:
        y = json.load(fh)
    nlat, nlon = c["nlat"], c["nlon"]
    masked = np.zeros(nlat * nlon, bool)
    masked[c["masked"]] = True
    masked = masked.reshape(nlat, nlon)
    months, hours = y["months"], y["hours"]

    years = sorted(int(os.path.basename(f)[9:13]) for f in glob.glob(os.path.join(RAW_ACM, "acm_year_*.npz")))
    assert years, "no clear sky cubes in data/raw-year"
    shape = (len(months), len(hours), nlat, nlon)
    low = np.zeros(shape, np.int32)
    known = np.zeros(shape, np.int32)
    temps = [[[] for _ in hours] for _ in months]  # per month and hour: list of (nlat, nlon) arrays in 0.1 K
    paired = {"achac": [0, 0], "lstc": [0, 0]}  # [slots with both files and the same start, slots with both files]
    heights = []  # cloudy heights over land in May and June at 8 AM, for the threshold check printed below

    for year in years:
        bcm, dates, hours_utc, s_acm = load(os.path.join(RAW_ACM, f"acm_year_{year}.npz"), "bcm")
        ht, d2, h2, s_ht = load(os.path.join(RAW_LAYERS, f"achac_year_{year}.npz"), "val")
        lst, d3, h3, s_lst = load(os.path.join(RAW_LAYERS, f"lstc_year_{year}.npz"), "val")
        assert dates == d2 == d3 and hours_utc == h2 == h3, f"{year}: cubes cover different days or hours"
        assert bcm.shape[2:] == ht.shape[2:] == lst.shape[2:] == (nlat, nlon), f"{year}: grid differs from cloud.json"
        for di, ds in enumerate(dates):
            day = datetime.fromisoformat(ds).replace(tzinfo=timezone.utc)
            for hi, hu in enumerate(hours_utc):
                local = (day + timedelta(hours=hu)).astimezone(PACIFIC)
                if local.hour not in hours:
                    continue
                assert local.date().isoformat() == ds, "scan fell on another local date"
                m, h = local.month - 1, hours.index(local.hour)
                a = s_acm[di, hi]
                for name, s in (("achac", s_ht[di, hi]), ("lstc", s_lst[di, hi])):
                    if a and s:
                        paired[name][1] += 1
                        paired[name][0] += a == s
                scan = bcm[di, hi]
                ok = (scan < 2) & ~masked
                if a and s_ht[di, hi] == a:
                    hv = ht[di, hi]
                    has_h = hv != MISSING
                    clear = ok & (scan == 0)
                    cloudy_h = ok & (scan == 1) & has_h
                    is_low = cloudy_h & (hv < LOW_TOP_M)
                    low[m, h] += is_low
                    known[m, h] += clear | cloudy_h
                    if local.month in (5, 6) and local.hour == 8:
                        heights.append(hv[cloudy_h & (np.arange(nlon) >= nlon // 3)[None, :]])  # east of about 117.33 W: land
                if s_lst[di, hi]:
                    temps[m][h].append(lst[di, hi])

    with np.errstate(invalid="ignore", divide="ignore"):
        low_share = np.where(known >= MIN_DAYS, round_half_up(100 * low / known), NO_VALUE)
    low_share = np.where(masked, NO_VALUE, low_share).astype(np.uint8)
    assert low_share[low_share != NO_VALUE].max() <= 100

    ground = np.full(shape, NO_VALUE, np.uint8)
    lst_counts = []
    for m in range(len(months)):
        for h in range(len(hours)):
            stack = np.stack(temps[m][h]).astype(np.float64)
            stack[stack == MISSING] = np.nan
            n = np.sum(~np.isnan(stack), axis=0)
            lst_counts.append(n)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN cells: no reading, handled by n below
                med_k = np.nanmedian(stack, axis=0) / 10
            f = round_half_up((med_k - 273.15) * 9 / 5 + 32)
            good = (n >= MIN_LST) & ~masked & np.isfinite(f)
            assert (f[good] >= 0).all() and (f[good] < NO_VALUE).all(), "ground temperature outside a byte"
            ground[m, h][good] = f[good].astype(np.uint8)

    np.concatenate([low_share.ravel(), ground.ravel()]).tofile(OUT_BIN)
    doc = {
        "planes": ["low", "ground"], "months": months, "hours": hours, "nlat": nlat, "nlon": nlon,
        "noValue": NO_VALUE, "lowTopM": LOW_TOP_M, "minDays": MIN_DAYS, "minLst": MIN_LST, "years": years,
        "units": {"low": "percent of scans", "ground": "degrees Fahrenheit, median"}, "sources": SOURCES,
    }
    with open(OUT_JSON, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))

    hs = np.concatenate(heights) if heights else np.array([])
    print(f"wrote {OUT_BIN} ({os.path.getsize(OUT_BIN)} bytes), {OUT_JSON}")
    for k, (same, both) in paired.items():
        print(f"  {k}: {same} of {both} hour slots share the clear sky scan's start time")
    print(f"  low plane: {int((low_share == NO_VALUE).sum())} no-value of {low_share.size}; known scans "
          f"{int(known[known > 0].min())} to {int(known.max())}")
    print(f"  ground plane: {int((ground == NO_VALUE).sum())} no-value of {ground.size}; "
          f"range {int(ground[ground != NO_VALUE].min())} to {int(ground[ground != NO_VALUE].max())} F")
    if hs.size:
        print(f"  check: cloudy land tops at 8 AM in May and June, m: 10/25/50/75/90 percentiles "
              f"{np.percentile(hs, [10, 25, 50, 75, 90]).round(0).tolist()}, share under {LOW_TOP_M}: "
              f"{(hs < LOW_TOP_M).mean():.3f}")


if __name__ == "__main__":
    main()
