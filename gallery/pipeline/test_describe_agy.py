import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import describe_agy as a
import descriptions

ROW = {"caption": "Boys play", "event": "", "activity": [], "objects": [], "text": [], "setting": "outdoor", "place": ""}


class DescribeAgyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.photos = self.root / "photos"
        self.photos.mkdir()
        self.ids = [f"p{i:08x}" for i in range(12)]
        for i in self.ids:
            Image.new("RGB", (8, 8)).save(self.photos / f"{i}.jpg")
        self.store = self.root / "descriptions.json"

    def tearDown(self):
        self.tmp.cleanup()

    def test_parse_accepts_fenced_json_and_ignores_unknown_files(self):
        out = "Sure!\n```json\n" + json.dumps({"p1.jpg": ROW, "evil.jpg": ROW, "p2.jpg": "no"}) + "\n```\n"
        self.assertEqual(list(a.parse_output(out, ["p1", "p2"])), ["p1"])

    def test_parse_returns_empty_on_garbage(self):
        for bad in ("", "quota exceeded", "{", "[1]", "```json\n{]\n```"):
            self.assertEqual(a.parse_output(bad, ["p1"]), {})

    def test_todo_puts_undescribed_first_and_skips_done(self):
        store = {"version": 1, "photos": {}}
        descriptions.merge(store, {self.ids[0]: ROW}, "antigravity", "g")
        descriptions.merge(store, {self.ids[1]: ROW}, "open", "m")
        photos = [{"id": i, "alt": "old" if n < 6 else ""} for n, i in enumerate(self.ids)]
        got = a.todo(photos, store, self.photos)
        self.assertNotIn(self.ids[0], got)
        self.assertIn(self.ids[1], got)
        self.assertEqual(set(got[:6]), set(self.ids[6:]))

    def test_todo_skips_photos_with_no_file(self):
        self.assertEqual(a.todo([{"id": "pmissing", "alt": ""}], {"version": 1, "photos": {}}, self.photos), [])

    def test_command_is_sandboxed_and_the_prompt_carries_no_private_words(self):
        cmd = a.command("some-model", 160)
        self.assertIn("--sandbox", cmd)
        self.assertEqual(cmd[cmd.index("--model") + 1], "some-model")
        prompt = cmd[cmd.index("-p") + 1].lower()
        self.assertIn("never guess names", prompt)
        self.assertIn("do not use the web", prompt)

    def test_run_saves_each_batch_resumes_and_isolates_photos(self):
        seen = []

        def runner(cmd, cwd, timeout):
            names = sorted(p.name for p in Path(cwd).iterdir())
            seen.append(names)
            if len(seen) == 2:
                raise TimeoutError
            return json.dumps({n: ROW for n in names})

        photos = [{"id": i, "alt": ""} for i in self.ids]
        first = a.run(photos, self.photos, self.store, model="m", workers=1, batch=5, runner=runner)
        self.assertEqual((first["done"], first["failed"]), (7, 5))
        self.assertTrue(all(len(n) <= 5 and all(x.endswith(".jpg") for x in n) for n in seen))
        self.assertEqual(len(descriptions.load(self.store)["photos"]), 7)
        again = a.run(photos, self.photos, self.store, model="m", workers=2, batch=5,
                      runner=lambda cmd, cwd, timeout: json.dumps({p.name: ROW for p in Path(cwd).iterdir()}))
        self.assertEqual((again["done"], again["failed"]), (5, 0))
        self.assertEqual(len(descriptions.load(self.store)["photos"]), 12)

    def test_run_stops_after_repeated_empty_batches(self):
        calls = []
        photos = [{"id": i, "alt": ""} for i in self.ids]
        got = a.run(photos, self.photos, self.store, model="m", workers=1, batch=1, max_failures=3,
                    runner=lambda cmd, cwd, timeout: calls.append(1) or "quota exceeded")
        self.assertEqual(len(calls), 3)
        self.assertTrue(got["stopped"])


if __name__ == "__main__":
    unittest.main()
