import contextlib
import io
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import send_results
from remote import LocalRemote

NOW = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)


def row(src, caption, at="2026-12-24T10:00:00+00:00"):
    return {"src": src, "model": "m", "at": at, "caption": caption}


class SendResultsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name) / "out"
        self.out.mkdir()
        self.remote = LocalRemote(Path(self.tmp.name) / "store")
        self.remote.put_json("state/catalog.json", [{"id": "p1"}, {"id": "p2"}, {"id": "p3"}])
        self.remote.put_json("state/descriptions.json", {"version": 1, "photos": {
            "p1": row("open", "quick words"), "p2": row("open", "only in storage")}})
        self.write("descriptions", {"version": 1, "photos": {"p1": row("antigravity", "good words"), "gone": row("antigravity", "deleted")}})
        self.write("events", {"version": 1, "events": [{"id": "e1", "name": "Holi", "date": None, "photos": ["p1", "gone"], "sure": True},
                                                       {"id": "e2", "name": "", "date": None, "photos": ["gone"], "sure": False}]})

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, value):
        (self.out / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")

    def run_it(self, *args):
        text = io.StringIO()
        with contextlib.redirect_stdout(text):
            code = send_results.main(["--out", str(self.out), *args], self.remote, NOW)
        self.assertNotIn("good words", text.getvalue())
        return code

    def test_without_write_nothing_changes(self):
        before = dict(self.remote.ls(""))
        self.assertEqual(self.run_it(), 0)
        self.assertEqual(dict(self.remote.ls("")), before)

    def test_results_are_merged_and_the_old_file_is_kept_on_the_pc(self):
        old = self.remote.get("state/descriptions.json")
        self.assertEqual(self.run_it("--write"), 0)
        got = self.remote.get_json("state/descriptions.json")["photos"]
        self.assertEqual({pid: r["caption"] for pid, r in got.items()}, {"p1": "good words", "p2": "only in storage"})
        self.assertEqual([(e["id"], e["photos"]) for e in self.remote.get_json("state/events.json")["events"]], [("e1", ["p1"])])
        self.assertEqual([p.read_bytes() for p in self.out.glob("live_backup/*/descriptions.json")], [old])
        self.assertIsNotNone(self.remote.get_json(send_results.MARKER))

    def test_a_better_description_in_storage_is_never_replaced(self):
        self.remote.put_json("state/descriptions.json", {"version": 1, "photos": {"p1": row("antigravity", "kept")}})
        self.write("descriptions", {"version": 1, "photos": {"p1": row("open", "worse", "2026-12-25T10:00:00+00:00")}})
        self.run_it("--write")
        self.assertEqual(self.remote.get_json("state/descriptions.json")["photos"]["p1"]["caption"], "kept")

    def test_nothing_is_sent_while_a_scan_runs(self):
        self.remote.put_json("status/scan.json", {"state": "running", "updatedAt": "2026-12-24T11:30:00Z"})
        self.assertEqual(self.run_it("--write"), 1)
        self.assertIsNone(self.remote.get("state/events.json"))
        self.remote.put_json("status/scan.json", {"state": "running", "updatedAt": "2026-12-23T11:30:00Z"})   # it crashed
        self.assertEqual(self.run_it("--write"), 0)


if __name__ == "__main__":
    unittest.main()
