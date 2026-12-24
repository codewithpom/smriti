"""build.py puts AI descriptions, events and places on the photos the site reads."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build
import descriptions
import remote

ROW = {"caption": "Boys receive a trophy", "event": "Volleyball final", "activity": ["cheering"], "objects": ["trophy"],
       "text": ["HOUSE A"], "setting": "indoor", "place": "auditorium"}


def entry(pid):
    return {"id": pid, "name": pid + ".jpg", "scene": "outdoor-other", "date": None, "width": 10, "height": 10}


class BuildDescriptionsTest(unittest.TestCase):
    def build(self, **files):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            files = {"catalog": [entry("p1"), entry("p2")], "tags_shard_a": {"p2": {"alt": "Old words", "activity": ["singing"], "mood": ["calm"]}}, **files}
            for name, value in files.items():
                (data / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")
            with patch.object(build, "DATA", data):
                build.main()
            return {p["id"]: p for p in json.loads((data / "photos.json").read_text(encoding="utf-8"))}

    def test_without_descriptions_nothing_changes(self):
        got = self.build()
        self.assertEqual((got["p1"]["alt"], got["p2"]["alt"], got["p2"]["activity"]), ("", "Old words", ["singing"]))
        self.assertNotIn("event", got["p1"])

    def test_antigravity_replaces_and_keeps_mood(self):
        s = {"version": 1, "photos": {}}
        descriptions.merge(s, {"p1": ROW, "p2": ROW}, "antigravity", "g")
        got = self.build(descriptions=s)
        self.assertEqual((got["p2"]["alt"], got["p2"]["mood"], got["p1"]["place"]), ("Boys receive a trophy", ["calm"], "auditorium"))

    def test_events_give_a_name_and_only_sure_ones_give_a_date(self):
        events = {"version": 1, "events": [{"id": "e1", "name": "Volleyball final", "date": "2025-01-02", "photos": ["p1"], "sure": True},
                                           {"id": "e2", "name": "Maybe Holi", "date": "2025-03-14", "photos": ["p2"], "sure": False}]}
        got = self.build(events=events)
        self.assertEqual((got["p1"]["event"], got["p1"]["date"]), ({"id": "e1", "name": "Volleyball final"}, "2025-01-02"))
        self.assertNotIn("event", got["p2"])
        self.assertIsNone(got["p2"]["date"])

    def test_a_date_printed_in_the_photo_replaces_the_day_it_was_shared(self):
        s = {"version": 1, "photos": {}}
        descriptions.merge(s, {"p1": {**ROW, "text": ["5 Sept 2025"]}, "p2": ROW}, "antigravity", "g")
        got = self.build(catalog=[{**entry(p), "date": "2026-10-30"} for p in ("p1", "p2")], descriptions=s)
        self.assertEqual((got["p1"]["date"], got["p2"]["date"]), ("2025-09-05", "2026-10-30"))   # nothing better is known for p2

    def test_a_day_of_sharing_is_shown_as_that_and_not_as_the_date(self):
        s = {"version": 1, "photos": {}}
        ids = ("p1", "p2", "p3")
        descriptions.merge(s, {"p1": {**ROW, "text": ["5 Sept 2025"]}, "p2": {**ROW, "text": ["12 Dec 2024"]}, "p3": ROW}, "antigravity", "g")
        got = self.build(catalog=[{**entry(p), "date": "2026-10-30"} for p in ids], descriptions=s)
        self.assertEqual((got["p3"]["date"], got["p3"]["shared"]), (None, "2026-10-30"))
        self.assertNotIn("shared", got["p1"])

    def test_an_open_model_row_never_empties_old_tags(self):
        s = {"version": 1, "photos": {}}
        descriptions.merge(s, {"p2": {"caption": "Boys on a stage"}}, "open", "m")
        got = self.build(descriptions=s, tags_shard_a={"p2": {"activity": ["singing"], "objects": ["harmonium"]}})["p2"]
        self.assertEqual((got["alt"], got["activity"], got["objects"]), ("Boys on a stage", ["singing"], ["harmonium"]))

    def test_a_waiting_photo_shows_nothing_and_a_known_place_shows(self):
        s = {"version": 1, "photos": {}}
        descriptions.merge(s, {"p1": ROW, "p2": ROW}, "antigravity", "g")
        where = {"place": "City Museum", "confidence": "high"}
        got = self.build(catalog=[entry("p1"), {**entry("p2"), "pending": True}], descriptions=s,
                         places={"version": 1, "photos": {"p1": where, "p2": where}})
        self.assertEqual((list(got), got["p1"]["place"]), (["p1"], "City Museum"))

    def scene_questions(self, scene, tag, row=None):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            s = {"version": 1, "photos": {}}
            if row:
                descriptions.merge(s, {"p1": row}, "antigravity", "g")
            for name, value in {"catalog": [{**entry("p1"), "scene": scene}], "descriptions": s, "tags_shard_a": {"p1": tag}}.items():
                (data / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")
            with patch.object(build, "DATA", data):
                build.main()
            questions = json.loads((data / "questions.json").read_text(encoding="utf-8"))
        return [q["options"] for q in questions if q["type"] == "scene"]

    def test_scene_questions_offer_only_real_places(self):
        self.assertEqual(self.scene_questions("uploads", {"scene": "classroom", "confidence": 0.9}), [["classroom"]])

    def test_a_place_the_description_settles_is_not_asked(self):
        unsure = {"scene": "library", "confidence": 0.3}
        self.assertEqual(self.scene_questions("outdoor-other", unsure, {**ROW, "place": "classroom"}), [])
        self.assertEqual(self.scene_questions("classroom", unsure, {**ROW, "place": "classroom"}), [])
        self.assertEqual(self.scene_questions("library", unsure, {**ROW, "place": "classroom"}), [["library", "classroom"]])   # they disagree
        self.assertEqual(len(self.scene_questions("classroom", unsure)), 1)   # nobody has described it

    def test_the_new_files_travel_with_the_private_state(self):
        for name in ("descriptions.json", "events.json", "places.json", "vectors.json"):
            self.assertIn(name, remote.STATE_ALLOWLIST)


if __name__ == "__main__":
    unittest.main()
