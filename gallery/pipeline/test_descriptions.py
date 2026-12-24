import tempfile
import unittest
from pathlib import Path

import descriptions as d

RAW = {"caption": " Boys  play ", "event": "Sports Day", "activity": ["Playing", "playing", 3], "objects": "ball",
       "text": ["HOUSE A"], "setting": "Outdoor", "place": "playground"}


class DescriptionsTest(unittest.TestCase):
    def test_clean_normalises_and_dedupes(self):
        row = d.clean(RAW, "antigravity")
        self.assertEqual((row["caption"], row["activity"], row["objects"], row["setting"]), ("Boys play", ["Playing"], ["ball"], "outdoor"))

    def test_open_rows_lose_event_and_text(self):
        row = d.clean(RAW, "open")
        self.assertEqual((row["event"], row["text"]), ("", []))

    def test_bad_rows_are_refused(self):
        for bad in (None, [], "x", {}, {"caption": ""}, {"caption": 5}):
            self.assertIsNone(d.clean(bad, "antigravity"))
        with self.assertRaises(ValueError):
            d.clean(RAW, "other")

    def test_open_never_replaces_antigravity_but_antigravity_replaces_open(self):
        s = {"version": 1, "photos": {}}
        self.assertEqual(d.merge(s, {"p1": RAW}, "open", "m"), 1)
        self.assertEqual(d.merge(s, {"p1": RAW}, "antigravity", "g"), 1)
        self.assertEqual(d.merge(s, {"p1": {**RAW, "caption": "worse"}}, "open", "m"), 0)
        self.assertEqual((s["photos"]["p1"]["src"], s["photos"]["p1"]["caption"]), ("antigravity", "Boys play"))

    def test_save_and_load(self):
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "descriptions.json"
            self.assertEqual(d.load(p)["photos"], {})
            s = d.load(p)
            d.merge(s, {"p1": RAW}, "antigravity", "g")
            d.save(p, s)
            self.assertEqual(d.load(p), s)
            self.assertEqual([x.name for x in Path(t).iterdir()], ["descriptions.json"])

    def test_open_only_fills_gaps_on_the_site(self):
        s = {"version": 1, "photos": {}}
        d.merge(s, {"p1": RAW}, "open", "m")
        self.assertEqual(d.fields_for(s["photos"]["p1"], {"alt": "old", "text": ["T"]})["alt"], "old")
        self.assertEqual(d.fields_for(s["photos"]["p1"], {})["alt"], "Boys play")
        d.merge(s, {"p1": RAW}, "antigravity", "g")
        got = d.fields_for(s["photos"]["p1"], {"alt": "old", "text": ["T", "house a"]})
        self.assertEqual((got["alt"], got["text"], got["place"]), ("Boys play", ["HOUSE A", "T"], "playground"))
        self.assertEqual(d.fields_for(None, {"activity": "singing"})["activity"], ["singing"])


if __name__ == "__main__":
    unittest.main()
