"""Incremental storage-backed photo scan entrypoint."""
import argparse
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
import re
from pathlib import Path
import shutil
import sys
import tempfile
import traceback
from datetime import datetime, timezone

from PIL import Image, ImageOps

import assets
import build
import catalog as catalog_mod
import dedupe
import describe_open
import faces
import obfuscate
import people_store
import vectors
from remote import SITE_JSON, STATE_ALLOWLIST, QuotaDeferred, migrate, open_remote, supports_originals, usage

PIPE = Path(__file__).resolve().parent
GALLERY = PIPE.parent
DATA = GALLERY / "data"
SRC = Path(os.environ.get("RKMV_SOURCE", GALLERY.parent / "sorted"))
PEOPLE = Path(os.environ.get("RKMV_PEOPLE", GALLERY.parent / "hello" / "data"))
run_faces = faces
FX_KEY = "state/fx.tar.gz"
FB_ARCHIVE_KEY = "state/fb_archive.sqlite3"


def now():
    return datetime.now(timezone.utc).isoformat()


# The open model takes one to three minutes a photo; anything over the limit waits for the next Antigravity run.
DESCRIBE_LIMIT = 40
DESCRIBE_SECONDS = 1800


def _safe_print(text):
    print(text, flush=True)


def _pipeline_output(verbose, function, *args, **kwargs):
    stream = io.StringIO()
    with redirect_stdout(stream):
        result = function(*args, **kwargs)
    if verbose:
        print(stream.getvalue(), end="")
    return result


REBUILD = "state/rebuild.json"


