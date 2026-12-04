"""Fetch a second GOES-18 ABI product on the same grid, days and hours as fetch_acm.py, and save a compact cube.

Products (--product):
  ACHAC  cloud top height (ABI-L2-ACHAC, variable HT, about 10 km pixels), stored in metres above sea level
  LSTC   land surface temperature (ABI-L2-LSTC, variable LST, about 2 km pixels, clear sky only), stored in 0.1 K

Output (--out): an .npz with
  val[day, hour, lat, lon]  uint16, 65535 missing (no file, fill value, or quality flag worse than KEEP_DQF)
  lats, lons, dates, hours_utc, files   as in fetch_acm.py; files holds the S3 key used for each (day, hour)

Run: uv run --with numpy --with h5py python scripts/fetch_layer.py --product ACHAC --year 2023 \
       --from-month 1 --to-month 12 --last-hour 24 --out achac_year_2023.npz
Like fetch_acm.py it takes the first scan that starts in each hour. The clear sky mask, cloud top height and land
surface temperature come out of the same scan, so the three files of an hour share their start time ("_s..." in the
key); export_layers.py checks that before pairing them.
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import io
import sys

import h5py
import numpy as np

from fetch_acm import BUCKET, HOURS_UTC, first_key, get, grid_indices

MISSING = 65535
# Quality flags kept: 0 good and 1 marginal or medium. Higher values are "retrieval attempted", bad or no retrieval.
KEEP_DQF = 1
PRODUCTS = {
    # name: (S3 product, variable, multiplier from physical units to stored units)
    "ACHAC": ("ABI-L2-ACHAC", "HT", 1.0),   # metres
    "LSTC": ("ABI-L2-LSTC", "LST", 10.0),   # tenths of a kelvin
}


def read_layer(raw, idx, var, mult):
    with h5py.File(io.BytesIO(raw), "r") as f:
        if idx[0] is None:
            idx[0] = grid_indices(f)
        lats, lons, iy, ix = idx[0]
        y0, y1, x0, x1 = iy.min(), iy.max() + 1, ix.min(), ix.max() + 1
        d = f[var]
        packed = d[y0:y1, x0:x1][iy - y0, ix - x0]
        dqf = f["DQF"][y0:y1, x0:x1][iy - y0, ix - x0]
        fill = int(d.attrs["_FillValue"][0])
        phys = packed.astype(np.float64) * float(d.attrs["scale_factor"][0]) + float(d.attrs["add_offset"][0])
        out = np.rint(phys * mult)
        bad = (packed == fill) | (dqf > KEEP_DQF) | (out < 0) | (out >= MISSING)
        return np.where(bad, MISSING, out).astype(np.uint16)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--product", required=True, choices=sorted(PRODUCTS))
    ap.add_argument("--year", type=int, required=True)
    ap.add_argument("--days", type=int, default=0, help="limit to the first N days (smoke test)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--from-month", type=int, default=5)
    ap.add_argument("--to-month", type=int, default=6)
    ap.add_argument("--last-hour", type=int, default=HOURS_UTC[-1], choices=range(23, 25))
    a = ap.parse_args()
    product, var, mult = PRODUCTS[a.product]
    hours_utc = list(range(HOURS_UTC[0], a.last_hour + 1))

    start = dt.date(a.year, a.from_month, 1)
    end = dt.date(a.year + 1, 1, 1) if a.to_month == 12 else dt.date(a.year, a.to_month + 1, 1)
    dates = [start + dt.timedelta(d) for d in range((end - start).days)]
    if a.days:
        dates = dates[: a.days]
    jobs = [(di, hi, d, h) for di, d in enumerate(dates) for hi, h in enumerate(hours_utc)]

    with cf.ThreadPoolExecutor(16) as ex:
        keys = list(ex.map(lambda j: first_key(j[2], j[3], product), jobs))
    if not any(keys):
        sys.exit(f"no {product} files for {a.year}")

    idx = [None]
    first = next(i for i, k in enumerate(keys) if k)
    read_layer(get(f"{BUCKET}/{keys[first]}"), idx, var, mult)
    lats, lons, _, _ = idx[0]
    cube = np.full((len(dates), len(hours_utc), lats.size, lons.size), MISSING, np.uint16)
    files = np.full((len(dates), len(hours_utc)), "", dtype=object)

    def work(i):
        if not keys[i]:
            return i, None
        return i, read_layer(get(f"{BUCKET}/{keys[i]}"), idx, var, mult)

    done = 0
    with cf.ThreadPoolExecutor(16) as ex:
        for i, grid in ex.map(work, range(len(jobs))):
            di, hi, _, _ = jobs[i]
            files[di, hi] = keys[i]
            if grid is not None:
                cube[di, hi] = grid
            done += 1
            if done % 200 == 0:
                print(f"{done}/{len(jobs)}", flush=True)

    ok = cube != MISSING
    missing = int((files == "").sum())
    print(f"{a.product} {a.year}: {len(jobs)} slots, {missing} without a file, "
          f"{ok.mean():.3f} of cell-scans with a value, median {np.median(cube[ok]) / mult if ok.any() else float('nan'):.1f}")
    np.savez_compressed(
        a.out, val=cube, lats=lats, lons=lons,
        dates=np.array([d.isoformat() for d in dates]),
        hours_utc=np.array(hours_utc), files=files.astype(str),
    )


if __name__ == "__main__":
    main()
