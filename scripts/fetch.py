#!/usr/bin/env python3
"""Build the static data feed for Sentinel Map.

Sources
-------
police / traffic : Waze RT app protocol, two independent pipelines
                   - "trafficjson": the recipe from the supplied Traffic.json
                     (one broad MapDisplayed viewport per region)
                   - "wzsabre": the wzSabre / highway-radar-sabre-plus recipe
                     (five shrinking viewports, richer near-field detail)
cameras          : wzSabre ExCam database (https://wzsabre.rocks/cameras),
                   free and auto-updated, plus mobile-camera alerts from Waze.

Coverage
--------
scripts/regions.json lists coverage centres in two tiers:

  home      refreshed on every run
  national  refreshed on a rotating budget, so every US metro comes back
            around every half hour without hammering Waze

Fetched results are kept in state/areas.json between runs (the workflow
restores it from the Actions cache), so the feed stays populated for cities
that were not fetched this cycle. `--area lat,lon,label` fetches a single
place on demand; that is what the "Request coverage" workflow uses.

Everything is fetched server-side because Waze's RT hosts send no CORS
headers and the public live-map feed is blocked at Google's edge.
"""

from __future__ import annotations

import argparse
import json
import lzma
import math
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from waze_rt import (  # noqa: E402
    AccountRejected,
    Credentials,
    QuotaExceeded,
    SessionExpired,
    WazeClient,
    WazeError,
    parse_alerts,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_DIR = os.path.join(ROOT, "state")
DATA_DIR = os.path.join(ROOT, "data")
REGIONS_FILE = os.path.join(ROOT, "scripts", "regions.json")
AREAS_FILE = os.path.join(STATE_DIR, "areas.json")
ACCOUNT_FILE = os.path.join(STATE_DIR, "waze_account.json")
FEED_FILE = os.path.join(DATA_DIR, "feed.json")
CAMS_FILE = os.path.join(DATA_DIR, "cameras-us.json")

HEAD_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
CAMERA_MAX_AGE_S = 7 * 24 * 3600
POLICE_MAX_AGE_MS = 3 * 3600 * 1000
TRAFFIC_MAX_AGE_MS = 48 * 3600 * 1000
MAX_ALERTS_PER_AREA = 70
# Waze rate-limits the RT command endpoint per account ("quota exceeded").
# A little space between viewports keeps a long sweep inside the limit.
QUERY_DELAY = float(os.environ.get("WAZE_QUERY_DELAY", "0.35"))


def log(*args):
    print(*args, flush=True)


def now_ms():
    return int(time.time() * 1000)


# ------------------------------------------------------------------ regions ---

def load_regions():
    with open(REGIONS_FILE, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    regions = data["regions"] if isinstance(data, dict) else data
    for r in regions:
        r.setdefault("tier", "national")
        r.setdefault("radiusKm", 40)
    return regions


def box_around(lat, lon, half_deg):
    dlat = half_deg
    dlon = half_deg / max(0.2, math.cos(math.radians(lat)))
    return (lon - dlon, lat - dlat, lon + dlon, lat + dlat)


def shrink(box, factor):
    lon_min, lat_min, lon_max, lat_max = box
    cx, cy = (lon_min + lon_max) / 2, (lat_min + lat_max) / 2
    hx = (lon_max - lon_min) / 2 * factor
    hy = (lat_max - lat_min) / 2 * factor
    return (cx - hx, cy - hy, cx + hx, cy + hy)


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


# -------------------------------------------------------------------- state ---

def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json(path, obj, **kwargs):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, **kwargs)
    os.replace(tmp, path)


def load_account():
    obj = read_json(ACCOUNT_FILE, None)
    if obj and obj.get("username") and obj.get("password"):
        return Credentials(obj["username"], obj["password"])
    return None


def save_account(creds: Credentials):
    write_json(ACCOUNT_FILE, {"username": creds.username, "password": creds.password,
                              "saved": now_ms()})


# ----------------------------------------------------------------- pipeline ---

def ensure_ready(client: WazeClient, lat: float, lon: float):
    """Register if needed, log in, and return live credentials."""
    try:
        client.ensure(lat, lon)
    except AccountRejected:
        log("  account rejected; registering a fresh one")
        client.credentials = None
        client.session_id = 0
        client.register(lat, lon)
        save_account(client.credentials)
        client.login(lat, lon)
    except SessionExpired:
        client.session_id = 0
        client.login(lat, lon)
    return client.credentials


class Pipeline:
    """One Waze RT recipe, with a session reused across regions."""

    def __init__(self, source: str, rings: int, half_deg: float, creds=None):
        self.source = source
        self.rings = rings
        self.half_deg = half_deg
        self.client = WazeClient(credentials=creds)
        self.ready = False
        self.blocked = False
        self.creds = creds

    def start(self, lat: float, lon: float):
        if not self.creds:
            self.creds = self.client.register(lat, lon)
            save_account(self.creds)
            self.client.credentials = self.creds
        ensure_ready(self.client, lat, lon)
        self.creds = self.client.credentials
        save_account(self.creds)
        self.ready = True
        try:
            self.client.handshake(lat, lon)
        except (SessionExpired, WazeError) as exc:
            log("  handshake (%s): %s" % (self.source, exc))

    def _query(self, box, lat, lon):
        """One MapDisplayed query, pacing and honouring Waze's quota."""
        time.sleep(QUERY_DELAY)
        try:
            return self.client.query_box(*box)
        except QuotaExceeded as exc:
            log("  %s quota hit (%s); pausing 20s" % (self.source, str(exc)[:60]))
            time.sleep(20)
            try:
                return self.client.query_box(*box)
            except QuotaExceeded:
                log("  %s quota still closed; pausing this pipeline" % self.source)
                self.blocked = True
                return None
        except SessionExpired:
            log("  %s session expired; re-login" % self.source)
            ensure_ready(self.client, lat, lon)
            self.client.handshake(lat, lon)
            return self.client.query_box(*box)

    def query(self, region):
        lat, lon = region["lat"], region["lon"]
        box = box_around(lat, lon, self.half_deg)
        boxes = [box]
        for _ in range(1, self.rings):
            boxes.append(shrink(boxes[-1], 0.5))
        found = {}
        for q, b in enumerate(boxes):
            if self.blocked:
                break
            try:
                batch = self._query(b, lat, lon)
            except (WazeError, AccountRejected) as exc:
                log("  %s query failed (%s/%d): %s" % (self.source, region["name"], q, exc))
                continue
            if batch is None:
                break
            alerts, _removed = parse_alerts(batch)
            for alert in alerts:
                if not alert.uuid:
                    alert.uuid = "%s:%.6f,%.6f" % (alert.type, alert.lat, alert.lon)
                found[alert.uuid] = alert
        return found


# ------------------------------------------------------------------- areas ---

def refresh_regions(pipelines, regions, areas):
    """Fetch every (pipeline, region) pair into the areas store."""
    for idx, region in enumerate(regions):
        name = region["name"]
        entry = areas.setdefault(name, {"name": name, "lat": region["lat"],
                                        "lon": region["lon"],
                                        "radiusKm": region.get("radiusKm", 40),
                                        "srcs": {}})
        entry.update({"lat": region["lat"], "lon": region["lon"],
                      "radiusKm": region.get("radiusKm", 40),
                      "tier": region.get("tier", "national")})
        counts = []
        for pipe in pipelines:
            if pipe.blocked:
                counts.append("%s:paused" % pipe.source)
                continue
            if not pipe.ready:
                try:
                    pipe.start(region["lat"], region["lon"])
                except (AccountRejected, SessionExpired, WazeError) as exc:
                    log("  %s could not start: %s" % (pipe.source, exc))
                    counts.append("%s:fail" % pipe.source)
                    continue
            found = pipe.query(region)
            if found is None:
                counts.append("%s:fail" % pipe.source)
                continue
            alerts = [a.as_dict(pipe.source) for a in found.values()]
            alerts = [a for a in alerts if a["kind"] in ("police", "traffic", "camera")]
            alerts.sort(key=lambda a: (-a["t"], a["id"]))
            alerts = alerts[:MAX_ALERTS_PER_AREA]
            entry["srcs"][pipe.source] = {"at": now_ms(), "n": len(alerts),
                                          "alerts": alerts}
            counts.append("%s:%d" % (pipe.source, len(alerts)))
        log("  %-24s %2d/%d  %s" % (name, idx + 1, len(regions), "  ".join(counts)))
    return areas


def prune_areas(areas, region_names):
    """Drop stale data for cities that are no longer configured."""
    cutoff = now_ms() - 7 * 24 * 3600 * 1000
    for name in list(areas):
        entry = areas[name]
        latest = max((s.get("at", 0) for s in entry.get("srcs", {}).values()), default=0)
        if name not in region_names and latest < cutoff:
            del areas[name]
    return areas


def build_feed(regions, areas):
    now = now_ms()

    # Any area fetched on demand (and not in regions.json) stays in the feed for
    # a week so the person who requested it gets data on later visits.
    known = {r["name"] for r in regions}
    extras = []
    for name, entry in areas.items():
        if name in known or not entry.get("srcs"):
            continue
        latest = max((s.get("at", 0) for s in entry["srcs"].values()), default=0)
        if latest and now - latest < 7 * 24 * 3600 * 1000:
            extras.append({"name": name, "lat": entry["lat"], "lon": entry["lon"],
                           "radiusKm": entry.get("radiusKm", 40), "tier": "on-demand"})
    regions = list(regions) + sorted(extras, key=lambda r: r["name"])

    order = {r["name"]: i for i, r in enumerate(regions)}
    alerts = []
    region_out = []
    for region in regions:
        entry = areas.get(region["name"])
        if not entry:
            continue
        srcs = entry.get("srcs", {})
        latest = max((s.get("at", 0) for s in srcs.values()), default=0)
        region_out.append({
            "name": region["name"], "lat": region["lat"], "lon": region["lon"],
            "radiusKm": region.get("radiusKm", 40),
            "tier": region.get("tier", "national"),
            "fetchedAt": latest,
            "srcs": {k: v.get("at", 0) for k, v in srcs.items()},
        })
        for src, data in srcs.items():
            at = data.get("at", 0)
            for a in data.get("alerts", []):
                age = now - (a.get("t") or now)
                if a["kind"] == "police" and age > POLICE_MAX_AGE_MS:
                    continue
                if a["kind"] != "police" and age > TRAFFIC_MAX_AGE_MS:
                    continue
                out = dict(a)
                out["area"] = region["name"]
                out["fa"] = at
                alerts.append(out)

    # Order by coverage list, then freshness. Same uuid may arrive from both
    # pipelines; traffic and cameras are de-duplicated, police is kept per
    # source because the selector swaps between them.
    alerts.sort(key=lambda a: (order.get(a.get("area"), 999), -a.get("t", 0)))
    seen = set()
    spots = set()
    deduped = []
    for a in alerts:
        key = (a["kind"], a["id"]) if a["kind"] != "police" else (a["src"], a["id"])
        if key in seen:
            continue
        # Waze often carries two reports of the same pothole, hazard or jam a
        # few metres apart. Two traffic pins stacked on one spot is noise, so
        # keep only the first (freshest) one per spot and class.
        spot = (a["kind"], a.get("cls"), a.get("sub"),
                round(a["lat"], 4), round(a["lon"], 4))
        if a["kind"] != "police" and spot in spots:
            continue
        seen.add(key)
        spots.add(spot)
        deduped.append(a)

    return {
        "generated": now,
        "sources": {
            "police": ["trafficjson", "wzsabre"],
            "traffic": ["trafficjson", "wzsabre"],
            "cameras": ["excam", "trafficjson", "wzsabre"],
        },
        "regions": region_out,
        "alerts": deduped,
        "counts": {
            "police": sum(1 for a in deduped if a["kind"] == "police"),
            "traffic": sum(1 for a in deduped if a["kind"] == "traffic"),
            "camera": sum(1 for a in deduped if a["kind"] == "camera"),
            "trafficjson": sum(1 for a in deduped if a["src"] == "trafficjson"),
            "wzsabre": sum(1 for a in deduped if a["src"] == "wzsabre"),
        },
    }


# ----------------------------------------------------------------- cameras ---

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


# -------------------------------------------------------------------- main ---

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--area", help="fetch one on-demand area: lat,lon,label")
    ap.add_argument("--budget", type=int, default=int(os.environ.get("AREA_BUDGET", "12")),
                    help="national cities to refresh this run")
    args = ap.parse_args()

    started = time.time()
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(STATE_DIR, exist_ok=True)

    regions = load_regions()
    areas = read_json(AREAS_FILE, {})
    creds = load_account()

    if args.area:
        try:
            lat_s, lon_s, label = args.area.split(",", 2)
            on_demand = [{"name": label.strip() or "Requested area",
                          "lat": float(lat_s), "lon": float(lon_s),
                          "radiusKm": 40, "tier": "on-demand"}]
        except ValueError:
            log("bad --area value, expected lat,lon,label")
            return 2
        targets = on_demand
        regions = on_demand + [r for r in regions if r["name"] != on_demand[0]["name"]]
    else:
        home = [r for r in regions if r.get("tier") == "home"]
        national = [r for r in regions if r.get("tier") != "home"]

        def last_at(r):
            entry = areas.get(r["name"], {})
            return max((s.get("at", 0) for s in entry.get("srcs", {}).values()), default=0)

        national.sort(key=last_at)
        targets = home + national[:max(0, args.budget)]
        if args.budget <= 0:
            targets = home

    log("refreshing %d of %d coverage centres" % (len(targets), len(regions)))

    pipelines = [
        Pipeline("trafficjson", rings=1, half_deg=0.3, creds=creds),
        Pipeline("wzsabre", rings=5, half_deg=0.35, creds=creds),
    ]
    try:
        refresh_regions(pipelines, targets, areas)
    except Exception as exc:  # keep whatever else succeeded
        log("refresh aborted: %r" % (exc,))

    for pipe in pipelines:
        if pipe.client.credentials:
            save_account(pipe.client.credentials)

    regions_all = load_regions()
    if args.area:
        wanted = targets[0]
        regions_all = [r for r in regions_all if r["name"] != wanted["name"]] + [wanted]
        region_names = {r["name"] for r in regions_all}
    else:
        region_names = {r["name"] for r in regions_all}

    areas = prune_areas(areas, region_names)
    write_json(AREAS_FILE, areas, separators=(",", ":"), ensure_ascii=True)

    feed = build_feed(regions_all, areas)
    feed["buildSeconds"] = round(time.time() - started, 1)
    write_json(FEED_FILE, feed, separators=(",", ":"), ensure_ascii=True)
    size = os.path.getsize(FEED_FILE)
    log("wrote %s: %d alerts (%d police, %d traffic, %d camera) from %d areas, %.1f KB, %.1fs" % (
        FEED_FILE, len(feed["alerts"]), feed["counts"]["police"], feed["counts"]["traffic"],
        feed["counts"]["camera"], len(feed["regions"]), size / 1024.0, feed["buildSeconds"]))

    fetch_cameras()

    if args.area:
        label = targets[0]["name"]
        entry = areas.get(label, {})
        n = sum(len(s.get("alerts", [])) for s in entry.get("srcs", {}).values())
        log("area %s: %d alerts" % (label, n))
    return 0


if __name__ == "__main__":
    sys.exit(main())
