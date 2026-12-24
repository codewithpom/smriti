import tempfile
import unittest
from pathlib import Path

import storage_copy
from remote import LocalRemote


class StorageCopyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.remote = LocalRemote(self.root / "store")
        self.remote.put("state/catalog.json", b"[1]")
        self.remote.put("img/a.webp", b"live")

    def tearDown(self):
        self.tmp.cleanup()

    def test_pull_takes_everything_but_earlier_restores(self):
        self.remote.put("restored/old/img/a.webp", b"old")
        self.assertEqual(storage_copy.pull(self.remote, self.root / "copy"), 2)
        self.assertEqual((self.root / "copy/img/a.webp").read_bytes(), b"live")
        self.assertFalse((self.root / "copy/restored").exists())

    def test_push_never_touches_live_files(self):
        copy = self.root / "copy"
        (copy / "img").mkdir(parents=True)
        (copy / "img/a.webp").write_bytes(b"from backup")
        storage_copy.push(self.remote, copy, "t1")
        self.assertEqual(self.remote.get("img/a.webp"), b"live")
        self.assertEqual(self.remote.get("restored/t1/img/a.webp"), b"from backup")

    def test_empty_storage_is_an_error_so_good_backups_are_not_pushed_out(self):
        self.assertEqual(storage_copy.main(["pull", str(self.root / "x")], LocalRemote(self.root / "nothing")), 1)

    def test_a_missing_file_fails_the_backup(self):
        real = self.remote.pull_dir

        def partial(prefix, dest):
            count = real(prefix, dest)
            (Path(dest) / "img/a.webp").unlink()
            return count
        self.remote.pull_dir = partial
        self.assertEqual(storage_copy.main(["pull", str(self.root / "copy")], self.remote), 1)

    def test_a_file_that_reads_back_empty_fails_the_backup(self):
        real = self.remote.pull_dir

        def emptied(prefix, dest):
            count = real(prefix, dest)
            (Path(dest) / "img/a.webp").write_bytes(b"")
            return count
        self.remote.pull_dir = emptied
        self.assertEqual(storage_copy.main(["pull", str(self.root / "copy")], self.remote), 1)


if __name__ == "__main__":
    unittest.main()
