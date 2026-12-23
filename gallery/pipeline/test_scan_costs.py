"""A scan moves only what it needs, writes the phone copies last, and runs the Facebook check by itself."""
from collections import Counter
import gzip
import hashlib
import io
import json
import re
from contextlib import redirect_stdout
import unittest
from unittest.mock import patch

from PIL import Image

import ci_scan
import ingest_facebook
import remote
import test_ci_scan

NAMES = ("photos", "people", "graph", "questions", "clusters")
FX = "state/fx.tar.gz"


def args(**on):
    values = {"eval": False, "recluster": False, "reembed": False, "fetch_facebook": False, **on}
    return type("Args", (), values)()


class CountingRemote(remote.LocalRemote):
    direct_links = True

    def __init__(self, root):
        super().__init__(root)
        self.gets, self.puts, self.order = Counter(), Counter(), []

    def get(self, key):
        self.gets[key] += 1
        return super().get(key)

    def put(self, key, data, content_type=None):
        self.puts[key] += 1
        self.order.append(key)
        return super().put(key, data, content_type)

    def reset(self):
        self.gets.clear(), self.puts.clear(), self.order.clear()


class Setup(unittest.TestCase):
    def setUp(self):
        self.h = test_ci_scan.ScanTest("test_failure_leaves_pending_and_marks_failed")
        self.h.setUp()
        self.addCleanup(self.h.tearDown)
        self.r = CountingRemote(self.h.store)
        fx = self.h.root / "fxseed" / "model"
        fx.mkdir(parents=True)
        (fx / "p00000000.json").write_text("[]")
        self.r.pack_put(FX, self.h.root / "fxseed")
        self.r.reset()

    def clear_uploads(self):
        self.r.delete([key for key, _ in self.r.ls("pending/")])

    def scan(self, **on):
        out = io.StringIO()
        with redirect_stdout(out):
            code = ci_scan.scan(args(**on), self.r)
        self.log = out.getvalue()
        return code

    def index(self):
        return self.r.get_json("web/index.json")


class TrafficTest(Setup):
    def test_new_photos_fetch_the_results_file_once(self):
        self.assertEqual(self.scan(), 0)
        self.assertEqual(self.r.gets[FX], 1)

    def test_corrections_alone_never_touch_the_results_file(self):
        self.clear_uploads()
        self.r.put_json("review/corrections/1.json", {"faces": {}, "scenes": {}, "skipped": []})
        self.r.reset()
        self.assertEqual(self.scan(), 0)
        self.assertEqual((self.r.gets[FX], self.r.puts[FX]), (0, 0))
        self.assertIsNotNone(self.r.get(FX), "the stored file is left alone")

    def test_unchanged_results_are_not_uploaded_again(self):
        self.assertEqual(self.scan(), 0)   # FakeFaces writes nothing to fx
        self.assertEqual(self.r.puts[FX], 0)

    def test_changed_results_are_uploaded(self):
        def extract(reembed=False):
            path = ci_scan.DATA / "fx" / "model"
            self.assertTrue((path / "p00000000.json").exists(), "earlier results are there before faces run")
            (path / "new.json").write_text("[1]")
        with patch.object(ci_scan.run_faces, "extract", staticmethod(extract)):
            self.assertEqual(self.scan(), 0)
        self.assertEqual(self.r.puts[FX], 1)

    def test_rejecting_a_photo_still_deletes_its_face_results(self):
        self.assertEqual(self.scan(), 0)
        photo = next(e["id"] for e in self.r.get_json("state/catalog.json") if e.get("pending"))
        fx = self.h.root / "fxseed" / "model"
        (fx / f"{photo}.json").write_text("[1]")
        self.r.pack_put(FX, self.h.root / "fxseed")
        self.clear_uploads()
        self.r.put_json(f"review/{photo}.json", {"action": "reject"})
        # a fresh runner has none of the earlier run's files
        for path in (ci_scan.DATA / "fx").rglob("*.json"):
            path.unlink()
        self.assertEqual(self.scan(), 0)
        out = self.h.root / "check"
        self.r.unpack_get(FX, out)
        self.assertEqual([p.name for p in out.rglob("*.json")], ["p00000000.json"])


