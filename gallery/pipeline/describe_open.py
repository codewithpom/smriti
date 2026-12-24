"""Describe new uploads with a small open vision model inside the scan, on a CPU-only Linux runner.

Photos never leave the machine: llama.cpp serves the model on localhost. Descriptions are optional,
so run() never raises. Only counts and error types are printed, because run logs are public.
"""
import base64
import contextlib
import hashlib
import io
import json
import os
import re
import secrets
import socket
import subprocess
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

from PIL import Image, ImageOps

import descriptions

# The model choice lives here only: swap these lines to move to the 2B model.
MODEL_NAME = "Qwen3-VL-4B-Instruct-Q4_K_M"
MODEL_REPO = "Qwen/Qwen3-VL-4B-Instruct-GGUF"
MODEL_REVISION = "1cd86afb9a95c410a6038ab3b40d8b578c892266"
MODEL_FILE = ("Qwen3VL-4B-Instruct-Q4_K_M.gguf",
              "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a")
MMPROJ_FILE = ("mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf",
               "30ba2c7dd3127a4561b6cba9d13d0f711c91bdb38742e2f56d73c8cb596bd06d")

LLAMA_BUILD = "b13681"
LLAMA_ARCHIVE = f"llama-{LLAMA_BUILD}-bin-ubuntu-x64.tar.gz"
DOWNLOADS = [
    {"name": LLAMA_ARCHIVE,
     "url": f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_BUILD}/{LLAMA_ARCHIVE}",
     "sha256": "1d016eb3f2836426cbc9460136f80ae291d3780bd240757db7f193b89773ed47"},
    *({"name": name, "url": f"https://huggingface.co/{MODEL_REPO}/resolve/{MODEL_REVISION}/{name}", "sha256": digest}
      for name, digest in (MODEL_FILE, MMPROJ_FILE)),
]

DOWNLOAD_SECONDS = 900
HEALTH_SECONDS = 240
REQUEST_SECONDS = 300
MAX_SIDE = 1024

PROMPT = """Background: this is a photo from a residential school in India. Students often wear white shirts, grey trousers and lanyards, or white dhoti-kurta for prayer. Monks wear orange robes. Common places: classroom, prayer hall, auditorium stage, dining hall, playground, hostel, corridor, courtyard, garden, library. Some photos are from trips elsewhere. Use the background only to name what you can actually see.
Look at this photo. Give: caption (one or two plain sentences saying what is visibly happening), activity (list), objects (list), setting ("indoor" or "outdoor"), place (what kind of place, or "").
Describe only what you can see. Never guess names, religion, caste, health or exact ages of people. If unsure, leave the field empty.
Print only one JSON object with these fields."""

_WORDS = {"type": "array", "items": {"type": "string", "maxLength": 80}, "maxItems": 8}
SCHEMA = {
    "type": "object",
    "required": ["caption", "activity", "objects", "setting", "place"],
    "properties": {
        "caption": {"type": "string", "maxLength": 400},
        "activity": _WORDS,
        "objects": _WORDS,
        "setting": {"enum": ["indoor", "outdoor", ""]},
        "place": {"type": "string", "maxLength": 80},
    },
}

# A runner may have a proxy configured; localhost traffic must not go through it.
_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _todo(items, store):
    return [(pid, path) for pid, path in dict(items).items() if pid not in store["photos"]]


def describe(items, store_path, ask, limit, seconds, clock=time.monotonic):
    """Describe photos that have no row yet, saving after each one so a stopped run keeps its work."""
    began = clock()
    store = descriptions.load(store_path)
    todo = _todo(items, store)
    done = failed = 0
    for pid, path in todo:
        if done >= limit or clock() - began >= seconds:
            break
        try:
            raw = json.loads(re.search(r"\{.*\}", ask(path), re.S).group(0))
            taken = descriptions.merge(store, {pid: raw}, "open", MODEL_NAME)
        except Exception as error:
            print(f"Description failed: {type(error).__name__}")
            taken = 0
        if taken:
            descriptions.save(store_path, store)
            done += 1
        else:
            failed += 1
    return {"done": done, "failed": failed, "left": len(todo) - done - failed}


