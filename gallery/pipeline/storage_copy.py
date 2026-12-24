"""Copy the whole private storage to a folder, or a restored folder back beside the live data.

  python storage_copy.py pull <empty dir>
  python storage_copy.py push <dir>      writes under restored/<time>/ and never touches live files

Used by .github/workflows/drive-backup.yml. Prints counts and error types only, because run logs are public.
"""
import argparse
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

from remote import open_remote

RESTORED = "restored"


def pull(remote, dest):
    dest = Path(dest)
    if dest.exists() and any(dest.iterdir()):
        raise ValueError("destination must be empty")
    expected = {key: size for key, size in remote.ls("") if not key.startswith(f"{RESTORED}/") and not key.endswith("/")}
    if not expected:
        raise ValueError("storage is empty")   # never replace good backups with nothing
    remote.pull_dir("", dest)
    shutil.rmtree(dest / RESTORED, ignore_errors=True)   # an earlier restore is not live data
    for key, size in expected.items():
        path = dest / key
        if not path.is_file() or (size and not path.stat().st_size):   # some backends write an empty file for a failed read
            raise ValueError("some files could not be read")
    return len(expected)


def push(remote, source, stamp=None):
    stamp = stamp or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    try:
        return remote.push_dir(Path(source), f"{RESTORED}/{stamp}/", only_changed=False)
    finally:
        if getattr(remote, "budget", None):
            remote.budget.save()   # the scan shares this daily limit


def main(argv=None, remote=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("pull", "push"))
    parser.add_argument("folder", type=Path)
    args = parser.parse_args(argv)
    try:
        remote = remote or open_remote()
        count = pull(remote, args.folder) if args.action == "pull" else push(remote, args.folder)
    except (Exception, SystemExit) as error:
        print(f"storage copy failed: {type(error).__name__}", file=sys.stderr)
        return 1
    print(f"files copied: {count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
