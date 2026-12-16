#!/usr/bin/env python3
"""Build the static camera layer for Sentinel Map.

Police and traffic alerts are no longer fetched on a schedule. They are fetched
on demand from the Cloudflare Worker (worker/worker.js) within 5 miles of each
open map, every 30 seconds. This script only builds the free, weekly ExCam
camera database (https://wzsabre.rocks/cameras), US subset, for the camera
toggle on the map.

The workflow restores data/cameras-us.json from the Actions cache when it is
younger than a week; otherwise this script downloads and converts it again.
"""

from __future__ import annotations

import argparse
import json
import lzma
import os
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
CAMS_FILE = os.path.join(DATA_DIR, "cameras-us.json")

HEAD_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
CAMERA_MAX_AGE_S = 7 * 24 * 3600


def log(*args):
    print(*args, flush=True)


def now_ms():
    return int(time.time() * 1000)


def write_json(path, obj, **kwargs):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, **kwargs)
    os.replace(tmp, path)


def fetch_cameras(force=False):
    """ExCam camera database from wzsabre.rocks, US subset, cached for a week."""
    if not force and os.path.exists(CAMS_FILE) and \
            (time.time() - os.path.getmtime(CAMS_FILE)) < CAMERA_MAX_AGE_S:
        log("camera cache is fresh; keeping data/cameras-us.json")
        return

    log("downloading ExCam camera database...")
    req = urllib.request.Request("https://wzsabre.rocks/cameras", headers={"User-Agent": HEAD_UA})
    with urllib.request.urlopen(req, timeout=60) as resp:
        meta = json.loads(resp.read().decode("utf-8"))
    url = meta["_link"]["dataUrl"]
    log("  data: %s" % url)
    req = urllib.request.Request(url, headers={"User-Agent": HEAD_UA})
    with urllib.request.urlopen(req, timeout=240) as resp:
        raw = resp.read()
    try:
        raw = lzma.decompress(raw)
    except lzma.LZMAError:
        pass

    cams = []
    for line in raw.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if not line or line.startswith('{"_meta"'):
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        lat, lon = o.get("lat"), o.get("lon")
        if lat is None or lon is None:
            continue
        us = (-125.5 <= lon <= -66.0 and 24.0 <= lat <= 49.8) or \
             (-170.5 <= lon <= -130.0 and 51.0 <= lat <= 71.5) or \
             (-161.0 <= lon <= -154.0 and 18.5 <= lat <= 22.5) or \
             (-68.0 <= lon <= -65.0 and 17.5 <= lat <= 18.6)
        if not us:
            continue
        flags = int(o.get("flg") or 0)
        if not (flags & 3):
            continue
        cams.append([round(lat, 5), round(lon, 5), flags,
                     o.get("spd"), o.get("dir"), (o.get("str") or "")[:48]])

    log("  %d US cameras" % len(cams))
    write_json(CAMS_FILE, {
        "generated": now_ms(),
        "source": "wzSabre ExCam (https://wzsabre.rocks/cameras)",
        "cams": cams,
    }, separators=(",", ":"), ensure_ascii=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="re-download even if the cached file is fresh")
    args = ap.parse_args()
    os.makedirs(DATA_DIR, exist_ok=True)
    fetch_cameras(force=args.force)
    return 0


if __name__ == "__main__":
    sys.exit(main())
