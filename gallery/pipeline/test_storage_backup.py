import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import storage_backup as s
from remote import LocalRemote
from test_drive_backup import FakeDrive, PW


class Counting(LocalRemote):
    def __init__(self, root):
        super().__init__(root)
        self.fetched = []

    def fetch(self, keys, dest):
        self.fetched += list(keys)
        super().fetch(keys, dest)


class StorageBackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.remote = Counting(self.root / "storage")
        self.drive = FakeDrive()
        self.env = patch.dict(os.environ, PW)
        self.env.start()
        self.remote.put("img/a.jpg", b"SECRETPHOTO-A" * 50)
        self.remote.put("img/b.jpg", b"SECRETPHOTO-B" * 50)
        self.remote.put("data/people.json", b'{"name":"Asha Example"}')

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def day(self, number, **kw):
        self.remote.fetched = []
        return s.backup(self.remote, self.drive, stamp=f"2026-12-{number:02d}", **kw)

    def restored(self, name=None):
        out = self.root / f"out-{len(list(self.root.iterdir()))}"
        s.restore(self.drive, out, name)
        return {p.relative_to(out).as_posix(): p.read_bytes() for p in out.rglob("*") if p.is_file()}

    def stored(self):
        return {key: self.remote.get(key) for key, _ in self.remote.ls("")}

    def test_only_what_changed_is_downloaded(self):
        self.assertEqual(self.day(1), (3, 3))
        self.assertEqual(self.day(2), (3, 0))
        self.assertEqual(self.remote.fetched, [])
        self.remote.put("data/people.json", b'{"name":"Bina Example"}')
        self.remote.put("img/c.jpg", b"new")
        self.assertEqual(self.day(3), (4, 2))
        self.assertEqual(sorted(self.remote.fetched), ["data/people.json", "img/c.jpg"])
        self.assertEqual(self.restored(), self.stored())
        self.assertEqual(self.restored("snap-2026-12-01")["data/people.json"], b'{"name":"Asha Example"}')

    def test_nothing_readable_reaches_drive(self):
        self.day(1)
        blob = b"".join(self.drive.files.values()) + " ".join(f"{f}/{n}" for f, n in self.drive.files).encode()
        for word in (b"SECRETPHOTO", b"Asha", b"a.jpg", b"people.json"):
            self.assertNotIn(word, blob)

    def test_a_deleted_file_expires_and_the_rest_is_not_downloaded_again(self):
        self.day(1, keep=2)
        self.remote.delete(["img/a.jpg"])
        for number in (2, 3):
            self.day(number, keep=2)
            self.assertEqual(self.remote.fetched, [])
        left = {f for f, _ in self.drive.files}
        self.assertIn("pack-2026-12-02-001", left)   # b.jpg was rewritten without a.jpg
        self.assertEqual(s.snapshots(self.drive), ["snap-2026-12-02", "snap-2026-12-03"])
        self.assertEqual(self.restored(), self.stored())
        self.assertNotIn("pack-2026-12-01-001", left)   # the pack that held a.jpg

    def test_a_failed_run_keeps_the_old_backup_and_is_cleaned_up_later(self):
        self.day(1)
        self.remote.put("img/c.jpg", b"new")
        self.drive.fail_on = "complete.json"
        with self.assertRaises(OSError):
            self.day(2)
        self.drive.fail_on = None
        self.assertEqual(s.snapshots(self.drive), ["snap-2026-12-01"])
        self.day(3)
        self.assertEqual(self.restored(), self.stored())
        self.assertFalse([f for f, _ in self.drive.files if "2026-12-02" in f])

    def test_the_first_run_reuses_an_earlier_full_copy(self):
        full = FakeDrive()
        s.drive_backup.backup(self.root / "storage", full, stamp="2026-11-28")
        self.remote.put("img/c.jpg", b"new since that copy")
        self.remote.put("img/a.jpg", b"SECRETPHOTO-Z" * 50)   # same size, different content
        before = dict(full.files)
        self.assertEqual(self.day(1, seed=full), (4, 2))
        self.assertEqual(sorted(self.remote.fetched), ["img/a.jpg", "img/c.jpg"])
        self.assertEqual(self.restored(), self.stored())
        self.assertEqual(full.files, before)

    def test_an_upload_time_proves_a_file_is_in_the_full_copy(self):
        path = self.root / "f"
        path.write_bytes(b"abc")
        self.assertTrue(s._same(path, 3, "at:2026-12-26T17:40:00Z", "2026-12-27"))
        self.assertFalse(s._same(path, 3, "at:2026-12-27T01:00:00Z", "2026-12-27"))
        self.assertFalse(s._same(path, 4, "at:2026-12-26T17:40:00Z", "2026-12-27"))

    def test_a_sudden_loss_of_most_files_changes_nothing(self):
        self.day(1)
        before = dict(self.drive.files)
        self.remote.delete(["img/a.jpg", "img/b.jpg"])
        with self.assertRaises(s.BackupError):
            self.day(2, keep=1)
        self.assertEqual(self.drive.files, before)

    def test_empty_storage_or_a_bad_read_is_refused(self):
        with self.assertRaises(s.BackupError):
            s.backup(LocalRemote(self.root / "empty"), self.drive, stamp="2026-12-01")
        with patch.object(Counting, "inventory", return_value={"img/a.jpg": (1, None)}), self.assertRaises(s.BackupError):
            self.day(1)
        self.assertEqual(s.snapshots(self.drive), [])


if __name__ == "__main__":
    unittest.main()
