import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import diary
import remote
import send_results
from events import QuotaReached

REPORT = """News
a) The sports meet was held on 19.01.2026 and 20.01.2026. Everyone took part.
b) The library has new chairs.
c) A drama was staged on 2nd October 2026
in the hall.
"""


def reply(*rows):
    return "Here it is: " + json.dumps({"entries": list(rows)})


def entry(n, date, title, text="It happened.", end=""):
    return {"n": n, "date": date, "end": end, "title": title, "text": text}


class DiaryTest(unittest.TestCase):
    def test_only_paragraphs_with_a_day_are_sent(self):
        self.assertEqual([i[:2] for i in diary.items(REPORT)], ["a)", "c)"])

    def test_a_date_the_paragraph_does_not_have_is_dropped(self):
        batch = diary.items(REPORT)
        rows = diary.parse(reply(entry(0, "2026-01-19", "Sports meet", end="2026-01-20"), entry(1, "2026-10-02", "Drama"),
                                 entry(1, "2026-10-03", "Invented"), entry(9, "2026-10-02", "No such paragraph"), entry(1, "soon", "Bad")), batch)
        self.assertEqual([(r["date"], r["end"], r["title"]) for r in rows],
                         [("2026-01-19", "2026-01-20", "Sports meet"), ("2026-10-02", None, "Drama")])
        self.assertIsNone(diary.parse("sorry, no", batch))

    def test_the_same_event_in_two_reports_is_one_entry(self):
        row = lambda title, text, day="2024-12-15": {"date": day, "end": None, "title": title, "text": text}
        kept = diary.unique([row("Staff Tour to Puri", "short"), row("Three-day Staff Tour to Puri", "a longer text"),
                             row("Carol singing", "other"), row("Staff Tour to Puri", "next year", "2025-12-15")])
        self.assertEqual([r["text"] for r in kept], ["a longer text", "other", "next year"])

    def test_entries_are_tied_to_photo_events_of_that_day(self):
        rows = [{"id": "d1", "date": "2026-09-18", "end": None, "title": "Football final"},
                {"id": "d2", "date": "2026-09-18", "end": None, "title": "Drill display"},
                {"id": "d3", "date": "2026-03-04", "end": None, "title": "Dolyatra"}]
        event = lambda i, name, day, sure=True: {"id": i, "name": name, "date": day, "sure": sure}
        diary.link(rows, [event("e1", "Inter-House Football", "2026-09-18"), event("e2", "Holi", "2026-03-04"),
                          event("e3", "Drill", "2026-09-18", sure=False), event("e4", "Football", None)], {"e2": "d3"})
        self.assertEqual([r.get("event") for r in rows], ["e1", None, "e2"])

    def test_a_run_that_meets_the_limit_keeps_what_it_has_and_continues(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder, out = Path(tmp) / "in", Path(tmp) / "out"
            folder.mkdir()
            (folder / "sources.json").write_text(json.dumps({"a.pdf": {"label": "2026", "url": "https://x.test/a"},
                                                             "b.pdf": {"label": "2025", "url": "https://x.test/b"}}))
            texts = {"a.pdf": REPORT, "b.pdf": "\na) A fair on 5 May 2025."}
            calls = []

            def runner(cmd, cwd, timeout, allow=("2026",)):
                calls.append(1)
                if not any(f"report ({label})" in cmd[2] for label in allow):
                    raise QuotaReached
                return reply(entry(1, "2026-10-02", "Drama")) if "report (2026)" in cmd[2] else reply(entry(0, "2025-05-05", "Fair"))

            def go(run):
                text = io.StringIO()
                with contextlib.redirect_stdout(text):
                    code = diary.main([str(folder), "--out", str(out)], run, lambda p: texts[p.name])
                self.assertNotIn("Drama", text.getvalue())
                return code, json.loads((out / "diary.json").read_text(encoding="utf-8"))["entries"]

            code, rows = go(runner)
            self.assertEqual((code, [r["title"] for r in rows]), (1, ["Drama"]))
            calls.clear()
            code, rows = go(lambda *a: runner(*a, allow=("2025", "2026")))
            self.assertEqual((code, [r["title"] for r in rows], len(calls)), (0, ["Fair", "Drama"], 1))
            self.assertEqual(rows[0]["url"], "https://x.test/b")

    def test_the_diary_is_sent_and_travels_with_the_site_data(self):
        self.assertIn("diary", remote.SITE_JSON)
        self.assertIn("diary.json", remote.STATE_ALLOWLIST)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out"
            out.mkdir()
            store = remote.LocalRemote(Path(tmp) / "store")
            store.put_json("state/catalog.json", [{"id": "p1"}])
            value = {"version": 1, "entries": [{"id": "d1"}]}
            (out / "diary.json").write_text(json.dumps(value))
            self.assertEqual(send_results.merged(store, out), {"state/diary.json": value})
            (out / "diary.json").write_text(json.dumps({"version": 1, "entries": []}))   # a failed run never empties the site
            self.assertEqual(send_results.merged(store, out), {})


if __name__ == "__main__":
    unittest.main()
