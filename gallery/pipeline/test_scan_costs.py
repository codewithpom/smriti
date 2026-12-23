"""A scan moves only what it needs, writes the phone copies last, and runs the Facebook check by itself."""
from collections import Counter
import hashlib
import io
import json
from contextlib import redirect_stdout
import tomllib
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


class DataVersionTest(Setup):
    def test_versions_match_the_stored_files_and_follow_changes(self):
        self.assertEqual(self.scan(), 0)
        first = ci_scan.data_versions(self.r)
        self.assertEqual(first, ",".join(
            f"{name}:{hashlib.sha256(self.r.get(f'data/{name}.json')).hexdigest()[:16]}" for name in NAMES))
        self.r.put("data/photos.json", b"[1]")
        changed = ci_scan.data_versions(self.r)
        self.assertNotEqual(changed.split(",")[0], first.split(",")[0])
        self.assertEqual(changed.split(",")[1:], first.split(",")[1:])

    def test_the_site_settings_carry_the_versions(self):
        env = {"PAGES_PROJECT": "site", "FIREBASE_PROJECT_ID": "p", "GITHUB_REPOSITORY": "o/r",
               "PHOTOS_BACKEND": "firebase", "FIREBASE_STORAGE_BUCKET": "bucket", "LIVE_WORKER": "live"}
        versions = "photos:" + "a" * 16
        settings = tomllib.loads(ci_scan.pages_config(env, versions))
        self.assertEqual(settings["vars"]["WEB_FILES"], versions)
        self.assertEqual(len(settings["durable_objects"]["bindings"]), 2)
        self.assertNotIn("WEB_FILES", tomllib.loads(ci_scan.pages_config(env))["vars"])

    def test_no_extra_copies_are_stored(self):
        self.assertEqual(self.scan(), 0)
        self.assertEqual(self.r.ls("web/"), [])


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
