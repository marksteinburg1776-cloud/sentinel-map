#!/usr/bin/env python3
"""Read lat/lon/label lines from a coverage-request issue body.

Writes `lat`, `lon` and `label` to $GITHUB_OUTPUT when it exists, and prints
them for the workflow log.
"""

import os
import re

def main():
    body = os.environ.get("BODY") or ""

    def grab(name):
        match = re.search(r"(?im)^\s*" + name + r"\s*:\s*(-?\d+(?:\.\d+)?)", body)
        return match.group(1) if match else ""

    lat, lon = grab("lat"), grab("lon")
    match = re.search(r"(?im)^\s*label\s*:\s*(.+)$", body)
    label = (match.group(1).strip() if match else "") or "Requested area"
    label = re.sub(r"[,\n\r]+", " ", label)
    label = re.sub(r"\s+", " ", label)[:60].strip()

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write("lat=%s\nlon=%s\nlabel=%s\n" % (lat, lon, label))
    print("lat=%s lon=%s label=%s" % (lat, lon, label))


if __name__ == "__main__":
    main()