def _forget_removed(catalog):
    """What was read from a photo goes when the photo does."""
    kept = {entry["id"] for entry in catalog}
    for name in ("descriptions.json", "places.json"):
        path = DATA / name
        if not path.exists():
            continue
        store = json.loads(path.read_text(encoding="utf-8"))
        rows = {pid: row for pid, row in store["photos"].items() if pid in kept}
        if len(rows) != len(store["photos"]):
            path.write_text(json.dumps({**store, "photos": rows}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _status(remote, state, stage, step, steps, started, counts=None):
    old = remote.get_json("status/scan.json", {})
    if old.get("stage") != stage or old.get("state") != state:
        remote.put_json("status/scan.json", {"state": state, "stage": stage, "step": step, "steps": steps,
                         "startedAt": started, "updatedAt": now(), "queuedAt": old.get("queuedAt"),
                         "runUrl": os.environ.get("GITHUB_SERVER_URL", "") + "/" + os.environ.get("GITHUB_REPOSITORY", "") + "/actions/runs/" + os.environ.get("GITHUB_RUN_ID", ""),
                         "counts": counts or {"new": 0, "duplicates": 0, "faces": 0, "published": 0}})
        counts = counts or {}
        _safe_print(f"stage {stage}: new={counts.get('new', 0)} duplicates={counts.get('duplicates', 0)} "
                    f"faces={counts.get('faces', 0)} published={counts.get('published', 0)}")


def _pull(remote, keep=()):
    PEOPLE.mkdir(parents=True, exist_ok=True)
    remote.unpack_get("state/people.tar.gz", PEOPLE)
    remote.pull_dir("people/", PEOPLE)
    DATA.mkdir(parents=True, exist_ok=True)
    keys = [key for key, _ in remote.ls("state/")]
    for key in keys:
        rel = key[len("state/"):]
        if key not in keep and any(Path(rel).match(pattern) or ("/**" in pattern and rel.startswith(pattern.split("/**")[0] + "/")) for pattern in STATE_ALLOWLIST):
            target = DATA / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            payload = remote.get(key)
            if payload is not None:
                target.write_bytes(payload)


def _fingerprint(folder):
    return {path.relative_to(folder).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in folder.rglob("*") if path.is_file()}


class _FaceCache:
    """state/fx.tar.gz is over 100 MB, so it moves only when a step needs it."""

    def __init__(self, remote):
        self.remote = remote
        self.before = None   # None until fetched; an unfetched cache is never uploaded

    def fetch(self):
        if self.before is not None:
            return
        found = self.remote.unpack_get(FX_KEY, DATA / "fx")
        self.before = _fingerprint(DATA / "fx") if found else {}

    def save(self):
        if self.before is not None and _fingerprint(DATA / "fx") != self.before:
            self.remote.pack_put(FX_KEY, DATA / "fx")


def _facebook_status(remote, state, added):
    remote.put_json("status/facebook.json", {"state": state, "added": added, "at": now()})


def _fetch_facebook(remote, verbose):
    """Run the saved Facebook check. Returns the new photo paths and whether the download archive changed.
    A failure is reported in status/facebook.json and never fails the scan."""
    cookie_path = PIPE / ".fb-cookies.txt"
    archive = DATA / "fb_archive.sqlite3"
    stored = None
    before = set((SRC / "facebook").glob("*.jpg"))
    state = "failed"
    try:
        cookies = remote.get("secrets/fb-cookies.txt")
        url = remote.get("secrets/fb-url.txt")
        if not cookies or not url:
            # Written only on a change, to save storage writes on every daily run.
            if remote.get_json("status/facebook.json", {}).get("state") != "not_set_up":
                _facebook_status(remote, "not_set_up", 0)
            return [], False
        stored = remote.get(FB_ARCHIVE_KEY)
        DATA.mkdir(parents=True, exist_ok=True)
        if stored is not None:
            archive.write_bytes(stored)
        cookie_path.write_bytes(cookies)
        text_url = url.decode().strip()
        print(f"::add-mask::{text_url}")
        for line in cookies.decode(errors="ignore").splitlines():
            parts = line.split("\t")
            if len(parts) >= 7 and parts[6]:
                print(f"::add-mask::{parts[6]}")
        from ingest_facebook import main as facebook_main
        code = _pipeline_output(verbose, facebook_main, ["--url", text_url, "--cookies", str(cookie_path), "--dest", str(SRC), "--archive", str(archive), "--limit", "300", "--sleep", "3-7", "--stop-after-known", "20"])
        if code == 0:
            state = "ok"
    except QuotaDeferred:
        raise
    except Exception as error:
        # Only the type: the message may hold the page address or cookies.
        _safe_print(f"facebook check failed: {type(error).__name__}")
    finally:
        cookie_path.unlink(missing_ok=True)
    added = sorted(set((SRC / "facebook").glob("*.jpg")) - before)
    _facebook_status(remote, state, len(added))
    _safe_print(f"facebook check: state={state} added={len(added)}")
    changed = archive.is_file() and archive.read_bytes() != stored
    if changed and state == "failed" and not added:
        # Nothing was saved, so forget what this attempt marked as downloaded: the next check tries again.
        if stored is None:
            archive.unlink()
        else:
            archive.write_bytes(stored)
        changed = False
    return added, changed


IMPORT_PREFIX = "import/facebook/"


def _import_entries(remote, known, folder):
    """A hand-checked batch sent from a PC: fb-*.jpg plus names.json, which is sent last.
    Returns catalog entries for the new photos and the storage keys to delete afterwards."""
    keys = [key for key, _ in remote.ls(IMPORT_PREFIX)]
    if IMPORT_PREFIX + "names.json" not in keys:
        return [], []
    with tempfile.TemporaryDirectory() as tmp:
        remote.pull_dir(IMPORT_PREFIX, tmp)
        checked = json.loads((Path(tmp) / "names.json").read_text(encoding="utf-8"))
        folder.mkdir(parents=True, exist_ok=True)
        entries, names = [], {}
        for name, faces_named in sorted(checked.items()):
            source = Path(tmp) / name
            if not re.fullmatch(r"fb-[0-9a-f]{12}\.jpg", name) or not source.is_file():
                raise RuntimeError("incomplete import")
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            path = folder / name
            shutil.copy2(source, path)
            info = dedupe.image_info(path)
            if (dedupe.find_match(info, known) or ("",))[0] == "duplicate":   # burst shots are only "similar": kept
                continue
            entry = catalog_mod.entry_for(path, f"facebook/{name}", "facebook",
                                          {"sha": info["sha"], "upload_sha": digest, "ph": info["ph"], "pending": False})
            entries.append(entry)
            names[entry["id"]] = faces_named
            known.append({**info, "id": entry["id"]})
    target = DATA / "import_names.json"
    previous = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
    target.write_text(json.dumps({**previous, **names}), encoding="utf-8")
    return entries, keys


def _normalise(data, path):
    with Image.open(io.BytesIO(data)) as source:
        date = None
        try:
            date = source.getexif().get(36867)
            date = datetime.strptime(str(date), "%Y:%m:%d %H:%M:%S").date().isoformat() if date else None
        except ValueError:
            date = None
        rgb = ImageOps.exif_transpose(source).convert("RGB")
        clean = Image.new("RGB", rgb.size)
        clean.paste(rgb)
        clean.save(path, "JPEG", quality=92)
    return date


def _uploader(key):
    return key.split("/")[1] if key.count("/") >= 2 else ""


def _raw_original_type(data):
    """Return a safe extension and MIME type for an immutable source upload."""
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "image/webp"
    return "bin", "application/octet-stream"


def _add_new_staff(incoming):
    """Create staff added from Review before their answers are applied: build.py needs every named person in people_meta."""
    renamed = {}
    for person in incoming.pop("staff", []):
        try:
            renamed[person["id"]] = people_store.add_staff(DATA, person["name"])["id"]
        except ValueError:
            continue
    known = people_store.load(DATA / "people_meta.json", {})
    faces_in = incoming.get("faces", {})
    for key, pid in list(faces_in.items()):
        pid = renamed.get(pid, pid)
        if pid.startswith("STAFF_N_") and pid not in known:
            del faces_in[key]
        else:
            faces_in[key] = pid


def _merge_corrections(remote):
    """Merge the legacy review/corrections.json, then review/corrections/*.json in key order (later wins).
    Returns the storage keys that were used, so the caller deletes only what it has read."""
    keys = ["review/corrections.json"] + sorted(key for key, _ in remote.ls("review/corrections/") if key.endswith(".json"))
    path = DATA / "corrections.json"
    current = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    used = []
    for key in keys:
        payload = remote.get(key)
        if payload is None:
            continue
        used.append(key)
        try:
            incoming = json.loads(payload.decode("utf-8"))
        except ValueError:
            continue
        if not isinstance(incoming, dict):
            continue
        students = incoming.pop("students", [])
        for student in students if isinstance(students, list) else []:
            if not isinstance(student, dict):
                continue
            try:
                people_store.add_person(DATA, student.get("reg_no"), student.get("name", ""), student.get("batch"))
            except ValueError:
                continue
        _add_new_staff(incoming)
        for field, value in incoming.items():
            if isinstance(value, dict):
                current.setdefault(field, {}).update(value)
            elif isinstance(value, list):
                current[field] = list(dict.fromkeys(current.get(field, []) + value))
            else:
                current[field] = value
    if used:
        # "keep_hidden": other-batch people named by the admin, who must stay visible to admins only.
        people_store.reveal(DATA, set(current.get("faces", {}).values()) - set(current.get("keep_hidden", [])))
        path.write_text(json.dumps(current, ensure_ascii=False), encoding="utf-8")
    return used


def _apply_reviews(remote, catalog, statuses, fx=None):
    changed = False
    kept = []
    deleted_images = []
    deleted_reviews = []
    marker_keys = {key for key, _ in remote.ls("review/") if not key.startswith("review/corrections")}
    batch_keys = sorted(key for key in marker_keys if key.startswith("review/batches/"))
    batch_actions = {}
    batch_upload_actions = {}
    batch_targets = []
    catalog_ids = {entry.get("id") for entry in catalog}
    for batch_key in batch_keys:
        marker = remote.get_json(batch_key)
        photos = marker.get("photos") if isinstance(marker, dict) else None
        upload_keys = marker.get("uploadKeys", []) if isinstance(marker, dict) else None
        if (not isinstance(marker, dict) or marker.get("action") != "approve" or not isinstance(photos, list)
                or not isinstance(upload_keys, list) or (not photos and not upload_keys)
                or any(not isinstance(photo, str) or not re.fullmatch(r"p[0-9a-f]{8}", photo) for photo in photos)
                or any(not isinstance(upload_key, str) or not re.fullmatch(r"pending/[A-Za-z0-9_-]{1,128}/(?:[a-f0-9]{64}/)?[0-9]+-[A-Za-z0-9-]+\.(?:jpg|png|webp)", upload_key) for upload_key in upload_keys)):
            continue
        photos = set(photos)
        batch_targets.append((batch_key, photos))
        for photo in photos:
            previous = batch_actions.get(photo)
            if previous is None or str(marker.get("at", "")) >= str(previous.get("at", "")):
                batch_actions[photo] = marker
        for upload_key in upload_keys:
            previous = batch_upload_actions.get(upload_key)
            if previous is None or str(marker.get("at", "")) >= str(previous.get("at", "")):
                batch_upload_actions[upload_key] = marker
    for entry in catalog:
        key = f"review/{entry['id']}.json"
        marker = remote.get_json(key) if key in marker_keys and not key.startswith("review/batches/") else None
        batch_marker = batch_actions.get(entry["id"])
        upload_marker = batch_upload_actions.get(entry.get("upload_key"))
        if upload_marker and (not marker or str(upload_marker.get("at", "")) > str(marker.get("at", ""))):
            marker = upload_marker
        if batch_marker and (not marker or str(batch_marker.get("at", "")) > str(marker.get("at", ""))):
            marker = batch_marker
        if not marker or marker.get("action") not in ("approve", "reject"):
            kept.append(entry)
            continue
        changed = True
        uid = entry.get("uploader")
        item = {"key": entry.get("upload_key"), "photo": entry["id"], "at": now()}
        if marker["action"] == "approve":
            entry["pending"] = False
            item["state"] = "live"
            kept.append(entry)
        else:
            item["state"] = "rejected"
            if fx:
                fx.fetch()   # its saved face results must go too
            (DATA / "fx" / entry["id"]).unlink(missing_ok=True)
            for cache in (DATA / "fx").glob(f"*/{entry['id']}.json"):
                cache.unlink(missing_ok=True)
            for sub in ("thumb", "web"):
                rel = f"img/{sub}/{entry['id']}.webp"
                image_key = os.environ.get("IMG_KEY")
                storage_rel = obfuscate.hashed(image_key.encode(), rel) if image_key else rel
                (GALLERY / rel).unlink(missing_ok=True)
                deleted_images.append(storage_rel)
            if entry.get("name"):
                (SRC / "uploads" / entry["name"]).unlink(missing_ok=True)
            deleted_images.append(f"originals/uploads/{entry['name']}")
        if uid:
            statuses.setdefault(uid, []).append(item)
        if key in marker_keys:
            deleted_reviews.append(key)
    resolved_upload_keys = {item.get("key") for rows in statuses.values() for item in rows if item.get("key")}
    for batch_key, photos in batch_targets:
        batch = remote.get_json(batch_key, {})
        upload_keys = set(batch.get("uploadKeys", []))
        if photos.issubset(catalog_ids) and upload_keys.issubset(resolved_upload_keys):
            deleted_reviews.append(batch_key)
    return kept, changed, deleted_images, deleted_reviews


def _write_user_status(remote, statuses):
    for uid, updates in statuses.items():
        key = f"status/uploads/{uid}.json"
        previous = remote.get_json(key, {"items": []})
        rows = {row.get("key") or row.get("photo"): row for row in previous.get("items", [])}
        for row in updates:
            rows[row.get("key") or row.get("photo")] = row
        recent = sorted(rows.values(), key=lambda row: row.get("at", ""))[-200:]
        remote.put_json(key, {"items": recent})


def _copy_missing_images(remote, cache, dest):
    cache, dest = Path(cache), Path(dest)
    cache.mkdir(parents=True, exist_ok=True)
    dest.mkdir(parents=True, exist_ok=True)
    # A one-time recovery can contain thousands of static assets. Keep that
    # immutable baseline packed so restoring it fits the free KV write quota.
    baseline = remote.get_json("state/published-assets.json", None)
    copied_paths = set()
    baseline_paths = set()
    if baseline:
        version = baseline["sha256"]
        stamp = cache / ".baseline-version"
        paths = []
        for value in baseline["paths"]:
            path = Path(value)
            if path.is_absolute() or ".." in path.parts or "\\" in value or ":" in value:
                raise ValueError("unsafe baseline image path")
            paths.append(path)
            baseline_paths.add(path.as_posix())
        if not stamp.exists() or stamp.read_text() != version or any(not (cache / p).is_file() for p in paths):
            if not remote.unpack_get("state/published-assets.tar.gz", cache):
                raise RuntimeError("missing baseline image archive")
            stamp.write_text(version)
        for path in paths:
            target = dest / path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(cache / path, target)
            copied_paths.add(path.as_posix())
    image_manifest = remote.get_json("state/manifest/img.json", None)
    if image_manifest is not None and not isinstance(image_manifest, dict):
        raise ValueError("invalid image manifest")
    local_sizes = {p.relative_to(cache).as_posix(): p.stat().st_size for p in cache.rglob("*") if p.is_file()}
    for key, size in remote.ls("img/"):
        rel = key[4:]
        target = cache / rel
        expected_hash = image_manifest.get(rel) if image_manifest is not None and rel in baseline_paths else None
        if expected_hash is not None:
            if (not isinstance(expected_hash, str) or len(expected_hash) != 40
                    or any(c not in "0123456789abcdef" for c in expected_hash)):
                raise ValueError("invalid image manifest")
            cached_hash = hashlib.sha1(target.read_bytes()).hexdigest() if target.is_file() else None
            if cached_hash == expected_hash:
                data = None
            else:
                data = remote.get(key)
                if data is None or hashlib.sha1(data).hexdigest() != expected_hash:
                    raise ValueError("stored image does not match manifest")
        elif local_sizes.get(rel) != size:
            data = remote.get(key)
        else:
            data = None
        if data is not None:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        out = dest / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        if target.is_file():
            shutil.copyfile(target, out)
            copied_paths.add(rel)
    return len(copied_paths)


def data_versions(remote):
    """"photos:<hash>,...": tells the site which data is current without a storage read (functions/_shared/datafiles.js)."""
    files = ((name, remote.get(f"data/{name}.json")) for name in SITE_JSON)
    return ",".join(f"{name}:{hashlib.sha256(data).hexdigest()[:16]}" for name, data in files if data is not None)


def pages_config(env, web_files=""):
    """Build Pages config from PHOTOS_BACKEND, separate from pipeline STORAGE_BACKEND.

    Explicit PHOTOS_BACKEND lets migration scans read/write Firebase while the API
    stays on KV. Older direct callers without it retain the STORAGE_BACKEND choice.
    The repo's own wrangler.toml binds the public demo's KV and must never be used here."""
    safe = re.compile(r"^[A-Za-z0-9_./-]{1,128}$")
    values = {name: env.get(name, "") for name in ("PAGES_PROJECT", "FIREBASE_PROJECT_ID", "GITHUB_REPOSITORY")}
    values["PHOTOS_BACKEND"] = env.get("PHOTOS_BACKEND") or env.get("STORAGE_BACKEND") or "kv"
    values["SCAN_HOLD"] = env.get("SCAN_HOLD", "false").lower()
    values["UPLOAD_HOLD"] = env.get("UPLOAD_HOLD", "false").lower()
    values["FIREBASE_STORAGE_BUCKET"] = env.get("FIREBASE_STORAGE_BUCKET", "")
    values["LIVE_WORKER"] = env.get("LIVE_WORKER", "")
    if values["SCAN_HOLD"] not in ("true", "false"):
        raise SystemExit("missing or invalid setting: SCAN_HOLD")
    if values["UPLOAD_HOLD"] not in ("true", "false"):
        raise SystemExit("missing or invalid setting: UPLOAD_HOLD")
    if values["PHOTOS_BACKEND"] not in ("kv", "r2", "firebase", "b2"):
        raise SystemExit("missing or invalid setting: PHOTOS_BACKEND")
    store_name = {"kv": "CF_KV_NAMESPACE_ID", "r2": "R2_BUCKET", "firebase": "FIREBASE_STORAGE_BUCKET",
                  "b2": "B2_BUCKET"}[values["PHOTOS_BACKEND"]]
    values["STORE"] = env.get(store_name, "")
    if not values["STORE"]:
        raise SystemExit("missing or invalid setting: " + store_name)
    bad = [name for name, value in values.items() if value and not safe.match(value)]
    bad.extend(name for name in ("PAGES_PROJECT", "FIREBASE_PROJECT_ID", "GITHUB_REPOSITORY", "STORE")
               if not values[name])
    if bad:
        raise SystemExit("missing or invalid setting: " + ", ".join(bad))
    store = values["STORE"]
    binding = (["[[kv_namespaces]]", 'binding = "PHOTOS"', f'id = "{store}"'] if values["PHOTOS_BACKEND"] == "kv"
               else (["[[r2_buckets]]", 'binding = "PHOTOS"', f'bucket_name = "{store}"']
                     if values["PHOTOS_BACKEND"] == "r2" else []))
    lines = [f'name = "{values["PAGES_PROJECT"]}"', 'compatibility_date = "2026-11-06"', 'pages_build_output_dir = "public"', "",
             *binding, "", "[vars]", f'FIREBASE_PROJECT_ID = "{values["FIREBASE_PROJECT_ID"]}"',
             f'GITHUB_REPO = "{values["GITHUB_REPOSITORY"]}"',
             f'PHOTOS_BACKEND = "{values["PHOTOS_BACKEND"]}"',
             f'SCAN_HOLD = "{values["SCAN_HOLD"]}"',
             f'UPLOAD_HOLD = "{values["UPLOAD_HOLD"]}"']
    if values["FIREBASE_STORAGE_BUCKET"]:
        lines.append(f'FIREBASE_STORAGE_BUCKET = "{values["FIREBASE_STORAGE_BUCKET"]}"')
    if values["PHOTOS_BACKEND"] == "b2":
        endpoint = env.get("B2_ENDPOINT", "")
        if not safe.match(endpoint):
            raise SystemExit("missing or invalid setting: B2_ENDPOINT")
        lines.extend([f'B2_BUCKET = "{store}"', f'B2_ENDPOINT = "{endpoint}"'])
    if web_files:
        lines.append(f'WEB_FILES = "{web_files}"')
    lines.extend(["", "[ai]", 'binding = "AI"'])   # search by meaning (functions/api/meaning.js)
    if values["LIVE_WORKER"]:
        # Chat, games and Near You live in a separate Worker; Pages only binds its Durable Objects.
        for binding_name, class_name in (("HUB", "Hub"), ("TABLE", "Table"), ("NEAR", "Near")):
            lines.extend(["", "[[durable_objects.bindings]]", f'name = "{binding_name}"',
                          f'class_name = "{class_name}"', f'script_name = "{values["LIVE_WORKER"]}"'])
    return "\n".join(lines) + "\n"


MEDIA_LIMIT = 19_500   # a free Pages project holds 20,000 files


def media_projects(env):
    names = [name.strip() for name in env.get("MEDIA_PROJECTS", "").split(",") if name.strip()]
    if any(not re.fullmatch(r"[a-z0-9-]+", name) for name in names) or len(set(names)) != len(names):
        raise ValueError("invalid MEDIA_PROJECTS")
    return names


def split_media(dest, names):
    """Move the pictures out of the site into one folder per media project, chosen by name."""
    public = dest / "public"
    folders = [dest / "media" / name for name in names]
    for folder in folders:
        (folder / "img").mkdir(parents=True, exist_ok=True)
        shutil.copy2(GALLERY / "_headers", folder / "_headers")
    counts = [0] * len(names)
    for path in sorted((public / "img").iterdir()):
        if path.is_file() and re.fullmatch(r"[0-9a-f]{24}\.[a-z]+", path.name):
            index = int(path.name[:8], 16) % len(names)
            path.replace(folders[index] / "img" / path.name)
            counts[index] += 1
    if max(counts) > MEDIA_LIMIT:
        raise ValueError("a media project is full; add one to MEDIA_PROJECTS")
    (public / "js" / "media-hosts.js").write_text(
        f"export const MEDIA_HOSTS = {json.dumps(names)};\n", encoding="utf-8")


def publish_source(env):
    """Where a deploy reads from: storage, or a restored backup named by PUBLISH_FROM. Only the reading moves:
    the deployed site's storage settings still come from the environment."""
    folder = env.get("PUBLISH_FROM", "")
    if not folder:
        return open_remote()
    if not (Path(folder) / "data" / "photos.json").is_file():
        raise SystemExit("PUBLISH_FROM holds no gallery data")
    return open_remote(dict(env, STORAGE_BACKEND="local", STORAGE_LOCAL_DIR=folder))


def publish(remote, dest):
    """Lay out a Pages project: public/ (static site + obfuscated images), functions/, wrangler.toml.
    Data JSON is NOT copied: it names students and is served only by the login-checked Function."""
    dest = Path(dest)
    public = dest / "public"
    public.mkdir(parents=True, exist_ok=True)
    for name in ("index.html", "404.html", "_headers"):
        shutil.copy2(GALLERY / name, public / name)
    # WhatsApp and others only show a preview image given by a full address. It is filled in here so that
    # the private site's address stays out of the public repository.
    page = public / "index.html"
    host = os.environ.get("PAGES_PROJECT", "")
    if re.fullmatch(r"[a-z0-9-]+", host):
        page.write_bytes(page.read_bytes().replace(b'content="/icons/share.png"',
                                                   f'content="https://{host}.pages.dev/icons/share.png"'.encode()))
    for folder in ("css", "js"):
        shutil.copytree(GALLERY / folder, public / folder, dirs_exist_ok=True)
    # Tells crawlers what to skip. Optional, like the manifest below.
    if (GALLERY / "robots.txt").is_file():
        shutil.copy2(GALLERY / "robots.txt", public / "robots.txt")
    # What lets a phone install the site as an app. The site works without it.
    if (GALLERY / "manifest.webmanifest").is_file():
        shutil.copy2(GALLERY / "manifest.webmanifest", public / "manifest.webmanifest")
    if (GALLERY / "icons").is_dir():
        shutil.copytree(GALLERY / "icons", public / "icons", dirs_exist_ok=True)
    shutil.copytree(GALLERY / "functions", dest / "functions", dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("tests", "*.md"))
    (dest / "wrangler.toml").write_text(pages_config(os.environ, data_versions(remote)), encoding="utf-8")
    cache = Path(os.environ.get("SMRITI_IMG_CACHE", Path.home() / ".cache" / "smriti-img"))
    count = _copy_missing_images(remote, cache, public / "img")
    obfuscate.copy_portraits(remote.get_json("data/people.json", []), public / "img", public / "avatars")
    names = media_projects(os.environ)
    if names:
        split_media(dest, names)
    return count


def scan(args, remote=None):
    remote = remote or open_remote()
    verbose = getattr(args, "verbose", False)
    started = now()
    counts = {"new": 0, "duplicates": 0, "faces": 0, "published": 0}
    recorded, affected, statuses = [], set(), {}
    steps = 8
    stage = "pull"
    rematch = getattr(args, "rematch", False)   # reference portraits were added: embed them and match every face again
    try:
        pending_snapshot = remote.ls("pending/")
        review_snapshot = remote.ls("review/")
        # Facebook goes first, so that a day with nothing new stops before the expensive pull.
        fb_photos, fb_changed = _fetch_facebook(remote, verbose) if args.fetch_facebook else ([], False)
        rebuild = remote.get(REBUILD) is not None   # descriptions, events or places were sent from a PC
        importing = bool(remote.ls(IMPORT_PREFIX + "names.json"))
        if (not pending_snapshot and not review_snapshot and not fb_photos and not rebuild and not importing and
                not args.recluster and not args.reembed and not args.eval and not rematch):
            if fb_changed:
                remote.put(FB_ARCHIVE_KEY, (DATA / "fb_archive.sqlite3").read_bytes())
            _status(remote, "done", "done", steps, steps, started, counts)
            _safe_print("scan complete: new=0 duplicates=0 faces=0 published=0")
            output = os.environ.get("GITHUB_OUTPUT")
            if output:
                with open(output, "a", encoding="utf-8") as file:
                    file.write("publish=false\n")
            return 0
        _status(remote, "running", stage, 1, steps, started, counts)
        # A legacy deployment can have served JSON without the private pipeline
        # state. Building from an empty or partial catalog would erase its archive.
        published = remote.get_json("data/photos.json", [])
        catalog = remote.get_json("state/catalog.json", [])
        if {photo["id"] for photo in published} - {entry["id"] for entry in catalog}:
            _safe_print("scan blocked: seed the complete private catalog before scanning an existing archive")
            raise RuntimeError("seed the complete private catalog before scanning an existing archive")
        _pull(remote, keep=(FB_ARCHIVE_KEY,) if fb_changed else ())
        fx_cache = _FaceCache(remote)
        if args.eval:
            import eval_match
            _pipeline_output(verbose, eval_match.main, ["--clusters"])
            _status(remote, "done", "eval", 1, steps, started, counts)
            return 0
        if args.recluster:
            path = DATA / "auto_people.json"
            obj = json.loads(path.read_text()) if path.exists() else {"next": 1}
            obj["groups"] = {}
            path.write_text(json.dumps(obj), encoding="utf-8")
        stage = "ingest"
        _status(remote, "running", stage, 2, steps, started, counts)
        pending = pending_snapshot
        recorded = [key for key, _ in pending]
        upload_records = []
        uploads_dir = SRC / "uploads"
        uploads_dir.mkdir(parents=True, exist_ok=True)
        dates = {}
        for key, _ in pending:
            data = remote.get(key)
            if data is None:
                continue
            digest = hashlib.sha256(data).hexdigest()
            if supports_originals(remote):
                extension, content_type = _raw_original_type(data)
                # Archive the exact upload before decoding or normalization. This
                # also preserves duplicates and files Pillow cannot read.
                remote.put(f"originals/uploads/raw/{digest}.{extension}", data, content_type)
            filename = f"up-{digest[:16]}.jpg"
            try:
                date = _normalise(data, uploads_dir / filename)
            except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
                (uploads_dir / filename).unlink(missing_ok=True)
                uid = _uploader(key)
                affected.add(uid)
                statuses.setdefault(uid, []).append({"key": key, "state": "unreadable", "at": now()})
                continue
            dates[filename] = date
            uid = _uploader(key)
            affected.add(uid)
            upload_records.append((key, uid, filename, digest, date))
        for path in fb_photos:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            shutil.copy2(path, uploads_dir / path.name)
            upload_records.append((None, "", path.name, digest, catalog_mod.parse_date(path.name)))
        if args.reembed and supports_originals(remote):
            remote.pull_dir("originals/", SRC)   # every album, so archive photos are re-embedded too
        stage = "dedupe"
        _status(remote, "running", stage, 3, steps, started, counts)
        path = DATA / "catalog.json"
        catalog = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
        known = [{**e, "w": e.get("w", e.get("width", 0)), "h": e.get("h", e.get("height", 0))}
                 for e in catalog if e.get("sha") and e.get("ph")]
        added = []
        reused = []
        for key, uid, filename, digest, date in upload_records:
            info = dedupe.image_info(uploads_dir / filename)
            prior = next((entry for entry in catalog if entry.get("upload_key") == key), None) if key else None
            if prior:
                prior.setdefault("upload_sha", digest)
                reused.append(prior)
                if uid:
                    state = "awaiting_approval" if prior.get("pending") else "live"
                    statuses.setdefault(uid, []).append({"key": key, "state": state, "photo": prior["id"], "at": now()})
                known.append({**info, "id": prior["id"]})
                continue
            match = dedupe.find_match(info, known)
            if match and match[0] == "duplicate":
                if uid:
                    statuses.setdefault(uid, []).append({"key": key, "state": "duplicate", "dupOf": match[1], "at": now()})
                counts["duplicates"] += 1
                continue
            extra = {"sha": info["sha"], "upload_sha": digest, "ph": info["ph"], "pending": True}
            if uid:
                extra.update(uploader=uid, upload_key=key)
            entry = catalog_mod.entry_for(uploads_dir / filename, f"uploads/{filename}", "uploads", extra)
            entry["date"] = date or entry["date"]
            added.append(entry)
            known.append({**info, "id": entry["id"]})
            if uid:
                statuses.setdefault(uid, []).append({"key": key, "state": "awaiting_approval", "photo": entry["id"], "at": now()})
        imported, import_keys = _import_entries(remote, known, SRC / "facebook")
        added.extend(imported)
        stage = "add"
        _status(remote, "running", stage, 4, steps, started, counts)
        catalog = catalog_mod.add_entries(catalog, added) if added else catalog
        counts["new"] = len(added)
        process_entries = added + reused
        if supports_originals(remote):
            # keep the normalised JPEG (EXIF stripped) the catalog points at, so a later reembed finds it
            remote.put_many([(f"originals/{e['file']}", (SRC / e["file"]).read_bytes(), "image/jpeg")
                             for e in process_entries if (SRC / e["file"]).exists()])
        path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
        stage = "assets"
        _status(remote, "running", stage, 5, steps, started, counts)
        ids = [e["id"] for e in process_entries]
        errors = assets.process_ids(catalog, ids)
        if errors:
            raise RuntimeError("asset generation failed")
        path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
        stage = "faces"
        _status(remote, "running", stage, 6, steps, started, counts)
        reembed = args.reembed and supports_originals(remote)
        if ids or reembed:
            fx_cache.fetch()
            _pipeline_output(verbose, run_faces.extract, reembed=reembed)
        elif rematch:
            _pipeline_output(verbose, run_faces.refs)   # extract does this itself
        if ids or args.recluster or reembed or rematch:
            _pipeline_output(verbose, run_faces.match)
        faces_map = json.loads((DATA / "faces.json").read_text()) if (DATA / "faces.json").exists() else {}
        counts["faces"] = sum(len(faces_map.get(pid, [])) for pid in ids)
        stage = "review"
        _status(remote, "running", stage, 7, steps, started, counts)
        corrections_merged = _merge_corrections(remote)
        if corrections_merged and (DATA / "faces_raw.json").exists():
            _pipeline_output(verbose, run_faces.match)
        catalog, changed, deleted_images, deleted_reviews = _apply_reviews(remote, catalog, statuses, fx_cache)
        counts["published"] = sum(1 for rows in statuses.values() for row in rows if row.get("state") == "live")
        path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
        _forget_removed(catalog)
        if process_entries and os.environ.get("DESCRIBE_PHOTOS", "").lower() == "true":
            stage = "describe"
            kept = {entry["id"] for entry in catalog}
            got = describe_open.run([(e["id"], SRC / e["file"]) for e in process_entries if e["id"] in kept],
                                    DATA / "descriptions.json", describe_open.start, limit=DESCRIBE_LIMIT, seconds=DESCRIBE_SECONDS)
            _safe_print(f"descriptions: done={got['done']} failed={got['failed']} left={got['left']}")
        stage = "build"
        _status(remote, "running", stage, 8, steps, started, counts)
        _pipeline_output(verbose, build.main)
        if os.environ.get("CLOUDFLARE_API_TOKEN") and os.environ.get("CLOUDFLARE_ACCOUNT_ID"):
            vectors.update(json.loads((DATA / "photos.json").read_text(encoding="utf-8")), DATA / "vectors.json", vectors.cloudflare_embed)
        img_written = False
        site_data = DATA   # data JSON to upload; replaced by the renamed copy when IMG_KEY is set
        key = os.environ.get("IMG_KEY")
        if key:
            key_file = PIPE / ".secrets" / "img-key.txt"
            key_file.parent.mkdir(parents=True, exist_ok=True)
            old_mask = os.umask(0o077)
            try:
                key_file.write_text(key, encoding="utf-8")
                temp = Path(tempfile.mkdtemp())
                obfuscate.build(GALLERY, temp, key.encode(), require_files=False)
                image_dir = temp / "img"
                if image_dir.exists():
                    img_written = remote.push_dir(image_dir, "img/", only_changed=True) > 0
                site_data = temp / "data"
            finally:
                key_file.unlink(missing_ok=True)
                os.umask(old_mask)
        else:
            img_written = remote.push_dir(GALLERY / "img", "img/", only_changed=True) > 0
        data_changed = False
        for name in (*SITE_JSON, "pending", "others"):
            target = site_data / f"{name}.json"
            if target.exists():
                payload = target.read_bytes()
                # The site learns which data is current from its deploy, so new data needs a new deploy.
                data_changed = data_changed or (name not in ("pending", "others") and remote.get(f"data/{name}.json") != payload)
                remote.put(f"data/{name}.json", payload, "application/json")
        if site_data != DATA:
            shutil.rmtree(site_data.parent, ignore_errors=True)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            for pattern in STATE_ALLOWLIST:
                for item in DATA.glob(pattern):
                    if item.is_file():
                        target = state / item.relative_to(DATA)
                        target.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(item, target)
            remote.push_dir(state, "state/", only_changed=True)
        fx_cache.save()
        _write_user_status(remote, statuses)
        usage(remote)
        _status(remote, "done", "done", steps, steps, started, counts)
        output = os.environ.get("GITHUB_OUTPUT")
        publish = img_written or changed or data_changed
        if output:
            with open(output, "a", encoding="utf-8") as file:
                file.write(f"publish={'true' if publish else 'false'}\n")
        completed = [key for key in recorded if any(row.get("key") == key for rows in statuses.values() for row in rows)]
        to_delete = deleted_images + deleted_reviews + completed
        to_delete.extend(corrections_merged)
        to_delete.extend(import_keys)
        if rebuild:
            to_delete.append(REBUILD)
        remote.delete(to_delete)
        _safe_print(f"scan complete: new={counts['new']} duplicates={counts['duplicates']} faces={counts['faces']} published={counts['published']}")
        return 0
    except QuotaDeferred:
        _status(remote, "done", "waiting for storage quota", 0, steps, started, counts)
        _safe_print("scan waiting for storage quota")
        return 0
    except Exception as error:
        _status(remote, "failed", stage, 0, steps, started, counts)
        # The exception type is safe to log; its message and traceback may hold file names, so only in verbose runs.
        _safe_print(f"scan failed at {stage}: {type(error).__name__}")
        if verbose:
            traceback.print_exc()
        return 1
    finally:
        if remote.budget:
            remote.budget.save()   # KV daily write budget, kept across runs


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--fetch-facebook", action="store_true")
    parser.add_argument("--recluster", action="store_true")
    parser.add_argument("--reembed", action="store_true")
    parser.add_argument("--rematch", action="store_true")
    parser.add_argument("--eval", action="store_true")
    parser.add_argument("--migrate-from", choices=("kv", "r2", "firebase", "b2"))
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--backfill-hashes")
    parser.add_argument("--publish-dir")
    args = parser.parse_args(argv)
    # Publishing copies the current site and its stored assets. It does not
    # scan or mutate storage, so it remains available for code deployments
    # while processing is held during a storage migration.
    if args.publish_dir:
        publish(publish_source(os.environ), args.publish_dir)
        return 0
    if os.environ.get("SCAN_HOLD", "").lower() in ("1", "true", "yes"):
        _safe_print("scan skipped: storage migration hold is active")
        output = os.environ.get("GITHUB_OUTPUT")
        if output:
            with open(output, "a", encoding="utf-8") as file:
                file.write("publish=false\n")
        return 0
    if args.backfill_hashes:
        return backfill_hashes(args.backfill_hashes)
    if args.migrate_from:
        source_env = dict(os.environ, STORAGE_BACKEND=args.migrate_from)
        result = migrate(open_remote(source_env), open_remote())
        usage(open_remote())
        _safe_print(json.dumps(result, separators=(",", ":")))
        return 0
    if args.reembed and os.environ.get("STORAGE_BACKEND") == "kv":
        _safe_print("reembed needs R2; continuing without it")
        args.reembed = False
    try:
        remote = open_remote()
    except SystemExit as missing:
        # The daily cron must not fail every day on a fork or before setup; a manual run still fails loudly.
        if os.environ.get("GITHUB_EVENT_NAME") == "schedule":
            _safe_print(f"scheduled scan skipped: {missing}")
            return 0
        raise
    return scan(args, remote)


def backfill_hashes(source):
    root = Path(source)
    catalog_path = DATA / "catalog.json"
    entries = json.loads(catalog_path.read_text(encoding="utf-8"))
    by_file = {entry["file"]: entry for entry in entries}
    corrected = json.loads((DATA / "corrections.json").read_text(encoding="utf-8")) if (DATA / "corrections.json").exists() else {}
    candidates = []
    for path in sorted(root.glob("*/*.jpg")):
        entry = by_file.get(f"{path.parent.name}/{path.name}")
        if entry:
            info = dedupe.image_info(path)
            entry.update(sha=info["sha"], ph=info["ph"])
            candidates.append({**entry, **info})
    confirmed = corrected.get("faces", {})
    def score(entry):
        faces = sum(1 for key in confirmed if key.startswith(entry["id"] + ":"))
        date = int((entry.get("date") or "9999-12-31").replace("-", ""))
        return faces, entry["width"] * entry["height"], -date
    duplicates = dedupe.group_duplicates(candidates, score)
    for entry in entries:
        if entry["id"] in duplicates:
            entry["dup_of"] = duplicates[entry["id"]]
    catalog_path.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    _safe_print(f"hashes={len(candidates)} duplicates={len(duplicates)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
