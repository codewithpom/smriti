import json
import tempfile
import unittest
from pathlib import Path

import describe_open as o
import descriptions

GOOD = json.dumps({"caption": "Boys sit in a classroom", "event": "Made up", "activity": ["sitting"], "objects": ["desk"],
                   "text": ["SUNSHINE"], "setting": "indoor", "place": "classroom"})


class Clock:
    def __init__(self, step):
        self.t, self.step = 0, step

    def __call__(self):
        self.t += self.step
        return self.t


class DescribeOpenTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = self.root / "descriptions.json"
        self.items = []
        for i in range(5):
            f = self.root / f"{i}.jpg"
            f.write_bytes(b"x")
            self.items.append((f"p{i}", f))

    def tearDown(self):
        self.tmp.cleanup()

    def test_describes_only_photos_without_a_row(self):
        s = descriptions.load(self.store)
        descriptions.merge(s, {"p0": json.loads(GOOD)}, "antigravity", "g")
        descriptions.merge(s, {"p1": json.loads(GOOD)}, "open", "m")
        descriptions.save(self.store, s)
        asked = []
        got = o.describe(self.items, self.store, ask=lambda p: asked.append(p.stem) or GOOD, limit=10, seconds=999)
        self.assertEqual((asked, got["done"]), (["2", "3", "4"], 3))
        self.assertEqual(descriptions.load(self.store)["photos"]["p0"]["src"], "antigravity")

    def test_never_keeps_the_open_models_text_or_event(self):
        o.describe(self.items[:1], self.store, ask=lambda p: GOOD, limit=1, seconds=999)
        row = descriptions.load(self.store)["photos"]["p0"]
        self.assertEqual((row["src"], row["text"], row["event"]), ("open", [], ""))

    def test_limit_and_time_budget(self):
        self.assertEqual(o.describe(self.items, self.store, ask=lambda p: GOOD, limit=2, seconds=999)["done"], 2)
        got = o.describe(self.items, self.store, ask=lambda p: GOOD, limit=99, seconds=25, clock=Clock(10))
        self.assertLess(got["done"], 3)
        self.assertGreater(got["left"], 0)

    def test_one_bad_photo_does_not_stop_the_rest(self):
        def ask(p):
            if p.stem == "1":
                raise OSError("boom")
            return "not json" if p.stem == "2" else GOOD
        got = o.describe(self.items, self.store, ask=ask, limit=99, seconds=999)
        self.assertEqual((got["done"], got["failed"]), (3, 2))

    def test_a_model_that_cannot_start_never_breaks_the_scan(self):
        def broken():
            raise RuntimeError("no model")
        got = o.run(self.items, self.store, start=broken, limit=5, seconds=999)
        self.assertEqual((got["done"], got["unavailable"]), (0, True))

    def test_nothing_to_do_never_starts_the_model(self):
        o.run([], self.store, start=lambda: self.fail("started"), limit=5, seconds=999)

    def test_downloads_are_pinned(self):
        for item in o.DOWNLOADS:
            self.assertRegex(item["sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(item["url"].startswith("https://"))


if __name__ == "__main__":
    unittest.main()