def run(items, store_path, start, limit, seconds):
    """describe() with a model that is only started when needed. The time budget includes starting it."""
    result = {"done": 0, "failed": 0, "left": 0, "unavailable": False}
    finished = False
    try:
        result["left"] = len(_todo(items, descriptions.load(store_path)))
        if not result["left"] or limit <= 0 or seconds <= 0:
            return result
        began = time.monotonic()
        with start() as ask:
            result.update(describe(items, store_path, ask, limit, seconds - (time.monotonic() - began)))
            finished = True
        # Nothing but failures means the model itself is broken.
        result["unavailable"] = bool(result["failed"]) and not result["done"]
    except Exception as error:
        print(f"Descriptions unavailable: {type(error).__name__}")
        # A failure while stopping the server does not undo rows already saved.
        if not finished:
            result["unavailable"] = True
    return result


def _sha256(path):
    with open(path, "rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _download(item, cache, deadline):
    """Return the cached file, fetching it if needed. A file with the wrong hash is never kept or used."""
    target = cache / item["name"]
    if not target.exists():
        part = cache / (item["name"] + ".part")
        with urllib.request.urlopen(item["url"], timeout=60) as response, open(part, "wb") as handle:
            while chunk := response.read(1 << 20):
                if time.monotonic() > deadline:
                    raise TimeoutError("model download took too long")
                handle.write(chunk)
        os.replace(part, target)
    if _sha256(target) != item["sha256"]:
        target.unlink()
        raise ValueError("downloaded file has the wrong hash")
    return target


def _free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _image_url(path):
    with Image.open(path) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((MAX_SIDE, MAX_SIDE))
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()


def _ask(port, key, path):
    body = {
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": _image_url(path)}},
            {"type": "text", "text": PROMPT},
        ]}],
        "temperature": 0,
        "max_tokens": 400,
        "response_format": {"type": "json_schema", "json_schema": {"name": "photo", "schema": SCHEMA}},
    }
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/chat/completions", json.dumps(body).encode(),
        {"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    with _LOCAL.open(request, timeout=REQUEST_SECONDS) as response:
        return json.load(response)["choices"][0]["message"]["content"]


def _wait_until_healthy(server, port):
    deadline = time.monotonic() + HEALTH_SECONDS
    while time.monotonic() < deadline:
        if server.poll() is not None:
            raise RuntimeError("model server stopped")
        try:
            with _LOCAL.open(f"http://127.0.0.1:{port}/health", timeout=5):
                return
        except OSError:
            time.sleep(1)
    raise TimeoutError("model server did not become ready")


@contextlib.contextmanager
def start():
    """Fetch the pinned files, serve the model on localhost and yield ask(path)."""
    cache = Path(os.environ.get("SMRITI_VLM_CACHE") or Path.home() / ".cache" / "smriti-vlm")
    cache.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + DOWNLOAD_SECONDS
    archive, model, mmproj = (_download(item, cache, deadline) for item in DOWNLOADS)
    # Unpacked fresh each time, so only the verified archive is ever executed.
    with tempfile.TemporaryDirectory() as folder:
        with tarfile.open(archive) as tar:
            tar.extractall(folder, filter="data")
        binary = next(Path(folder).rglob("llama-server"))
        port, key = _free_port(), secrets.token_hex(16)
        # The server gets none of the scan's secrets from the environment.
        env = {"PATH": os.environ.get("PATH", ""), "HOME": str(Path.home()), "LD_LIBRARY_PATH": str(binary.parent)}
        server = subprocess.Popen(
            [str(binary), "-m", str(model), "--mmproj", str(mmproj), "--host", "127.0.0.1", "--port", str(port),
             "--api-key", key, "-t", str(os.cpu_count() or 4), "-c", "4096", "-np", "1"],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            _wait_until_healthy(server, port)
            yield lambda path: _ask(port, key, path)
        finally:
            server.terminate()
            try:
                server.wait(timeout=30)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
