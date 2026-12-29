"""Build the Indian area lookup files used by Near You (gallery/js/areas.js).

Sources (all allow redistribution; the page that shows the data must carry the credit):

1. All India Pincode Directory, Department of Posts, on data.gov.in
   https://www.data.gov.in/resource/all-india-pincode-directory-till-last-month
   Licence: Government Open Data License - India (GODL-India), https://www.data.gov.in/Godl
   Copy used: pincode.csv of https://github.com/dropdevrahul/pincodes-india (repository MIT), whose
   README names that resource; same size in bytes as the file the portal listed (23,760,720).
   Credit: "All India Pincode Directory, Department of Posts, Government of India (data.gov.in), GODL-India"
2. OpenStreetMap place nodes and postcodes of West Bengal, through the Overpass API
   Licence: Open Database License (ODbL) 1.0, https://opendatacommons.org/licenses/odbl/1-0/
   Credit: "(c) OpenStreetMap contributors", linked to https://www.openstreetmap.org/copyright
   The output files are a database derived from it, so they are offered under ODbL as well.
3. GeoNames postal codes for India, https://download.geonames.org/export/zip/IN.zip
   Licence: Creative Commons Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
   Credit: "GeoNames", linked to https://www.geonames.org/

Overpass queries (answers saved as the two OSM inputs):
  [out:json][timeout:180];area["ISO3166-2"="IN-WB"]->.a;
    node["place"~"^(city|town|suburb|quarter|neighbourhood|village|hamlet|locality)$"]["name"](area.a);out;
  [out:json][timeout:180];area["ISO3166-2"="IN-WB"]->.a;
    (nwr["addr:postcode"](area.a);nwr["postal_code"](area.a););out tags center;

Usage:  python -I build_areas.py <IN.zip> <pincode.csv> <osm places.json> <osm postcodes.json> <output folder>

Writes one file per first two PIN digits: <output folder>/NN.json, shaped as
{pin: [[area, district, lat, lon], ...]}, compact UTF-8 JSON, sorted, the same bytes on every run.
Only the standard library is used. The inputs are read as data and never run or extracted.

How a place is chosen (rules only, no per-PIN edits):
- A coordinate that many PIN codes share is a district or default point, not a location: ignored.
- A cell where India Post offices mostly contradict the OSM postcodes is a bad geocode: ignored.
- Points far from the rest of their sorting district (first three digits) are ignored.
- Each PIN gets one anchor: a solid cluster of OSM postcode points, else two sources that agree
  (OSM postcodes, OSM places named like a post office, India Post, GeoNames), else the only
  source there is. Post offices that agree with each other also win over GeoNames alone. If the
  sources disagree and nothing settles it, the PIN is left out.
- Each area takes the OSM place of its own name near the anchor, else its own India Post point
  near the anchor, else the anchor. Coordinates are rounded to 2 decimals.
"""

import csv
import io
import json
import math
import os
import re
import statistics
import sys
import unicodedata
import zipfile

MEMBER = "IN.txt"
PIN_RE = re.compile(r"^[1-9]\d{5}$")
OFFICE_RE = re.compile(r"\s+(?:[SBHP]\.?O\.?|G\.P\.O\.?|GPO)(?=\s|\(|$).*$", re.IGNORECASE)
ALLOWED_PUNCT = " .,'()&/-"
SHARED_PINS = 5  # a coordinate used by this many PIN codes is not a location


def clean_name(text):
    text = (text or "").strip()
    text = OFFICE_RE.sub("", text) or text
    out = []
    for ch in text:
        cat = unicodedata.category(ch)
        out.append(ch if cat[0] in "LMN" or ch in ALLOWED_PUNCT else " ")
    return " ".join("".join(out).split())[:60].strip()


def name_key(text):
    text = re.sub(r"\([^)]*\)", " ", text or "")
    return "".join(ch for ch in text.lower() if ch.isalnum())


def title_district(text):
    text = clean_name(text)
    if text.upper() == "NA":
        return ""
    if text.isupper():
        text = text.title().replace(" And ", " and ")
    return text


