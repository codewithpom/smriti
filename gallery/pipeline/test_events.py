import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import events as e


def photo(pid, date=None, ph="0" * 16):
    return {"id": pid, "date": date, "ph": ph, "scene": "classroom"}


def desc(caption="x", event="", text=(), place=""):
    return {"src": "antigravity", "caption": caption, "event": event, "text": list(text), "activity": [], "objects": [],
            "setting": "", "place": place}


class EventsTest(unittest.TestCase):
    def test_same_banner_groups_undated_photos(self):
        photos = [photo("p1"), photo("p2", ph="f" * 16), photo("p3", ph="0f" * 8)]
        d = {"p1": desc(event="Inter-House Volleyball Tournament", text=["INTER-HOUSE VOLLEYBALL TOURNAMENT"]),
             "p2": desc(event="Inter House Volleyball Tournament prize distribution", text=["INTER-HOUSE VOLLEYBALL TOURNAMENT"]),
             "p3": desc(event="Teachers' Day", text=["HAPPY TEACHERS' DAY"])}
        groups = [set(g) for g in e.propose(photos, d)]
        self.assertIn({"p1", "p2"}, groups)
        self.assertFalse(any({"p1", "p3"} <= g for g in groups))

    def test_school_name_alone_never_groups(self):
        t = ["Example Mission Vidyalaya", "Exampletown, India - 000 000"]
        photos = [photo("p1"), photo("p2", ph="f" * 16)]
        self.assertFalse(any(len(g) > 1 for g in e.propose(photos, {"p1": desc(text=t), "p2": desc(text=t)})))

    def test_same_event_name_on_far_apart_dates_stays_separate(self):
        photos = [photo("p1", "2024-09-05"), photo("p2", "2025-09-05", "f" * 16)]
        d = {i: desc(event="Teachers' Day") for i in ("p1", "p2")}
        self.assertFalse(any(len(g) > 1 for g in e.propose(photos, d)))

    def test_every_photo_is_in_exactly_one_group_and_order_does_not_matter(self):
        photos = [photo(f"p{i}", "2024-01-0%d" % (i % 3 + 1), f"{i:016x}") for i in range(9)]
        d = {p["id"]: desc() for p in photos}
        a, b = e.propose(photos, d), e.propose(photos[::-1], d)
        self.assertEqual(sorted(x for g in a for x in g), sorted(p["id"] for p in photos))
        self.assertEqual({frozenset(g) for g in a}, {frozenset(g) for g in b})

    def test_printed_dates_are_read(self):
        self.assertEqual(e.printed_date(["5 Sept 2025, 10:31 am"]), "2025-09-05")
        self.assertEqual(e.printed_date(["Friday, 14/08/2026 12:46 PM GMT +05:30"]), "2026-08-14")
        self.assertEqual(e.printed_date(["12 Dec 2024, 9:39 am"]), "2024-12-12")
        for bad in (["India - 000000"], ["MB 27 28 29"], ["31/02/2025"], []):
            self.assertIsNone(e.printed_date(bad))

    def test_short_years_on_a_blackboard_are_read(self):
        self.assertEqual(e.printed_date(["05.09.25"]), "2025-09-05")
        for bad in (["4.42.37"], ["1.2.25.4"], ["7/8"], ["version 1.2.3"]):
            self.assertIsNone(e.printed_date(bad))

    def test_a_phone_stamp_with_the_month_first_is_read(self):
        self.assertEqual(e.printed_date(["12/19/2026, 19:47"]), "2026-12-19")
        self.assertEqual(e.printed_date(["05/09/2025, 10:00"]), "2025-09-05")   # could be either: India writes the day first
        self.assertIsNone(e.printed_date(["12/19/2026"]))

    def test_a_plaque_does_not_date_the_photo(self):
        self.assertIsNone(e.printed_date(["ON THE AUSPICIOUS OCCASION OF A FESTIVAL - ON FRIDAY, 27 JUNE 2025"]))
        self.assertIsNone(e.printed_date(["Inaugurated on 27.06.2025"]))

    def test_a_day_photos_were_shared_is_not_the_day_they_were_taken(self):
        photos = [photo(f"p{i}", "2026-10-30") for i in range(4)] + [photo("ok", "2026-07-20")]
        d = {"p0": desc(text=["05.09.25"]), "p1": desc(text=["12 Dec 2024"])}
        self.assertEqual(e.real_dates(photos, d), {"p0": "2025-09-05", "p1": "2024-12-12", "p2": None, "p3": None, "ok": "2026-07-20"})
        bulk = [photo(f"b{i}", "2026-11-02") for i in range(e.SHARED_DAY)]
        self.assertEqual(set(e.real_dates(bulk, {}).values()), {None})

    def test_a_day_with_photos_from_everywhere_was_a_day_of_sharing(self):
        mixed = [{**photo(f"m{i}", "2026-10-31"), "scene": f"s{i % 5}"} for i in range(10)]
        self.assertEqual(set(e.real_dates(mixed, {}).values()), {None})
        for few in (mixed[:9], [{**p, "scene": "s1"} for p in mixed]):   # a small day, and one event with many photos
            self.assertEqual(set(e.real_dates(few, {}).values()), {"2026-10-31"})

    def test_review_reply_cannot_add_or_lose_photos(self):
        ids = ["p1", "p2", "p3"]
        ok = json.dumps({"events": [{"name": "Sports Day", "photos": ["p1.jpg", "p2.jpg", "p9.jpg"], "sure": True}]})
        got = e.apply_reply(ids, ok)
        self.assertEqual([(g["name"], g["photos"], g["sure"]) for g in got if g["name"]], [("Sports Day", ["p1", "p2"], True)])
        self.assertEqual(sorted(x for g in got for x in g["photos"]), ids)
        twice = json.dumps({"events": [{"name": "A", "photos": ["p1"], "sure": True}, {"name": "B", "photos": ["p1", "p2", "p3"], "sure": True}]})
        self.assertEqual(sorted(x for g in e.apply_reply(ids, twice) for x in g["photos"]), ids)

    def test_garbage_reply_keeps_the_group_as_unsure(self):
        got = e.apply_reply(["p1", "p2"], "sorry")
        self.assertEqual([(g["photos"], g["sure"]) for g in got], [(["p1", "p2"], False)])

    def test_a_used_up_quota_is_named_and_never_read_as_a_reply(self):
        spent = e.subprocess.CompletedProcess([], 1, "", "AGY_ERROR: RESOURCE_EXHAUSTED")
        with patch.object(e.subprocess, "run", return_value=spent), self.assertRaises(e.QuotaReached):
            e.run_agy([], ".", 1)

    def test_a_failed_review_keeps_the_names_already_found(self):
        def quota(*args, **kwargs):
            raise TimeoutError
        old = [{"id": "e1", "name": "Sports Day", "photos": ["a", "b"], "sure": True}]
        with tempfile.TemporaryDirectory() as tmp:
            for pid in "abc":
                (Path(tmp) / f"{pid}.jpg").write_bytes(b"x")
            with contextlib.redirect_stdout(io.StringIO()):
                got = e.review([["a", "b", "c"]], {}, Path(tmp), runner=quota, old_events=old)
        self.assertEqual([(x["name"], x["photos"], x["sure"]) for x in got], [("Sports Day", ["a", "b"], True), ("", ["c"], False)])

    def test_event_ids_are_stable_when_a_photo_joins(self):
        old = e.assign_ids([{"name": "Sports Day", "photos": ["p1", "p2", "p3"], "sure": True}], [])
        new = e.assign_ids([{"name": "Sports Day", "photos": ["p1", "p2", "p3", "p4"], "sure": True}], old)
        self.assertEqual(old[0]["id"], new[0]["id"])


if __name__ == "__main__":
    unittest.main()
