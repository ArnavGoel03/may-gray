"""The May and June pooled cloudy share per hour with NO cells blanked, for the "tune the filter yourself" lab.

cloud.json stores its grids with the hatched cells already blanked, so the browser cannot rerun the rule on them. This
writes the same pooled grid (same hours, same lat and lon grid) before the mask, in whole percent.

Input:  data/raw/acm_<year>.npz (override the folder with MAY_GRAY_RAW).
Output: data/unmasked.bin, Uint8 [hour][lat][lon] = round(100 * share), 255 where no value; data/unmasked.json, its shape.
Then it reruns the hatched-cell rule on the rounded values and checks it gives exactly cloud.json's `masked` list.

Run: uv run --with numpy python -I scripts/export_unmasked.py
"""
import glob
import json
import os
import warnings

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.environ.get("MAY_GRAY_RAW", os.path.join(ROOT, "data", "raw"))
OUT_BIN = os.path.join(ROOT, "data", "unmasked.bin")
OUT_JSON = os.path.join(ROOT, "data", "unmasked.json")
CLOUD = os.path.join(ROOT, "data", "cloud.json")

# Loading, hours and the rule's values mirror export_data.py, which writes cloud.json; the check at the end fails if
# the two ever drift apart.
UTC_OFFSET = -7
FIRST_RELIABLE_HOUR = 8
OUTLIER_PTS, OUTLIER_MIN_HOURS, NB = 20, 3, 2  # points of percent here, since the values are whole percent
NO_VALUE = 255

files = sorted(glob.glob(os.path.join(RAW, "acm_*.npz")))
assert files, f"no cubes in {RAW}"
cubes = []
for f in files:
    z = np.load(f, allow_pickle=False)
    cubes.append(z["bcm"])
    lats, lons, hours_utc = z["lats"], z["lons"], z["hours_utc"]
bcm = np.concatenate(cubes)
hours_local = (hours_utc + UTC_OFFSET) % 24
keep = hours_local >= FIRST_RELIABLE_HOUR
bcm, hours_local = bcm[:, keep], hours_local[keep]
valid = bcm < 2
cloudy = np.where(valid, bcm == 1, False)
with np.errstate(invalid="ignore", divide="ignore"):
    pooled = cloudy.sum(0) / valid.sum(0)  # [hour, lat, lon]

packed = np.where(np.isnan(pooled), NO_VALUE, np.round(pooled * 100)).astype(np.uint8)
packed.tofile(OUT_BIN)
doc = {"hours": [int(h) for h in hours_local], "nlat": int(len(lats)), "nlon": int(len(lons)), "noValue": NO_VALUE}
with open(OUT_JSON, "w") as fh:
    json.dump(doc, fh, separators=(",", ":"))

# The rule, rerun on the rounded values the browser will see.
r = np.where(packed == NO_VALUE, np.nan, packed.astype(float))
pad = np.pad(r, [(0, 0), (NB, NB), (NB, NB)], constant_values=np.nan)
nb = np.stack([pad[:, NB + di:pad.shape[1] - NB + di, NB + dj:pad.shape[2] - NB + dj]
               for di in range(-NB, NB + 1) for dj in range(-NB, NB + 1) if (di, dj) != (0, 0)])
with warnings.catch_warnings():
    warnings.simplefilter("ignore", RuntimeWarning)
    off = np.abs(r - np.nanmedian(nb, axis=0)) > OUTLIER_PTS
mine = np.flatnonzero((off.sum(0) >= OUTLIER_MIN_HOURS).ravel()).tolist()
with open(CLOUD) as fh:
    cloud = json.load(fh)
assert (doc["hours"], doc["nlat"], doc["nlon"]) == (cloud["hours"], cloud["nlat"], cloud["nlon"]), "grid differs from cloud.json"
print(f"wrote {OUT_BIN}: {packed.nbytes} bytes; rule on rounded values masks {len(mine)} cells, cloud.json masks "
      f"{len(cloud['masked'])}; identical: {mine == cloud['masked']}")
assert mine == cloud["masked"], "the rounded values change the mask"
