"""Meaning-search vectors for the photo descriptions: vectors.json, compared in the browser by js/meaning.js.

{"version": 1, "model": m, "dims": 256, "ids": [...], "hashes": [...], "data": base64 of int8 rows (unit vector * 127)}
A hash of each row's text means only changed photos are sent to the model again.
Logs carry counts and error types only, because run logs are public.
"""
import base64
import hashlib
import json
import math
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

MODEL = "@cf/google/embeddinggemma-2"
DIMS = 256   # must match functions/api/meaning.js
BATCH = 32
MAX_TEXT = 1500
MAX_PRINTED = 5
MAX_FAILURES = 3
ATTEMPTS = 4


def _words(value):
    return " ".join(value.split()) if isinstance(value, str) else ""


def _items(value):
    return [w for w in map(_words, value if isinstance(value, list) else []) if w]


def text_for(photo):
    """The document sent to the model, or "" when a photo has nothing beyond its scene. Never reads people."""
    event = photo.get("event")
    name = _words(event.get("name")) if isinstance(event, dict) else ""
    caption, place = _words(photo.get("alt")), _words(photo.get("place"))
    if not (caption or name or place):
        return ""
    parts = [caption, name, place, _words(photo.get("scene")).replace("-", " "),
             ", ".join(w.replace("-", " ") for w in _items(photo.get("activity"))),
             ", ".join(w.replace("-", " ") for w in _items(photo.get("objects"))),
             ", ".join(_items(photo.get("text"))[:MAX_PRINTED])]
    # The model's document prefix; queries use "task: search result | query: ".
    return f"title: {name or 'none'} | text: {'. '.join(p for p in parts if p)}"[:MAX_TEXT]


def _quantise(vector):
    """One int8 row of the unit vector; raises ValueError for an answer that cannot be used."""
    if not isinstance(vector, list) or len(vector) != DIMS:
        raise ValueError("wrong vector size")
    norm = math.hypot(*vector)
    if not math.isfinite(norm) or norm == 0:
        raise ValueError("unusable vector")
    return bytes(round(x / norm * 127) & 0xFF for x in vector)


def _load(path, model):
    """{photo id: (hash, row)} from the last run; empty if the file is missing, damaged or from another model."""
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
        if (old["version"], old["model"], old["dims"]) != (1, model, DIMS):
            return {}
        data = base64.b64decode(old["data"], validate=True)
        if len(data) != len(old["ids"]) * DIMS or len(old["hashes"]) != len(old["ids"]):
            return {}
        return {pid: (old["hashes"][i], data[i * DIMS:(i + 1) * DIMS]) for i, pid in enumerate(old["ids"])}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def update(photos, path, embed, model=MODEL):
    """Bring vectors.json up to date; returns how many photos were embedded. A failed batch is retried next run."""
    path = Path(path)
    old = _load(path, model)
    rows, todo = {}, []
    for photo in photos:
        pid, text = photo["id"], text_for(photo)
        if not text:
            continue
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
        # A changed photo keeps its old row (and old hash) until the new one arrives.
        rows[pid] = old.get(pid)
        if not rows[pid] or rows[pid][0] != digest:
            todo.append((pid, digest, text))

    done, failures = 0, 0
    for start in range(0, len(todo), BATCH):
        batch = todo[start:start + BATCH]
        try:
            answers = embed([text for _, _, text in batch])
            if len(answers) != len(batch):
                raise ValueError("wrong number of vectors")
            fresh = {pid: (digest, _quantise(v)) for (pid, digest, _), v in zip(batch, answers)}
        except Exception as error:   # search by meaning is optional: it must never stop the scan
            print(f"vectors: batch failed ({type(error).__name__})")
            failures += 1
            if failures >= MAX_FAILURES:
                break
            continue
        rows.update(fresh)
        done += len(fresh)
        failures = 0

    ids = [pid for pid, row in rows.items() if row]
    out = {"version": 1, "model": model, "dims": DIMS, "ids": ids, "hashes": [rows[pid][0] for pid in ids],
           "data": base64.b64encode(b"".join(rows[pid][1] for pid in ids)).decode()}
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)
    print(f"vectors: {done} embedded, {len(todo) - done} left, {len(ids)} stored")
    return done


def cloudflare_embed(texts):
    """Workers AI over REST, for the scan (the site uses its AI binding instead)."""
    account, token = os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"]
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{MODEL}",
        data=json.dumps({"input": list(texts), "dimensions": DIMS}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    for attempt in range(ATTEMPTS):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                answer = json.load(response)
            break
        except urllib.error.HTTPError as error:
            if attempt == ATTEMPTS - 1 or not (error.code == 429 or error.code >= 500):
                raise
            time.sleep(2 ** attempt)
    if not answer.get("success"):
        raise ValueError("request refused")
    return [item["embedding"] for item in sorted(answer["result"]["data"], key=lambda item: item["index"])]
