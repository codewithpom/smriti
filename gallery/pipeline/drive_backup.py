"""Encrypted weekly backups of private photo data to a separate Google Drive.

Only ciphertext from encrypted_backup.py leaves the machine. Run logs are public,
so this prints counts, dates and error types only. Setup: docs/DRIVE_BACKUP.md.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import random
import re
import secrets
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen
import webbrowser

import encrypted_backup
from encrypted_backup import BackupError

SCOPE = "https://www.googleapis.com/auth/drive.file"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
API = "https://www.googleapis.com/drive/v3/files"
UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files"
FOLDER_TYPE = "application/vnd.google-apps.folder"
PARENT = "Smriti backups"
MARKER = "complete.json"
ENV_NAMES = ("DRIVE_CLIENT_ID", "DRIVE_CLIENT_SECRET", "DRIVE_REFRESH_TOKEN")
BACKUP_NAME = re.compile(r"smriti-\d{4}-\d{2}-\d{2}")
# Names from Drive become local file names, so only the ones pack() writes are accepted.
PART_NAME = re.compile(r"manifest\.json|chunk-\d{6}\.bin")
ATTEMPTS = 6
TIMEOUT = 300
REPO_ROOT = Path(__file__).resolve().parents[2]


def complete(drive) -> list[str]:
    """Names of finished backups, oldest first."""
    return sorted(f for f in drive.folders() if BACKUP_NAME.fullmatch(f) and MARKER in drive.list(f))


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def backup(source, drive, stamp: str | None = None, keep: int = 8) -> str | None:
    """Upload one verified backup. Returns its name, or None if the day already has one."""
    source = Path(source)
    folder = f"smriti-{stamp or datetime.now(timezone.utc).date().isoformat()}"
    if not BACKUP_NAME.fullmatch(folder):
        raise BackupError("stamp must be a YYYY-MM-DD date")
    if keep < 1:
        raise BackupError("keep must be at least 1")
    if not source.is_dir() or not any(p.is_file() for p in source.rglob("*")):
        raise BackupError("source must be a directory that contains files")
    if not os.environ.get("RECOVERY_BACKUP_PASSWORD"):
        raise BackupError("RECOVERY_BACKUP_PASSWORD must contain the backup password")

    with tempfile.TemporaryDirectory(prefix="smriti-drive-") as temp:
        packed, check = Path(temp) / "packed", Path(temp) / "check"
        encrypted_backup.pack(source, packed)
        check.mkdir()
        if folder in drive.folders():
            if MARKER in drive.list(folder):
                print("this day already has a complete backup; skipped")
                return None
            drive.delete_folder(folder)  # left over from a run that failed
        parts = sorted(packed.iterdir())
        for part in parts:
            drive.upload(folder, part)
        if drive.list(folder) != [p.name for p in parts]:
            raise BackupError("uploaded files do not match the backup")
        for part in parts:
            copy = check / part.name
            drive.download(folder, part.name, copy)
            if _digest(copy) != _digest(part):
                raise BackupError("downloaded copy does not match the backup")
            copy.unlink()
        marker = Path(temp) / MARKER
        marker.write_text(json.dumps({"parts": len(parts)}), encoding="utf-8")
        drive.upload(folder, marker)

    done = complete(drive)
    # A run that failed on another day leaves a part-filled folder that can never be restored.
    unfinished = [f for f in drive.folders() if BACKUP_NAME.fullmatch(f) and f not in done]
    for old in done[:-keep] + unfinished:
        if old != folder:
            drive.delete_folder(old)
    return folder


def restore(drive, dest, name: str | None = None) -> str:
    """Restore the newest complete backup, or the named one, into an empty directory."""
    done = complete(drive)
    if not done:
        raise BackupError("there is no complete backup")
    if name is not None and name not in done:
        raise BackupError("there is no complete backup with that name")
    name = name or done[-1]
    with tempfile.TemporaryDirectory(prefix="smriti-drive-") as temp:
        for part in drive.list(name):
            if PART_NAME.fullmatch(part):
                drive.download(name, part, Path(temp) / part)
        encrypted_backup.unpack(temp, dest)
    return name


class DriveError(Exception):
    """A Drive request failed. Messages carry no ids, names or URLs."""


def _quote(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _retryable(response) -> bool:
    if response.status_code == 429 or response.status_code >= 500:
        return True
    # Drive also reports rate limits as 403.
    return response.status_code == 403 and "ateLimitExceeded" in response.text


def _wait(attempt: int) -> None:
    time.sleep(2 ** attempt + random.random())


class GoogleDrive:
    """Backup folders inside the "Smriti backups" folder this app creates."""

    def __init__(self, client_id=None, client_secret=None, refresh_token=None, session=None, collection=None):
        self._parent_name = f"{PARENT} ({collection})" if collection else PARENT
        if session is None:
            values = (client_id, client_secret, refresh_token)
            if not all(values):
                values = tuple(os.environ.get(n) for n in ENV_NAMES)
            if not all(values):
                raise DriveError("set " + ", ".join(ENV_NAMES))
            from google.auth.transport.requests import AuthorizedSession
            from google.oauth2.credentials import Credentials

            session = AuthorizedSession(Credentials(
                None, client_id=values[0], client_secret=values[1], refresh_token=values[2],
                token_uri=TOKEN_URL, scopes=[SCOPE]))
        self.session = session
        self._ids: dict[str, str] = {}
        self._parent_id: str | None = None

    def _request(self, method: str, url: str, ok=(200,), **kwargs):
        for attempt in range(ATTEMPTS):
            try:
                response = self.session.request(method, url, timeout=TIMEOUT, **kwargs)
            except OSError:  # requests' connection errors and timeouts
                if attempt == ATTEMPTS - 1:
                    raise
            else:
                if response.status_code in ok:
                    return response
                if not _retryable(response) or attempt == ATTEMPTS - 1:
                    raise DriveError(f"Drive request failed with HTTP {response.status_code}")
            _wait(attempt)

    def _search(self, query: str) -> list[dict]:
        found, token = [], None
        while True:
            params = {"q": f"{query} and trashed = false", "pageSize": 1000,
                      "orderBy": "createdTime", "fields": "nextPageToken,files(id,name)"}
            if token:
                params["pageToken"] = token
            page = self._request("GET", API, params=params).json()
            found += page.get("files", [])
            token = page.get("nextPageToken")
            if not token:
                return found

    def _create_folder(self, name: str, parent: str | None = None) -> str:
        body = {"name": name, "mimeType": FOLDER_TYPE}
        if parent:
            body["parents"] = [parent]
        return self._request("POST", API, json=body, params={"fields": "id"}).json()["id"]

    def _parent(self, create: bool = False) -> str | None:
        if not self._parent_id:
            found = self._search(f"name = {_quote(self._parent_name)} and mimeType = {_quote(FOLDER_TYPE)}")
            if found:
                self._parent_id = found[0]["id"]
            elif create:
                self._parent_id = self._create_folder(self._parent_name)
        return self._parent_id

    def _children(self, parent: str, name: str | None = None) -> list[dict]:
        query = f"{_quote(parent)} in parents"
        if name is not None:
            query += f" and name = {_quote(name)}"
        return self._search(query)

    def _folder(self, folder: str, create: bool = False) -> str | None:
        if folder not in self._ids:
            parent = self._parent(create)
            found = self._children(parent, folder) if parent else []
            if found:
                self._ids[folder] = found[0]["id"]
            elif create:
                self._ids[folder] = self._create_folder(folder, parent)
        return self._ids.get(folder)

    def folders(self) -> list[str]:
        parent = self._parent()
        return sorted({f["name"] for f in self._children(parent)}) if parent else []

    def list(self, folder: str) -> list[str]:
        folder_id = self._folder(folder)
        return sorted(f["name"] for f in self._children(folder_id)) if folder_id else []

    def upload(self, folder: str, path) -> None:
        path = Path(path)
        data = path.read_bytes()  # parts are at most about 20 MiB
        size = len(data)
        start = self._request(
            "POST", UPLOAD_API, params={"uploadType": "resumable"},
            json={"name": path.name, "parents": [self._folder(folder, create=True)]},
            headers={"X-Upload-Content-Length": str(size)})
        url = start.headers["Location"]
        offset, ask, failures = 0, False, 0
        while failures < ATTEMPTS:
            # After a failure, ask how much arrived before sending more.
            content_range = f"bytes */{size}" if ask else f"bytes {offset}-{size - 1}/{size}"
            try:
                response = self.session.request(
                    "PUT", url, data=b"" if ask else data[offset:],
                    headers={"Content-Range": content_range}, timeout=TIMEOUT)
            except OSError:
                response = None
            if response is not None:
                if response.status_code in (200, 201):
                    return
                if response.status_code == 308:
                    received = response.headers.get("Range")
                    reached = int(received.rsplit("-", 1)[1]) + 1 if received else 0
                    if not ask and reached <= offset:
                        failures += 1
                    offset, ask = reached, False
                    continue
                if not _retryable(response):
                    raise DriveError(f"Drive upload failed with HTTP {response.status_code}")
            _wait(failures)
            failures += 1
            ask = True
        raise DriveError("Drive upload failed after retries")

    def download(self, folder: str, name: str, dest) -> None:
        folder_id = self._folder(folder)
        found = self._children(folder_id, name) if folder_id else []
        if not found:
            raise DriveError("file is missing from Drive")
        # A dropped stream restarts the whole file.
        for attempt in range(ATTEMPTS):
            response = self._request("GET", f"{API}/{found[0]['id']}", params={"alt": "media"}, stream=True)
            try:
                with open(dest, "wb") as output:
                    for block in response.iter_content(1024 * 1024):
                        output.write(block)
                return
            except OSError:
                if attempt == ATTEMPTS - 1:
                    raise
                _wait(attempt)

    def delete_folder(self, folder: str) -> None:
        """Delete permanently, because trashed files still use the free quota."""
        parent = self._parent()
        for found in self._children(parent, folder) if parent else []:
            self._request("DELETE", f"{API}/{found['id']}", ok=(204, 404))
        self._ids.pop(folder, None)


def _outside_repo(path) -> Path:
    path = Path(path).resolve()
    if path.is_relative_to(REPO_ROOT):
        raise BackupError("keep secret files outside the repository")
    return path


def new_password(path) -> None:
    path = _outside_repo(path)
    try:
        with open(path, "x", encoding="ascii") as output:
            output.write(secrets.token_urlsafe(32))
    except FileExistsError:
        raise BackupError("that file already exists; it was not changed") from None


def _sign_in(client_file) -> tuple[str, str, str]:
    """Installed-app OAuth with a loopback redirect and PKCE."""
    try:
        client = json.loads(_outside_repo(client_file).read_text(encoding="utf-8"))["installed"]
        client_id, client_secret = client["client_id"], client["client_secret"]
    except (KeyError, TypeError, ValueError):
        raise BackupError("the client file is not a Desktop app OAuth client") from None
    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    answer: dict[str, str] = {}

    class Handler(BaseHTTPRequestHandler):
        timeout = 10  # an idle browser preconnect must not block the real request

        def do_GET(self):
            query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
            valid = secrets.compare_digest(query.get("state", "").encode(), state.encode())
            if valid:
                answer.update(query)
            self.send_response(200 if valid else 400)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"Done. You can close this tab." if valid else b"Not accepted.")

        def log_message(self, *args):
            pass  # the request line holds the authorization code

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        server.timeout = 1
        redirect = f"http://127.0.0.1:{server.server_port}"
        url = AUTH_URL + "?" + urlencode({
            "client_id": client_id, "redirect_uri": redirect, "response_type": "code", "scope": SCOPE,
            "access_type": "offline", "prompt": "consent select_account", "state": state,
            "code_challenge": challenge, "code_challenge_method": "S256"})
        print("Sign in with the backup Gmail account. If no browser opens, visit:\n" + url)
        webbrowser.open(url)
        deadline = time.monotonic() + 300
        while not answer and time.monotonic() < deadline:
            server.handle_request()
    if "code" not in answer:
        raise BackupError("sign-in was not completed")
    body = urlencode({
        "client_id": client_id, "client_secret": client_secret, "code": answer["code"],
        "code_verifier": verifier, "redirect_uri": redirect, "grant_type": "authorization_code"}).encode()
    with urlopen(Request(TOKEN_URL, data=body), timeout=60) as response:
        token = json.load(response)
    if SCOPE not in token.get("scope", "").split() or not token.get("refresh_token"):
        raise BackupError("Google did not grant Drive access; sign in again and allow it")
    return client_id, client_secret, token["refresh_token"]


def login(client_file, repo: str | None = None) -> None:
    """Sign in and store the credentials as GitHub secrets, through stdin only."""
    target = ["--repo", repo] if repo else []
    # Fail before the browser step if gh cannot manage secrets here.
    subprocess.run(["gh", "secret", "list", *target], cwd=REPO_ROOT, check=True, capture_output=True)
    for name, value in zip(ENV_NAMES, _sign_in(client_file)):
        subprocess.run(["gh", "secret", "set", name, *target], input=value, text=True,
                       cwd=REPO_ROOT, check=True, capture_output=True)
    print(f"stored {len(ENV_NAMES)} GitHub secrets")


def _collection(value: str) -> str:
    if not re.fullmatch(r"[a-z0-9-]{1,30}", value):
        raise argparse.ArgumentTypeError("use a-z, 0-9 and - only")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Encrypted backups to Google Drive")
    commands = parser.add_subparsers(dest="command", required=True)
    login_parser = commands.add_parser("login", help="sign in and store GitHub secrets")
    login_parser.add_argument("client_file", type=Path, help="downloaded OAuth client JSON")
    login_parser.add_argument("--repo", help="owner/name, if gh cannot tell")
    commands.add_parser("new-password", help="write a new password to a file").add_argument("file", type=Path)
    backup_parser = commands.add_parser("backup", help="encrypt and upload a directory")
    backup_parser.add_argument("source", type=Path)
    backup_parser.add_argument("--keep", type=int, default=8)
    restore_parser = commands.add_parser("restore", help="download and decrypt")
    restore_parser.add_argument("dest", type=Path)
    restore_parser.add_argument("--name", help="smriti-YYYY-MM-DD (default: newest)")
    list_parser = commands.add_parser("list", help="show complete backups")
    verify_parser = commands.add_parser("verify", help="test that the newest backup restores")
    for sub in (backup_parser, restore_parser, list_parser, verify_parser):
        sub.add_argument("--set", dest="collection", type=_collection,
                         help="a separate set of backups, such as full-size photos kept on a PC")
        sub.add_argument("--client-file", type=Path, help="sign in now instead of using DRIVE_* variables")
    args = parser.parse_args(argv)

    try:
        if args.command == "login":
            login(args.client_file, args.repo)
        elif args.command == "new-password":
            new_password(args.file)
            print("password written")
        else:
            client_file = getattr(args, "client_file", None)
            drive = (GoogleDrive(*_sign_in(client_file), collection=args.collection) if client_file
                     else GoogleDrive(collection=args.collection))
            if args.command == "backup":
                if backup(args.source, drive, keep=args.keep):
                    print(f"backup verified; {len(complete(drive))} complete backups kept")
            elif args.command == "restore":
                print(f"restored {restore(drive, args.dest, args.name)}")
            elif args.command == "list":
                done = complete(drive)
                print("\n".join([*done, f"{len(done)} complete backups"]))
            else:
                with tempfile.TemporaryDirectory(prefix="smriti-verify-") as temp:
                    out = Path(temp) / "restored"
                    name = restore(drive, out)
                    count = sum(p.is_file() for p in out.rglob("*"))
                print(f"{name} restores: {count} files")
    except Exception as exc:
        # Other exceptions can carry private file names or URLs.
        detail = str(exc) if isinstance(exc, (BackupError, DriveError)) else type(exc).__name__
        print(f"drive backup failed: {detail}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
