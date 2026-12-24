import base64
import json
import math
import tempfile
import unittest
from pathlib import Path

import vectors

PHOTOS = [{"id": "p1", "scene": "dining-hall", "alt": "Boys eat", "event": {"id": "e1", "name": "Feast"}, "people": ["S1"], "objects": ["plates"],
           "activity": [], "text": ["MENU"]},
          {"id": "p2", "scene": "classroom", "alt": "", "people": ["S1"], "objects": [], "activity": [], "text": []}]


class VectorsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "vectors.json"
        self.asked = []

    def tearDown(self):
        self.tmp.cleanup()

    def embed(self, texts):
        self.asked.append(list(texts))
        return [[float(len(t) % 7 + 1)] + [1.0] * 255 for t in texts]

    def test_text_never_holds_people_and_photos_without_words_are_skipped(self):
        text = vectors.text_for(PHOTOS[0])
        self.assertIn("Boys eat", text)
        self.assertIn("Feast", text)
        self.assertIn("dining hall", text)
        self.assertNotIn("S1", text)
        self.assertEqual(vectors.text_for(PHOTOS[1]), "")

    def test_file_is_small_unit_length_and_keeps_hashes_private(self):
        vectors.update(PHOTOS, self.path, self.embed)
        f = json.loads(self.path.read_text())
        self.assertEqual((f["version"], f["dims"], f["ids"]), (1, 256, ["p1"]))
        raw = base64.b64decode(f["data"])
        self.assertEqual(len(raw), 256)
        self.assertAlmostEqual(math.hypot(*[(b - 256 if b > 127 else b) / 127 for b in raw]), 1, delta=0.06)

    def test_only_changed_photos_are_sent_again(self):
        self.assertEqual(vectors.update(PHOTOS, self.path, self.embed), 1)
        self.assertEqual(vectors.update(PHOTOS, self.path, self.embed), 0)
        changed = [{**PHOTOS[0], "alt": "Boys cook"}, PHOTOS[1]]
        self.assertEqual(vectors.update(changed, self.path, self.embed), 1)
        self.assertEqual(len(self.asked), 2)

    def test_removed_photos_leave_the_file(self):
        vectors.update(PHOTOS, self.path, self.embed)
        vectors.update([PHOTOS[1]], self.path, self.embed)
        self.assertEqual(json.loads(self.path.read_text())["ids"], [])

    def test_a_failing_service_keeps_the_old_file_and_never_raises(self):
        vectors.update(PHOTOS, self.path, self.embed)
        before = self.path.read_bytes()

        def broken(texts):
            raise OSError("no permission")
        self.assertEqual(vectors.update([{**PHOTOS[0], "alt": "new"}], self.path, broken), 0)
        self.assertEqual(json.loads(self.path.read_text())["ids"], json.loads(before)["ids"])

    def test_wrong_shaped_answers_are_refused(self):
        for bad in ([[1.0, 2.0]], [], [[float("nan")] * 256], [[0.0] * 256]):
            self.assertEqual(vectors.update(PHOTOS, self.path, lambda texts, bad=bad: bad), 0)


if __name__ == "__main__":
    unittest.main()
