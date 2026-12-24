"""Describe photos with the Antigravity CLI (agy). Run by hand on the owner's PC; results go to the shared store.

Photos are copied in small batches into a temp folder, so the model only sees the photos of its batch.
Each finished batch is saved at once, so a stopped run resumes where it left off.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import descriptions

PROMPT = (
    "Look at every .jpg file in the current directory by opening the image itself. "
    "Do not modify or create files, do not use the web, do not upload the images anywhere, "
    "and do not run reverse image search. "
    "Background: the photos are from a boys' residential school in India and its trips. "
    "Common places there are classroom, prayer hall, auditorium stage, dining hall, playground, "
    "hostel, corridor, courtyard, garden and library. Use this background only to name what is visible. "
    "Do not name the school. "
    "For each image give: caption (one or two plain sentences saying what is visibly happening), "
    "event (a short name, or an empty string if not clear), activity (list), objects (list), "
    "text (list of text readable in the image, copied exactly), setting (indoor or outdoor), "
    "place (what kind of place, or an empty string). "
    "Describe only what you can see. Never guess names, religion, caste, health or exact ages of people. "
    "If unsure, leave the field empty. "
    "Print only one JSON object mapping file name to these fields. No other text."
)

PRINT_SECONDS = 180  # agy's own limit, passed as --print-timeout
RUN_TIMEOUT = 240  # our hard limit on the whole process
SAFE_ID = re.compile(r"[A-Za-z0-9_-]+")


def command(model, seconds):
    return ["agy", "-p", PROMPT, "--model", model, "--sandbox", "--dangerously-skip-permissions",
            "--print-timeout", f"{seconds}s"]


def todo(photos, store, folder):
    """Ids with a jpg in folder and no antigravity row. Photos without alt text come first."""
    folder = Path(folder)
    done = {pid for pid, row in store.get("photos", {}).items() if row.get("src") == "antigravity"}
    seen, missing_alt, has_alt = set(), [], []
    for photo in photos:
        pid = photo.get("id")
        if not isinstance(pid, str) or not SAFE_ID.fullmatch(pid) or pid in seen or pid in done:
            continue
        if not (folder / f"{pid}.jpg").is_file():
            continue
        seen.add(pid)
        (has_alt if photo.get("alt") else missing_alt).append(pid)
    return missing_alt + has_alt


def parse_output(text, ids):
    """Find the first JSON object in the output and keep only rows for the expected ids."""
    if not isinstance(text, str):
        return {}
    decoder, wanted = json.JSONDecoder(), set(ids)
    for start, ch in enumerate(text):
        if ch != "{":
            continue
        try:
            obj, _ = decoder.raw_decode(text, start)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        out = {}
        for name, row in obj.items():
            pid = name[:-4] if name.lower().endswith(".jpg") else name
            if pid in wanted and isinstance(row, dict):
                out[pid] = row
        return out
    return {}


def _run_agy(cmd, cwd, timeout):
    exe = shutil.which("agy")
    if not exe:
        raise FileNotFoundError("agy is not on PATH")
    # stdin=DEVNULL: agy waits forever for input otherwise
    result = subprocess.run([exe, *cmd[1:]], cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=timeout, encoding="utf-8", errors="replace", check=False)
    return result.stdout


def run(photos, folder, store_path, model, workers=4, batch=5, max_failures=6, runner=_run_agy):
    folder, store_path = Path(folder), Path(store_path)
    store = descriptions.load(store_path)
    pending = todo(photos, store, folder)
    batches = [pending[i:i + batch] for i in range(0, len(pending), batch)]
    lock, stop = threading.Lock(), threading.Event()
    state = {"next": 0, "attempted": 0, "done": 0, "failed": 0, "streak": 0, "batches": 0}
    errors = []

    def take():
        with lock:
            if stop.is_set() or state["next"] >= len(batches):
                return None
            state["next"] += 1
            return batches[state["next"] - 1]

    def process(ids):
        rows = {}
        try:
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:  # Windows may still hold the emptied folder
                for pid in ids:
                    shutil.copy2(folder / f"{pid}.jpg", Path(tmp) / f"{pid}.jpg")
                rows = parse_output(runner(command(model, PRINT_SECONDS), tmp, RUN_TIMEOUT), ids)
        except Exception as exc:  # only the error type is printed: logs are public
            print(f"batch failed: {type(exc).__name__}")
        with lock:
            state["attempted"] += len(ids)
            state["batches"] += 1
            if rows:
                taken = descriptions.merge(store, rows, "antigravity", model)
                descriptions.save(store_path, store)
                state["done"] += taken
                state["failed"] += len(ids) - taken
                state["streak"] = 0
            else:
                state["failed"] += len(ids)
                state["streak"] += 1
                if state["streak"] >= max_failures:
                    stop.set()  # likely a usage limit: stop launching new batches
            left = len(pending) - state["attempted"]
            print(f"batches {state['batches']}, described {state['done']}, failed {state['failed']}, left {left}")

    def worker():
        while True:
            ids = take()
            if ids is None:
                return
            try:
                process(ids)
            except Exception as exc:  # e.g. the store could not be saved
                with lock:
                    errors.append(type(exc).__name__)
                stop.set()
                return

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(max(1, workers))]
    for t in threads:
        t.start()
    for t in threads:
        while t.is_alive():
            t.join(0.5)  # short waits so Ctrl+C reaches the main thread
    if errors:
        raise RuntimeError(f"batch worker stopped: {errors[0]}")
    return {"done": state["done"], "failed": state["failed"], "stopped": stop.is_set(),
            "left": len(pending) - state["attempted"]}


def main(argv=None):
    here = Path(__file__).resolve().parent / "out"
    parser = argparse.ArgumentParser(description="Describe photos with the Antigravity CLI.")
    parser.add_argument("--photos-json", type=Path, default=here / "photos.json")
    parser.add_argument("--folder", type=Path, default=here / "photos")
    parser.add_argument("--store", type=Path, default=here / "descriptions.json")
    parser.add_argument("--model", default="gemini-4-hydrogen-low")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--batch", type=int, default=5)
    parser.add_argument("--limit", type=int, default=0, help="stop after this many photos (0 = all)")
    args = parser.parse_args(argv)

    if not shutil.which("agy"):
        print("agy is not on PATH")
        return 1
    data = json.loads(args.photos_json.read_text(encoding="utf-8"))
    photos = data.get("photos") if isinstance(data, dict) else data
    if not isinstance(photos, list):
        print("photos file has no photo list")
        return 1

    ids = todo(photos, descriptions.load(args.store), args.folder)
    if args.limit > 0:
        ids = ids[:args.limit]
    print(f"to describe: {len(ids)}")
    if not ids:
        return 0
    try:
        result = run([{"id": pid, "alt": ""} for pid in ids], args.folder, args.store, args.model,
                     workers=args.workers, batch=args.batch)
    except KeyboardInterrupt:
        print("interrupted; finished batches are saved")
        return 130
    print(f"done {result['done']}, failed {result['failed']}, left {result['left']}, stopped {result['stopped']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