def km_between(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dl = math.radians(b[1] - a[1])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def median_point(points):
    return (statistics.median(p[0] for p in points), statistics.median(p[1] for p in points))


def point(lat, lon):
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if 68 <= lat <= 98 and 6 <= lon <= 38:  # swapped columns
        lat, lon = lon, lat
    return (lat, lon) if 6 <= lat <= 38 and 68 <= lon <= 98 else None


def read_post(csv_path):
    """{pin: [(area, district, point or None)]} from the India Post directory."""
    by_pin = {}
    with open(csv_path, encoding="utf-8-sig", errors="replace", newline="") as fh:
        for row in csv.DictReader(fh):
            pin = (row.get("Pincode") or "").strip()
            area = clean_name(row.get("OfficeName"))
            if PIN_RE.match(pin) and area:
                by_pin.setdefault(pin, []).append(
                    (area, title_district(row.get("District")), point(row.get("Latitude"), row.get("Longitude"))))
    return by_pin


def read_geonames(zip_path):
    by_pin = {}
    with zipfile.ZipFile(zip_path) as zf:
        raw = zf.read(MEMBER)
    for cols in csv.reader(io.StringIO(raw.decode("utf-8-sig")), delimiter="\t", quoting=csv.QUOTE_NONE):
        if len(cols) < 11 or cols[0] != "IN":
            continue
        pin, area = cols[1].strip(), clean_name(cols[2])
        if PIN_RE.match(pin) and area:
            district = title_district(cols[5]) or title_district(cols[3])
            by_pin.setdefault(pin, []).append((area, district, point(cols[9], cols[10])))
    return by_pin


def read_osm(paths):
    """Places by name key, and points by postcode."""
    names, postcodes, seen = {}, {}, set()
    for path in paths:
        with open(path, encoding="utf-8") as fh:
            elements = json.load(fh).get("elements", [])
        for el in elements:
            ident = (el.get("type"), el.get("id"))
            tags = el.get("tags") or {}
            centre = el.get("center", el)
            at = point(centre.get("lat"), centre.get("lon"))
            if at is None or ident in seen:
                continue
            seen.add(ident)
            if tags.get("place"):
                for key in sorted({name_key(tags.get(t)) for t in ("name", "name:en", "alt_name")} - {""}):
                    names.setdefault(key, []).append(at)
            pin = str(tags.get("addr:postcode") or tags.get("postal_code") or "").replace(" ", "")
            if PIN_RE.match(pin):
                postcodes.setdefault(pin, []).append(at)
    return names, postcodes


def shared_points(*tables):
    """Coordinates that SHARED_PINS or more PIN codes use."""
    pins = {}
    for table in tables:
        for pin, rows in table.items():
            for _, _, at in rows:
                if at:
                    pins.setdefault((round(at[0], 3), round(at[1], 3)), set()).add(pin)
    return {k for k, v in pins.items() if len(v) >= SHARED_PINS}


def usable(at, shared):
    return at is not None and (round(at[0], 3), round(at[1], 3)) not in shared


def cluster(points, radius):
    """(centre, size) of the densest group, or None when it holds less than half of the points."""
    if not points:
        return None
    groups = [[q for q in points if km_between(p, q) <= radius] for p in sorted(points)]
    best = max(groups, key=len)
    if len(best) * 2 < len(points) or (len(points) == 2 and len(best) < 2):
        return None
    return median_point(best), len(best)


def cell(at):
    return (int(at[0] / 0.02), int(at[1] / 0.02))


def bad_cells(post, postcodes):
    """Cells where India Post points mostly contradict the OSM postcodes."""
    votes = {}
    for pin, rows in post.items():
        found = cluster(postcodes.get(pin, []), 4)
        if not found or found[1] < 2:
            continue
        for _, _, at in rows:
            if at:
                gap = km_between(at, found[0])
                if gap <= 6 or gap > 10:
                    votes.setdefault(cell(at), []).append(gap > 10)
    bad = set()
    for c in {(x + i, y + j) for x, y in votes for i in (-1, 0, 1) for j in (-1, 0, 1)}:
        near = [v for i in (-1, 0, 1) for j in (-1, 0, 1) for v in votes.get((c[0] + i, c[1] + j), [])]
        if sum(near) >= 3 and sum(near) * 2 > len(near):
            bad.add(c)
    return bad


def zones(estimates):
    """{first three digits: (centre, radius in km)} from one point per PIN."""
    groups = {}
    for pin, at in estimates.items():
        groups.setdefault(pin[:3], []).append(at)
    out = {}
    for key, points in groups.items():
        if len(points) >= 4:
            centre = median_point(points)
            gaps = sorted(km_between(p, centre) for p in points)
            out[key] = (centre, gaps[int(0.9 * (len(gaps) - 1))] * 1.5 + 20)
    return out


def in_zone(at, zone):
    return zone is None or km_between(at, zone[0]) <= zone[1]


def named_places(areas, names, near, limit):
    """The OSM place closest to `near` for each area that has one within `limit` km."""
    out = {}
    for area in areas:
        options = [(km_between(p, near), p) for p in names.get(name_key(area), [])]
        if options and min(options)[0] <= limit:
            out[area] = min(options)[1]
    return out


def choose_anchor(osm, estimates, offices):
    """One point for a PIN from {source: point}; `osm` is the OSM postcode cluster and
    `offices` the number of India Post offices that agree with each other."""
    if osm and osm[1] >= 3:
        return osm[0]
    keys = sorted(estimates)
    groups = [[k for k in keys if km_between(estimates[k], estimates[s]) <= 6] for s in keys]
    best = max(groups, key=len, default=[])
    if len(best) >= 2:
        return median_point([estimates[k] for k in best])
    if len(keys) == 1:
        return estimates[keys[0]]
    if osm and osm[1] >= 2:
        return osm[0]
    # GeoNames is too rough to outvote offices that agree among themselves.
    if offices >= 2 and set(keys) == {"geonames", "post"}:
        return estimates["post"]
    far = any(km_between(estimates[a], estimates[b]) > 12 for a in keys for b in keys)
    if keys and not far:
        return median_point([estimates[k] for k in keys])
    return None


def build(zip_path, csv_path, osm_paths, out_dir):
    post, geo = read_post(csv_path), read_geonames(zip_path)
    names, postcodes = read_osm(osm_paths)
    shared = shared_points(post, geo)
    bad = bad_cells(post, postcodes)

    def post_point(at):
        return at if usable(at, shared) and cell(at) not in bad else None

    # One rough point per PIN, to learn where each sorting district lies.
    rough, rough_osm = {}, {}
    for pin, rows in post.items():
        points = [at for at in (post_point(r[2]) for r in rows) if at]
        if points:
            rough[pin] = median_point(points)
    for pin, points in postcodes.items():
        found = cluster(points, 4)
        if found and found[1] >= 3:
            rough_osm[pin] = found[0]
    zone_of = zones(rough)
    zone_of.update(zones(rough_osm))  # OSM is the better guide where it has enough PIN codes

    groups = {}
    stats = {"pins": 0, "rows": 0, "pins_left_out": 0, "rows_left_out": 0}
    for pin in sorted(set(post) | set(geo)):
        zone = zone_of.get(pin[:3])
        areas = {}  # name key -> [area, district, own India Post point]
        for area, district, at in sorted(post.get(pin, []), key=lambda r: (r[0], r[1], r[2] or (0, 0))):
            at = post_point(at)
            areas.setdefault(name_key(area), [area, district, at if at and in_zone(at, zone) else None])
        for area, district, _ in sorted(geo.get(pin, []), key=lambda r: (r[0], r[1])):
            areas.setdefault(name_key(area), [area, district, None])
        rows = [areas[k] for k in sorted(areas)]

        estimates = {}
        osm = cluster([p for p in postcodes.get(pin, []) if in_zone(p, zone)], 8)
        if osm:
            estimates["osm"] = osm[0]
        found = cluster([r[2] for r in rows if r[2]], 10)
        offices = found[1] if found else 0
        if found:
            estimates["post"] = found[0]
        found = cluster([at for _, _, at in geo.get(pin, []) if usable(at, shared) and in_zone(at, zone)], 10)
        if found:
            estimates["geonames"] = found[0]
        # Same-named villages are common, so a name only counts close to other evidence or,
        # without any, close to the sorting district's centre.
        matches = []
        for guess in list(estimates.values()) or ([zone[0]] if zone else []):
            matches += named_places([r[0] for r in rows], names, guess, 8).values()
        found = cluster(sorted(set(matches)), 5)
        if found:
            estimates["name"] = found[0]

        anchor = choose_anchor(osm, estimates, offices)
        if anchor is None:
            stats["pins_left_out"] += 1
            stats["rows_left_out"] += len(rows)
            continue

        own = named_places([r[0] for r in rows], names, anchor, 10)
        out = []
        for area, district, at in rows:
            if area in own:
                at = own[area]
            elif at is None or km_between(at, anchor) > 20:  # rural PIN codes are wide
                at = anchor
            out.append([area, district, round(at[0], 2), round(at[1], 2)])
        groups.setdefault(pin[:2], {})[pin] = sorted(out)
        stats["pins"] += 1
        stats["rows"] += len(out)

    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if re.match(r"^\d\d\.json$", old):
            os.remove(os.path.join(out_dir, old))
    for prefix in sorted(groups):
        text = json.dumps(groups[prefix], ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        with open(os.path.join(out_dir, prefix + ".json"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
    stats["files"] = len(groups)
    return stats


def main(argv):
    if len(argv) != 6:
        print("usage: build_areas.py <IN.zip> <pincode.csv> <osm places.json> <osm postcodes.json> <output folder>",
              file=sys.stderr)
        return 2
    print(build(argv[1], argv[2], argv[3:5], argv[5]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
