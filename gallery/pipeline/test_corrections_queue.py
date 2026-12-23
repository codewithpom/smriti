import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import ci_scan


class FakeRemote:
    def __init__(self, files):
        self.files = {k: json.dumps(v).encode() for k, v in files.items()}

    def get(self, key):
        return self.files.get(key)

    def get_json(self, key, default=None):
        return json.loads(self.files[key]) if key in self.files else default

    def ls(self, prefix):
        return [(k, len(v)) for k, v in self.files.items() if k.startswith(prefix)]


class CorrectionsQueue(unittest.TestCase):
    def setUp(self):
        self.data = Path(tempfile.mkdtemp())
        patch = mock.patch.object(ci_scan, "DATA", self.data)
        patch.start()
        self.addCleanup(patch.stop)

    def corrections(self):
        return json.loads((self.data / "corrections.json").read_text(encoding="utf-8"))

    def test_nothing_queued(self):
        self.assertEqual(ci_scan._merge_corrections(FakeRemote({})), [])
        self.assertFalse((self.data / "corrections.json").exists())

    def test_every_queued_file_is_merged_in_order_and_returned_for_deletion(self):
        remote = FakeRemote({
            "review/corrections/0000000000002-b.json": {"faces": {"p1:0": "S2"}, "scenes": {}},
            "review/corrections/0000000000001-a.json": {"faces": {"p1:0": "S1", "p2:0": "none"}, "scenes": {"p3": "field"}},
            "review/corrections.json": {"faces": {"p9:0": "S9"}, "scenes": {}},
            "review/p0000abcd.json": {"action": "approve"},
        })
        used = ci_scan._merge_corrections(remote)
        self.assertEqual(sorted(used), ["review/corrections.json", "review/corrections/0000000000001-a.json", "review/corrections/0000000000002-b.json"])
        self.assertEqual(self.corrections()["faces"], {"p9:0": "S9", "p1:0": "S2", "p2:0": "none"})
        self.assertEqual(self.corrections()["scenes"], {"p3": "field"})

    def test_students_are_created_before_their_answers_and_not_left_in_corrections(self):
        remote = FakeRemote({"review/corrections/1-a.json": {
            "faces": {"p1:0": "S1050"}, "scenes": {}, "students": [{"reg_no": "1050", "name": "New Person", "batch": "MB28"}]}})
        ci_scan._merge_corrections(remote)
        meta = json.loads((self.data / "people_meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["S1050"]["name"], "New Person")
        self.assertEqual(json.loads((self.data / "extra_students.json").read_text(encoding="utf-8"))[0]["reg_no"], "1050")
        self.assertNotIn("students", self.corrections())
        self.assertEqual(self.corrections()["faces"], {"p1:0": "S1050"})

    def test_a_bad_student_or_unreadable_file_does_not_stop_the_scan(self):
        remote = FakeRemote({"review/corrections/2-b.json": {"faces": {"p1:0": "none"}, "scenes": {}, "students": [{"reg_no": "x"}, "junk"]}})
        remote.files["review/corrections/1-a.json"] = b"{broken"
        used = ci_scan._merge_corrections(remote)
        self.assertEqual(len(used), 2)
        self.assertEqual(self.corrections()["faces"], {"p1:0": "none"})


if __name__ == "__main__":
    unittest.main()
