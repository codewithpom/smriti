"""Incremental encrypted backups of the private storage to Google Drive.

  python storage_backup.py backup            upload only what changed since the last backup
  python storage_backup.py verify            test that the newest backup restores
  python storage_backup.py restore <dir>     rebuild the newest backup (or --name snap-YYYY-MM-DD)

Each run adds "pack" folders holding the new or changed files and one "snap" folder listing where every
file of that day is. Storage is only asked for a listing and for the files that changed. The newest
`keep` snaps stay, with every pack they need. Run logs are public: counts, dates and error types only.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
from datetime import datetime, timezone

import drive_backup
import encrypted_backup
from drive_backup import GoogleDrive, DriveError, MARKER, PART_NAME
from encrypted_backup import BackupError

SNAP = re.compile(r"snap-\d{4}-\d{2}-\d{2}")
OURS = re.compile(r"(snap|pack)-\d{4}-\d{2}-\d{2}(-\d{3})?")
PACK_BYTES = 200 * 1024 * 1024
MEDIA = ("img/", "originals/", "pending/")   # large and rarely change, so they get packs of their own
INDEX = "index.json"


def _marker(drive, folder, temp):
    """The finished-folder marker, or None for a folder a failed run left behind."""
    if MARKER not in drive.list(folder):
        return None
    path = Path(temp) / "marker.json"
    drive.download(folder, MARKER, path)
    return json.loads(path.read_text(encoding="utf-8"))


def _fetch_folder(drive, folder, temp):
    """Download and decrypt one folder; returns where its files are."""
    packed, out = Path(temp) / f"{folder}.enc", Path(temp) / folder
    packed.mkdir()
    for part in drive.list(folder):
        if PART_NAME.fullmatch(part):
            drive.download(folder, part, packed / part)
    encrypted_backup.unpack(packed, out)
    shutil.rmtree(packed)
    return out


def _store(drive, folder, source, temp, **marker):
    """Encrypt a directory, upload it, read it back, and only then mark the folder finished."""
    packed, check = Path(temp) / f"{folder}.enc", Path(temp) / "check"
    encrypted_backup.pack(source, packed)
    drive.delete_folder(folder)   # leftovers of a run that failed today
    parts = sorted(packed.iterdir())
    for part in parts:
        drive.upload(folder, part)
        drive.download(folder, part.name, check)
        if hashlib.sha256(check.read_bytes()).digest() != hashlib.sha256(part.read_bytes()).digest():
            raise BackupError("downloaded copy does not match the backup")
        check.unlink()
    finished = Path(temp) / MARKER
    finished.write_text(json.dumps({"parts": len(parts), **marker}), encoding="utf-8")
    drive.upload(folder, finished)
    shutil.rmtree(packed)


def snapshots(drive):
    return sorted(f for f in drive.folders() if SNAP.fullmatch(f) and MARKER in drive.list(f))


def _index(drive, name, temp):
    return json.loads((_fetch_folder(drive, name, temp) / INDEX).read_text(encoding="utf-8"))


def _batches(keys, inventory):
    for media in (True, False):
        batch, size = [], 0
        for key in sorted(k for k in keys if k.startswith(MEDIA) == media):
            if batch and size + inventory[key][0] > PACK_BYTES:
                yield batch
                batch, size = [], 0
            batch.append(key)
            size += inventory[key][0]
        if batch:
            yield batch


def _check(folder, keys, inventory):
    for key in keys:
        path = folder / key
        size, checksum = inventory[key]
        if not path.is_file() or path.stat().st_size != size:
            raise BackupError("some files could not be read")
        if checksum and re.fullmatch(r"[0-9a-f]{32}", checksum) and hashlib.md5(path.read_bytes()).hexdigest() != checksum:
            raise BackupError("some files were read wrongly")


def _same(path, size, checksum, copied_on):
    """True only when this file of a full copy made on copied_on is surely the one in storage."""
    if not checksum or not path.is_file() or path.stat().st_size != size:
        return False
    if checksum.startswith("at:"):   # uploaded before the day of the copy, so the copy has this version
        return checksum[3:13] < copied_on
    return hashlib.md5(path.read_bytes()).hexdigest() == checksum


def _unpack_full_copy(seed, temp):
    """The newest full copy made by drive_backup.py, so the first run need not download it from storage."""
    done = drive_backup.complete(seed) if seed is not None else []
    if not done:
        return None, ""
    out = Path(temp) / "seed"
    try:
        drive_backup.restore(seed, out, done[-1])
    except (BackupError, DriveError, OSError):
        print("the earlier full backup cannot be opened; downloading from storage instead")
        return None, ""
    return out, done[-1].removeprefix("smriti-")


def backup(remote, drive, stamp=None, keep=8, seed=None):
    """Returns (files backed up, files downloaded from storage), or None if the day already has a backup."""
    stamp = stamp or datetime.now(timezone.utc).date().isoformat()
    name = f"snap-{stamp}"
    if not SNAP.fullmatch(name) or keep < 1:
        raise BackupError("stamp must be a YYYY-MM-DD date and keep at least 1")
    if not os.environ.get("RECOVERY_BACKUP_PASSWORD"):
        raise BackupError("RECOVERY_BACKUP_PASSWORD must contain the backup password")
    done = snapshots(drive)
    if name in done:
        print("this day already has a complete backup; skipped")
        return None
    inventory = {key: value for key, value in remote.inventory().items()
                 if not key.startswith("restored/") and not key.endswith("/")}
    if not inventory:
        raise BackupError("storage is empty")   # never replace good backups with nothing

    with tempfile.TemporaryDirectory(prefix="smriti-inc-") as temp:
        previous = {}
        if done:
            try:
                previous = _index(drive, done[-1], temp)
            except (BackupError, KeyError, ValueError):
                print("the last backup cannot be opened; taking everything again")
        if len(inventory) * 2 < len(previous):
            raise BackupError("storage lists far fewer files than the last backup; nothing was changed")
        copy, copied_on = (None, "") if done else _unpack_full_copy(seed, temp)
        downloaded = 0
        finished = {f for f in drive.folders() if f.startswith("pack-") and MARKER in drive.list(f)}
        previous = {key: row for key, row in previous.items() if row[2] in finished}
        files = {key: previous[key] for key, (size, checksum) in inventory.items()
                 if checksum and key in previous and previous[key][:2] == [size, checksum]}
        changed = set(inventory) - set(files)
        # A pack holding a deleted file is rewritten, so that the deleted file expires with the old backups.
        # Its other files come out of the Drive copy, which costs the storage nothing.
        tainted = {row[2] for key, row in previous.items() if key not in inventory}
        carried = {key for key, row in files.items() if row[2] in tainted}

        for number, keys in enumerate(_batches(changed | carried, inventory), 1):
            pack = f"pack-{stamp}-{number:03d}"
            data = Path(temp) / "data"
            data.mkdir()
            wanted = []
            for key in (k for k in keys if k in changed):
                if copy and _same(copy / key, *inventory[key], copied_on):
                    (data / key).parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(copy / key, data / key)
                else:
                    wanted.append(key)
            remote.fetch(wanted, data)
            downloaded += len(wanted)
            old = {}
            for key in (k for k in keys if k in carried):
                folder = old.get(files[key][2]) or _fetch_folder(drive, files[key][2], temp)
                old[files[key][2]] = folder
                (data / key).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(folder / key, data / key)
            for folder in old.values():
                shutil.rmtree(folder)
            _check(data, keys, inventory)
            _store(drive, pack, data, temp)
            shutil.rmtree(data)
            files.update({key: [*inventory[key], pack] for key in keys})

        listing = Path(temp) / "listing"
        listing.mkdir()
        (listing / INDEX).write_text(json.dumps(files), encoding="utf-8")
        _store(drive, name, listing, temp, needs=sorted({row[2] for row in files.values()}))
        prune(drive, keep, temp)
    return len(files), downloaded


def prune(drive, keep, temp):
    kept = snapshots(drive)[-keep:]
    needed = set(kept)
    for name in kept:
        needed.update(_marker(drive, name, temp)["needs"])
    for folder in drive.folders():
        if OURS.fullmatch(folder) and folder not in needed:
            drive.delete_folder(folder)


def restore(drive, dest, name=None):
    done = snapshots(drive)
    if not done or (name is not None and name not in done):
        raise BackupError("there is no complete backup")
    name = name or done[-1]
    dest = Path(dest)
    if dest.exists() and any(dest.iterdir()):
        raise BackupError("destination must be empty")
    with tempfile.TemporaryDirectory(prefix="smriti-inc-") as temp:
        files = _index(drive, name, temp)
        for pack in sorted({row[2] for row in files.values()}):
            folder = _fetch_folder(drive, pack, temp)
            keys = [key for key, row in files.items() if row[2] == pack]
            _check(folder, keys, {key: files[key][:2] for key in keys})
            for key in keys:
                (dest / key).parent.mkdir(parents=True, exist_ok=True)
                shutil.move(folder / key, dest / key)
            shutil.rmtree(folder)
    return name, len(files)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Incremental encrypted backups of the private storage")
    parser.add_argument("action", choices=("backup", "verify", "restore"))
    parser.add_argument("folder", type=Path, nargs="?")
    parser.add_argument("--name", help="snap-YYYY-MM-DD (default: newest)")
    parser.add_argument("--keep", type=int, default=8)
    args = parser.parse_args(argv)
    try:
        drive = GoogleDrive(collection="storage")
        if args.action == "backup":
            from remote import open_remote
            result = backup(open_remote(), drive, keep=args.keep, seed=GoogleDrive())
            if result:
                print(f"backup verified: {result[0]} files, {result[1]} downloaded; {len(snapshots(drive))} backups kept")
        elif args.action == "restore":
            if args.folder is None:
                raise BackupError("say which folder to restore into")
            name, count = restore(drive, args.folder, args.name)
            print(f"restored {name}: {count} files")
        else:
            with tempfile.TemporaryDirectory(prefix="smriti-verify-") as temp:
                name, count = restore(drive, Path(temp) / "restored", args.name)
            print(f"{name} restores: {count} files")
    except (Exception, SystemExit) as error:
        # Other exceptions can carry private file names or URLs.
        detail = str(error) if isinstance(error, (BackupError, DriveError)) else type(error).__name__
        print(f"storage backup failed: {detail}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
