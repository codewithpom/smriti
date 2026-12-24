"""Build a deployable copy of the gallery data with unguessable image names.

  python pipeline/obfuscate.py --src <dir with data/ and img/> --out <empty dir>

Writes <out>/data/*.json with every image path rewritten and <out>/img/<hash>.<ext> with only the
images those files reference. The hash is HMAC-SHA256(key, original relative path), so the original
id can't be turned into a URL without the key. The key lives in pipeline/.secrets/img-key.txt
(gitignored, created on first run) so names stay stable between deploys and browser caches keep working.
Nothing here prints file names or people.
"""
import argparse
import hashlib
import hmac
import json
import re
import secrets
import shutil
import sys
from pathlib import Path

DATA_FILES = ("photos", "people", "graph", "questions", "clusters", "pending", "vectors", "diary", "others")
# Only paths the pipeline itself writes. Captions and printed text pass through here too, and a crafted
# "img/../.secrets/key" in one of them must stay plain text, never become a file that gets published.
IMAGE_PATH = re.compile(r"img/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:webp|jpe?g|png)")
KEY_FILE = Path(__file__).resolve().parent / ".secrets" / "img-key.txt"


def load_key():
    if not KEY_FILE.exists():
        KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        KEY_FILE.write_text(secrets.token_hex(32), encoding="utf-8")
    return KEY_FILE.read_text(encoding="utf-8").strip().encode()


def hashed(key, rel):
    return "img/" + hmac.new(key, rel.encode(), hashlib.sha256).hexdigest()[:24] + Path(rel).suffix.lower()


def walk(obj, fn):
    if isinstance(obj, dict):
        return {k: walk(v, fn) for k, v in obj.items()}
    if isinstance(obj, list):
        return [walk(v, fn) for v in obj]
    return fn(obj) if isinstance(obj, str) else obj


def copy_portraits(people, img_dir, out_dir):
    """Copy renamed portraits to out_dir, the URL the app loads them from.

    img/ is cached by browsers for good (see _headers), but a portrait can be replaced under the
    same name. js/util.js maps img/<hash> to avatars/<hash> for portraits.
    """
    for person in people:
        match = re.fullmatch(r"img/([0-9a-f]{24}\.[a-z]+)", person.get("avatar") or "")
        if match and (Path(img_dir) / match[1]).is_file():
            Path(out_dir).mkdir(parents=True, exist_ok=True)
            shutil.copyfile(Path(img_dir) / match[1], Path(out_dir) / match[1])


def build(src, out, key, require_files=True):
    src, out = Path(src), Path(out)
    mapping, missing = {}, set()

    def remap(value):
        if not IMAGE_PATH.fullmatch(value) or ".." in value:
            return value
        if value not in mapping:
            exists = (src / value).is_file()
            if exists or not require_files:
                mapping[value] = hashed(key, value)
            else:
                missing.add(value)
                return value
        return mapping[value]

    (out / "data").mkdir(parents=True, exist_ok=True)
    (out / "img").mkdir(parents=True, exist_ok=True)
    for name in DATA_FILES:
        p = src / "data" / f"{name}.json"
        if not p.exists():
            continue
        data = walk(json.loads(p.read_text(encoding="utf-8")), remap)
        (out / "data" / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for old, new in mapping.items():
        if (src / old).is_file():
            shutil.copyfile(src / old, out / new)
    people = out / "data" / "people.json"
    if people.is_file():
        copy_portraits(json.loads(people.read_text(encoding="utf-8")), out / "img", out / "avatars")
    return len(mapping), len(missing)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    if any(Path(a.out).glob("*")):
        sys.exit("--out must be empty")
    n, missing = build(a.src, a.out, load_key())
    print(f"images renamed: {n}, referenced but missing on disk: {missing}")
