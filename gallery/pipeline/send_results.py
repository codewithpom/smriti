"""Send photo descriptions, events and places made on this PC to the private storage.

  python send_results.py            only print what would change
  python send_results.py --write    save the current files here first, then send

The next scan rebuilds the site data from them, even when there are no new uploads.
Output is counts only: this repo's logs are public.
"""
import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import descriptions
from remote import open_remote

OUT = Path(__file__).resolve().parent / "out"
MARKER = "state/rebuild.json"
STALE = timedelta(hours=6)   # longer than any scan may run


def _read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def _scan_running(remote, now):
    status = remote.get_json("status/scan.json", {}) or {}
    if status.get("state") != "running":
        return False
    try:
        return now - datetime.fromisoformat(str(status["updatedAt"]).replace("Z", "+00:00")) < STALE
    except (KeyError, ValueError, TypeError):
        return True


def merged(remote, out):
    """{storage key: new content} for the files that change. Photos no longer in the catalog are left out."""
    known = {entry["id"] for entry in remote.get_json("state/catalog.json", [])}
    if not known:
        raise ValueError("the storage has no catalog")
    files = {}

    rows = {pid: row for pid, row in descriptions.load(out / "descriptions.json")["photos"].items() if pid in known}
    if rows:
        store = remote.get_json("state/descriptions.json") or {"version": 1, "photos": {}}
        for pid, row in rows.items():
            old = store["photos"].get(pid)
            if not old or (descriptions.RANK[row["src"]], row.get("at", "")) >= (descriptions.RANK.get(old.get("src"), 0), old.get("at", "")):
                store["photos"][pid] = row
        files["state/descriptions.json"] = store

    events = _read(out / "events.json")
    if events:
        kept = [{**e, "photos": [pid for pid in e["photos"] if pid in known]} for e in events["events"]]
        files["state/events.json"] = {**events, "events": [e for e in kept if e["photos"]]}

    places = _read(out / "places.json")
    if places:
        store = remote.get_json("state/places.json") or {"version": 1, "photos": {}}
        store["photos"].update({pid: row for pid, row in places["photos"].items() if pid in known})
        files["state/places.json"] = store
    diary = _read(out / "diary.json")
    if diary and diary["entries"]:
        files["state/diary.json"] = diary
    return {key: value for key, value in files.items() if remote.get_json(key) != value}


def main(argv=None, remote=None, now=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=OUT, help="folder with the results")
    parser.add_argument("--write", action="store_true", help="send them; without this nothing is changed")
    args = parser.parse_args(argv)
    remote = remote or open_remote()
    now = now or datetime.now(timezone.utc)

    if _scan_running(remote, now):
        print("a scan is running and would overwrite the results; try again when it is done")
        return 1
    files = merged(remote, args.out)
    for key, value in files.items():
        print(f"{Path(key).stem}: {len(value.get('photos') or value.get('events') or value.get('entries') or [])} rows")
    if not files:
        print("nothing to send")
        return 0
    if not args.write:
        print("nothing sent; add --write to send")
        return 0

    saved = args.out / "live_backup" / now.strftime("%Y%m%d-%H%M%S")
    saved.mkdir(parents=True)
    for key in files:
        current = remote.get(key)
        if current is not None:
            (saved / Path(key).name).write_bytes(current)
    for key, value in files.items():
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        remote.put(key, payload, "application/json")
        if remote.get(key) != payload:
            print("a file did not arrive whole; run this again")
            return 1
    remote.put_json(MARKER, {"at": now.isoformat(timespec="seconds")})
    if getattr(remote, "budget", None):
        remote.budget.save()
    print(f"sent {len(files)} files; the next scan rebuilds the site")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
