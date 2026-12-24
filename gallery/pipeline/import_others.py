"""Add people of other batches from a folder of <reg_no>.jpg portraits. Only admins ever see them.

  python import_others.py <folder>                    only print what would change (in gallery/data)
  python import_others.py <folder> --write            add them to gallery/data
  python import_others.py <folder> --storage --write  add them to the private storage the GitHub scan reads

Then run the scan with "rematch" ticked, or locally faces.py refs, faces.py match and build.py.
A number that is already a known student is left alone. Output is counts only: this repo's logs are public.
"""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import re

from PIL import Image

from people_store import DATA
from remote import QuotaDeferred, open_remote
from send_results import _scan_running

MANIFEST = "state/manifest/state.json"


def _image(path):
    try:
        with Image.open(path) as image:
            image.verify()
        return image.format == "JPEG"
    except Exception:
        return False


def plan(folder, read):
    """read(name) -> bytes of a state file, or None. Returns (files to write, counts)."""
    def load(name, default):
        data = read(name)
        return default if data is None else json.loads(data.decode("utf-8"))

    meta = load("people_meta.json", {})
    known = {p["reg_no"] for p in meta.values() if not p.get("hidden") and p.get("reg_no")}
    known |= {p["reg_no"] for p in load("extra_students.json", [])}
    rows = {r["reg_no"]: r for r in load("extra_others.json", [])}
    counts = dict(new=0, replaced=0, unchanged=0, known_student=0, invalid=0)
    files, listed = {}, len(rows)
    for path in sorted(Path(folder).glob("*.jpg")):
        reg = path.stem
        if not re.fullmatch(r"\d{4,6}", reg) or not _image(path):
            counts["invalid"] += 1
        elif reg in known:
            counts["known_student"] += 1
        else:
            data = path.read_bytes()
            stored = read(f"extra_refs/{reg}.jpg") == data   # sent by a run that was cut off
            if stored and reg in rows:
                counts["unchanged"] += 1
                continue
            counts["replaced" if reg in rows else "new"] += 1
            rows.setdefault(reg, {"reg_no": reg})
            if not stored:
                files[f"extra_refs/{reg}.jpg"] = data
    if files or len(rows) != listed:   # last, so a row is never saved without its portrait
        files["extra_others.json"] = json.dumps([rows[reg] for reg in sorted(rows)], ensure_ascii=False).encode("utf-8")
    return files, counts


def main(argv=None, remote=None, now=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--storage", action="store_true", help="work on the private storage instead of --data")
    parser.add_argument("--write", action="store_true", help="make the changes; without this nothing is changed")
    args = parser.parse_args(argv)
    if not args.folder.is_dir():
        parser.error("the folder does not exist")
    if args.storage:
        remote = remote or open_remote()
        if _scan_running(remote, now or datetime.now(timezone.utc)):
            print("a scan is running; try again when it is done")
            return 1
        read = lambda name: remote.get("state/" + name)
    else:
        read = lambda name: (args.data / name).read_bytes() if (args.data / name).is_file() else None
    files, counts = plan(args.folder, read)
    print(", ".join(f"{key} {value}" for key, value in counts.items()))
    if not files or not args.write:
        print("nothing changed" + ("" if args.write or not files else "; add --write to make the changes"))
        return 0
    if args.storage:
        try:
            remote.put_many([("state/" + name, data, "application/json" if name.endswith(".json") else "image/jpeg")
                             for name, data in files.items()])
            sent = {name: hashlib.sha1(data).hexdigest() for name, data in files.items()}
            remote.put_json(MANIFEST, {**remote.get_json(MANIFEST, {}), **sent})   # or the next scan sends them again
        except QuotaDeferred:
            print("the daily storage write limit is reached; run this again tomorrow")
            return 1
        finally:
            if getattr(remote, "budget", None):
                remote.budget.save()
    else:
        for name, data in files.items():
            (args.data / name).parent.mkdir(parents=True, exist_ok=True)
            (args.data / name).write_bytes(data)
    print(f"written: {len(files)} files")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