class PhoneCopyTest(Setup):
    def test_copies_are_compressed_versioned_and_listed_last(self):
        self.assertEqual(self.scan(), 0)
        index = self.index()
        self.assertEqual(sorted(index["files"]), sorted(NAMES))
        for name, row in index["files"].items():
            raw = self.r.get(f"data/{name}.json")
            digest = hashlib.sha256(raw).hexdigest()[:16]
            self.assertEqual((row["hash"], row["key"]), (digest, f"web/{name}-{digest}.json"))
            self.assertEqual(gzip.decompress(self.r.get(row["key"])), raw)
        web = [key for key in self.r.order if key.startswith("web/")]
        self.assertEqual(web[-1], "web/index.json")

    def test_only_changed_files_are_written_and_one_old_version_is_kept(self):
        self.assertEqual(self.scan(), 0)
        first = self.index()["files"]
        self.r.reset()
        with redirect_stdout(io.StringIO()):
            ci_scan.write_web(self.r, {name: self.r.get(f"data/{name}.json") for name in NAMES})
        self.assertEqual(sum(self.r.puts.values()), 0, "nothing changed, nothing written")
        for turn in (b"[1]", b"[2]"):
            files = {name: self.r.get(f"data/{name}.json") for name in NAMES}
            files["photos"] = turn
            self.r.reset()
            ci_scan.write_web(self.r, files)
            self.assertEqual(sorted(re.sub(r"-.*", "", k) for k in self.r.puts), ["web/index.json", "web/photos"])
        keys = {key for key, _ in self.r.ls("web/")}
        self.assertNotIn(first["photos"]["key"], keys)
        self.assertEqual(len([k for k in keys if k.startswith("web/photos-")]), 2)
        self.assertIn(first["people"]["key"], keys)

    def test_a_failed_write_leaves_the_old_list(self):
        self.assertEqual(self.scan(), 0)
        before = self.index()
        files = {name: b"[9]" for name in NAMES}
        with patch.object(self.r, "put", side_effect=RuntimeError("down")):
            with self.assertRaises(RuntimeError):
                ci_scan.write_web(self.r, files)
        self.assertEqual(self.index(), before)
        for row in before["files"].values():
            self.assertIsNotNone(self.r.get(row["key"]))

    def test_an_empty_run_creates_missing_copies_once_without_pulling_state(self):
        self.clear_uploads()
        self.r.reset()
        self.assertEqual(self.scan(), 0)
        self.assertEqual(sorted(self.index()["files"]), sorted(NAMES))
        self.assertEqual(self.r.gets["state/people_meta.json"] + self.r.gets[FX], 0)
        self.r.reset()
        self.assertEqual(self.scan(), 0)
        self.assertEqual([k for k in self.r.puts if k.startswith("web/")], [])

    def test_other_backends_get_no_copies(self):
        self.r.direct_links = False
        self.assertEqual(self.scan(), 0)
        self.assertEqual(self.r.ls("web/"), [])
        self.assertFalse(remote.KVRemote.direct_links)
        self.assertTrue(remote.FirebaseStorageRemote.direct_links)

    def test_google_is_told_the_file_is_compressed(self):
        class Session:
            def request(self, method, url, **kw):
                self.call = (method, url, kw)
                return type("R", (), {"status_code": 200})()
        session = Session()
        remote.FirebaseStorageRemote("bucket-name", session=session).put_gzip("web/a.json", b"[1]", "application/json")
        method, _, kw = session.call
        self.assertEqual((method, kw["params"]["name"], kw["params"]["contentEncoding"]), ("POST", "web/a.json", "gzip"))
        self.assertEqual(kw["headers"]["Content-Type"], "application/json")
        self.assertEqual(gzip.decompress(kw["data"]), b"[1]")


