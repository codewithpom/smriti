"""One store for AI photo descriptions: data/descriptions.json = {"version": 1, "photos": {<photo id>: row}}.

row = {src, model, at, caption, event, activity[], objects[], text[], setting, place}
src is "antigravity" (run by hand, better) or "open" (small model inside the scan). An open row never replaces an
antigravity row. The open model invents writing and events, so those two fields are always dropped from its rows.
"""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

RANK = {"open": 1, "antigravity": 2}
LISTS = {"activity": 12, "objects": 20, "text": 20}
LINES = {"caption": 500, "event": 100, "place": 80}


def _line(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def _list(value, limit):
    value = [value] if isinstance(value, str) else value if isinstance(value, list) else []
    out, seen = [], set()
    for item in value:
        item = _line(item, 160)
        if item and item.lower() not in seen:
            seen.add(item.lower())
            out.append(item)
    return out[:limit]


def clean(raw, src):
    """Turn untrusted model output into a safe row, or None when it has no caption."""
    if src not in RANK:
        raise ValueError("unknown description source")
    if not isinstance(raw, dict):
        return None
    row = {k: _line(raw.get(k), n) for k, n in LINES.items()}
    row.update({k: _list(raw.get(k), n) for k, n in LISTS.items()})
    setting = _line(raw.get("setting"), 10).lower()
    row["setting"] = setting if setting in ("indoor", "outdoor") else ""
    if src == "open":
        row["event"], row["text"] = "", []
    return row if row["caption"] else None


def load(path):
    path = Path(path)
    if not path.exists():
        return {"version": 1, "photos": {}}
    store = json.loads(path.read_text(encoding="utf-8"))
    if store.get("version") != 1 or not isinstance(store.get("photos"), dict):
        raise ValueError("unknown descriptions file")
    return store


def save(path, store):
    """Atomic, so a stopped run never leaves half a file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(store, ensure_ascii=False, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def merge(store, raw_rows, src, model):
    """Add rows in place; returns how many were taken. A lower-ranked source never replaces a higher one."""
    at, taken = datetime.now(timezone.utc).isoformat(timespec="seconds"), 0
    for pid, raw in raw_rows.items():
        row = clean(raw, src)
        old = store["photos"].get(pid)
        if row is None or (old and RANK.get(old.get("src"), 0) > RANK[src]):
            continue
        store["photos"][pid] = {"src": src, "model": model, "at": at, **row}
        taken += 1
    return taken


def fields_for(row, legacy):
    """The photo fields the site reads. legacy = the photo's older tags (may be {}). An open row only fills gaps."""
    old = {"alt": legacy.get("alt") or "", "activity": _list(legacy.get("activity"), 50),
           "objects": _list(legacy.get("objects"), 50), "text": _list(legacy.get("text"), 50)}
    if not row:
        return old
    if row["src"] == "open" and old["alt"]:
        return old
    out = {"alt": row["caption"], "activity": row["activity"], "objects": row["objects"],
           "text": _list(row["text"] + old["text"], 50)}
    if row["src"] == "open":
        out.update({key: out[key] or old[key] for key in ("activity", "objects")})
    for key in ("setting", "place"):
        if row.get(key):
            out[key] = row[key]
    return out
