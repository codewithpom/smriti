import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import drive_backup as b

PW = {"RECOVERY_BACKUP_PASSWORD": "a long enough test password 123"}


class FakeDrive:
    """What drive_backup needs from Google Drive. Folders are plain names here."""
    def __init__(self):
        self.files, self.fail_on = {}, None

    def list(self, folder):
        return sorted(n for f, n in self.files if f == folder)

    def folders(self):
        return sorted({f for f, _ in self.files})

    def upload(self, folder, path):
        if self.fail_on and Path(path).name == self.fail_on:
            raise OSError("network")
        self.files[(folder, Path(path).name)] = Path(path).read_bytes()

    def download(self, folder, name, dest):
        Path(dest).write_bytes(self.files[(folder, name)])

    def delete_folder(self, folder):
        self.files = {k: v for k, v in self.files.items() if k[0] != folder}


class DriveBackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.src = self.root / "src"
        (self.src / "photos").mkdir(parents=True)
        (self.src / "photos/a.jpg").write_bytes(b"SECRETPHOTO" * 100)
        (self.src / "people.json").write_text('{"name":"Asha Example"}')
        self.drive = FakeDrive()
        self.env = patch.dict(os.environ, PW)
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def test_nothing_readable_reaches_drive(self):
        b.backup(self.src, self.drive, stamp="2026-12-24")
        blob = b"".join(self.drive.files.values()) + " ".join(f"{f}/{n}" for f, n in self.drive.files).encode()
        for word in (b"SECRETPHOTO", b"Asha", b"a.jpg", b"people.json", PW["RECOVERY_BACKUP_PASSWORD"].encode()):
            self.assertNotIn(word, blob)

    def test_restore_gives_back_the_same_files(self):
        b.backup(self.src, self.drive, stamp="2026-12-24")
        out = self.root / "out"
        b.restore(self.drive, out)
        self.assertEqual((out / "photos/a.jpg").read_bytes(), b"SECRETPHOTO" * 100)
        self.assertEqual(json.loads((out / "people.json").read_text())["name"], "Asha Example")

    def test_wrong_password_fails(self):
        b.backup(self.src, self.drive, stamp="2026-12-24")
        with patch.dict(os.environ, {"RECOVERY_BACKUP_PASSWORD": "another long password 456"}), self.assertRaises(Exception):
            b.restore(self.drive, self.root / "out")

    def test_old_copies_go_only_after_the_new_one_is_verified(self):
        for day in ("2026-12-01", "2026-12-08", "2026-12-15"):
            b.backup(self.src, self.drive, stamp=day, keep=3)
        self.drive.fail_on = max(self.drive.list("smriti-2026-12-15"))
        with self.assertRaises(OSError):
            b.backup(self.src, self.drive, stamp="2026-12-22", keep=3)
        self.assertEqual([f for f in b.complete(self.drive)], ["smriti-2026-12-01", "smriti-2026-12-08", "smriti-2026-12-15"])
        self.drive.fail_on = None
        b.backup(self.src, self.drive, stamp="2026-12-22", keep=3)
        self.assertEqual(b.complete(self.drive), ["smriti-2026-12-08", "smriti-2026-12-15", "smriti-2026-12-22"])

    def test_a_failed_run_leaves_nothing_that_fills_the_drive(self):
        self.drive.files[("smriti-2026-12-09", "junk")] = b"half"
        real = self.drive.upload

        def full(folder, path):
            if "smriti-2026-12-09" in self.drive.folders():
                raise OSError("quota")
            real(folder, path)
        self.drive.upload = full
        b.backup(self.src, self.drive, stamp="2026-12-16")
        self.assertEqual(self.drive.folders(), ["smriti-2026-12-16"])

    def test_restore_ignores_an_unfinished_backup(self):
        b.backup(self.src, self.drive, stamp="2026-12-01")
        self.drive.files[("smriti-2026-12-09", "junk")] = b"half"
        b.restore(self.drive, self.root / "out")
        self.assertTrue((self.root / "out/people.json").exists())

    def test_never_deletes_folders_it_did_not_make(self):
        self.drive.files[("My holiday", "x.jpg")] = b"x"
        for day in ("2026-12-01", "2026-12-08"):
            b.backup(self.src, self.drive, stamp=day, keep=1)
        self.assertIn("My holiday", self.drive.folders())

    def test_empty_source_or_missing_password_is_refused(self):
        (self.root / "empty").mkdir()
        with self.assertRaises(Exception):
            b.backup(self.root / "empty", self.drive, stamp="2026-12-24")
        with patch.dict(os.environ, {"RECOVERY_BACKUP_PASSWORD": ""}), self.assertRaises(Exception):
            b.backup(self.src, self.drive, stamp="2026-12-24")
        self.assertEqual(self.drive.files, {})

    def test_part_filled_folders_from_failed_days_are_removed(self):
        self.drive.files[("smriti-2026-12-01", "chunk-000001.bin")] = b"x"
        self.drive.files[("holiday photos", "keep.txt")] = b"x"
        b.backup(self.src, self.drive, stamp="2026-12-24")
        self.assertEqual(self.drive.folders(), ["holiday photos", "smriti-2026-12-24"])

    def test_a_separate_set_has_its_own_parent_folder(self):
        self.assertNotEqual(b.GoogleDrive(session=object(), collection="photos")._parent_name, b.GoogleDrive(session=object())._parent_name)


if __name__ == "__main__":
    unittest.main()