class FacebookTest(Setup):
    def save_access(self):
        self.r.put("secrets/fb-cookies.txt", b".facebook.com\tTRUE\t/\tTRUE\t0\txs\tcookie-secret-value")
        self.r.put("secrets/fb-url.txt", b"https://www.facebook.com/some-page/photos")

    def facebook(self, code=0, photo=False):
        def main(argv):
            get = lambda name: argv[argv.index(name) + 1]
            self.argv = argv
            with open(get("--archive"), "ab") as f:
                f.write(b"seen;")
            if photo:
                dest = ci_scan.SRC / "facebook"
                dest.mkdir(parents=True, exist_ok=True)
                image = Image.effect_noise((90, 70), 80).convert("RGB")
                image.save(dest / "fb-0123456789ab.jpg", "JPEG")
            return code
        return patch.object(ingest_facebook, "main", side_effect=main)

    def test_without_saved_access_it_is_a_normal_empty_run(self):
        self.clear_uploads()
        self.r.reset()
        with self.facebook() as main:
            self.assertEqual(self.scan(fetch_facebook=True), 0)
        main.assert_not_called()
        self.assertEqual(self.r.gets["state/people_meta.json"], 0)
        self.assertEqual(self.r.get_json("status/facebook.json")["state"], "not_set_up")

    def test_nothing_new_stops_before_the_expensive_part_and_remembers(self):
        self.save_access()
        self.clear_uploads()
        self.r.put("state/fb_archive.sqlite3", b"old;")
        self.r.reset()
        with self.facebook():
            self.assertEqual(self.scan(fetch_facebook=True), 0)
        self.assertIn("--stop-after-known", self.argv)
        self.assertEqual(self.r.gets["state/people_meta.json"] + self.r.gets[FX], 0)
        self.assertEqual(self.r.get("state/fb_archive.sqlite3"), b"old;seen;")
        status = self.r.get_json("status/facebook.json")
        self.assertEqual((status["state"], status["added"]), ("ok", 0))
        self.assertIn("publish=false", (self.h.root / "output").read_text())

    def test_new_photos_wait_for_approval_and_the_archive_survives_the_pull(self):
        self.save_access()
        self.clear_uploads()
        self.r.put("state/fb_archive.sqlite3", b"old;")
        with self.facebook(photo=True):
            self.assertEqual(self.scan(fetch_facebook=True), 0)
        new = [e for e in self.r.get_json("state/catalog.json") if e["name"].startswith("fb-")]
        self.assertEqual([e.get("pending") for e in new], [True])
        self.assertEqual(self.r.get("state/fb_archive.sqlite3"), b"old;seen;")
        self.assertEqual(self.r.get_json("status/facebook.json")["added"], 1)

    def test_a_failure_is_reported_and_uploads_still_go_through(self):
        self.save_access()
        with self.facebook(code=1):
            self.assertEqual(self.scan(fetch_facebook=True), 0)
        self.assertEqual(self.r.get_json("status/facebook.json")["state"], "failed")
        self.assertTrue([e for e in self.r.get_json("state/catalog.json") if e.get("pending")])

    def test_a_failed_check_that_saved_nothing_is_retried(self):
        self.save_access()
        for stored in (None, b"old;"):
            if stored:
                self.r.put("state/fb_archive.sqlite3", stored)
            with self.facebook(code=1):   # first with uploads waiting, then on an empty run
                self.assertEqual(self.scan(fetch_facebook=True), 0)
            self.assertEqual(self.r.get("state/fb_archive.sqlite3"), stored)
            self.clear_uploads()

    def test_a_failed_scan_does_not_mark_the_photos_as_seen(self):
        self.save_access()
        self.clear_uploads()
        self.r.put("state/fb_archive.sqlite3", b"old;")
        with self.facebook(photo=True), patch.object(ci_scan.assets, "process_ids", side_effect=RuntimeError("x")):
            self.assertEqual(self.scan(fetch_facebook=True), 1)
        self.assertEqual(self.r.get("state/fb_archive.sqlite3"), b"old;")

    def test_logs_and_status_hold_no_access_details(self):
        self.save_access()
        with self.facebook(code=1):
            self.scan(fetch_facebook=True)
        text = "\n".join(l for l in self.log.splitlines() if not l.startswith("::add-mask::"))
        text += self.r.get("status/facebook.json").decode()
        self.assertNotIn("cookie-secret-value", text)
        self.assertNotIn("some-page", text)


if __name__ == "__main__":
    unittest.main()
