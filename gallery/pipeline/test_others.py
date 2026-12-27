"""People hidden from members (other batches). Every name and number here is made up."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

import build
import ci_scan
import faces
import import_names_csv
import import_others
import obfuscate
import people_store
import remote
import review_server
import seed_roster

HIDDEN, NUMBER, NAME = "S99001", "99001", "Zzyzx Outsider"


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def person(pid, name, **more):
    return {"id": pid, "kind": "student", "name": name, "reg_no": pid[1:], "batch": "MB27", "section": None, **more}


def outsider():
    return person(HIDDEN, NAME, batch=None, hidden=True)


def quietly(function, *args, **kwargs):
    with contextlib.redirect_stdout(io.StringIO()) as output:
        result = function(*args, **kwargs)
    return result, output.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.data = self.root / "data"
        self.data.mkdir()

    def tearDown(self):
        self.tmp.cleanup()


class PeopleTest(Base):
    def load(self):
        hello = self.root / "people"
        write(hello / "identities.json", {"students": [{"reg_no": "1001", "name": "Test One"}], "staff": []})
        with patch.multiple(faces, DATA=self.data, HELLO=hello, GALLERY=self.root):
            return faces.load_people()

    def test_others_are_hidden_without_a_batch_and_a_known_student_wins(self):
        write(self.data / "extra_students.json", [{"reg_no": "1002", "name": "Test Two"}])
        write(self.data / "extra_others.json", [{"reg_no": NUMBER}, {"reg_no": "1001"}, {"reg_no": "1002", "name": "No"}])
        (self.data / "extra_refs").mkdir()
        (self.data / "extra_refs" / f"{NUMBER}.jpg").write_bytes(b"x")
        people = self.load()
        self.assertEqual({k: people[HIDDEN][k] for k in ("name", "batch", "hidden", "kind")},
                         {"name": f"Reg {NUMBER}", "batch": None, "hidden": True, "kind": "student"})
        self.assertEqual(people[HIDDEN]["portrait_src"].name, f"{NUMBER}.jpg")
        for pid, name in (("S1001", "Test One"), ("S1002", "Test Two")):
            self.assertNotIn("hidden", people[pid])
            self.assertEqual((people[pid]["name"], people[pid]["batch"]), (name, "MB27"))

    def test_no_avatar_is_made_and_an_old_one_goes(self):
        portrait = self.root / "portrait.jpg"
        Image.new("RGB", (40, 40)).save(portrait)
        stale = self.root / "img" / "people" / f"{HIDDEN}.webp"
        stale.parent.mkdir(parents=True)
        stale.write_bytes(b"old")
        with patch.multiple(faces, DATA=self.data, GALLERY=self.root):
            faces._people_outputs({HIDDEN: {**outsider(), "portrait_src": portrait},
                                   "S1001": {**person("S1001", "Test One"), "portrait_src": portrait}})
        self.assertEqual([p.name for p in stale.parent.iterdir()], ["S1001.webp"])
        self.assertTrue(read(self.data / "people_meta.json")[HIDDEN]["hidden"])

    def test_adding_the_number_makes_one_ordinary_student(self):
        for how in ("add", "reveal", "csv", "answer"):
            with self.subTest(how=how):
                data = self.root / how
                write(data / "people_meta.json", {HIDDEN: outsider()})
                write(data / "people.json", [])
                write(data / "extra_others.json", [{"reg_no": NUMBER}])
                if how == "add":
                    people_store.add_person(data, NUMBER)
                elif how == "reveal":
                    people_store.reveal(data, [HIDDEN, HIDDEN, "none", "S1001"])
                elif how == "csv":
                    import_names_csv.import_names(data, io.StringIO(f"reg_no,name\n{NUMBER},{NAME}\n"))
                else:
                    write(data / "questions.json", [{"id": "c1", "type": "cluster", "faces": ["p1:0"]}])
                    with patch.object(review_server, "DATA", data):
                        self.assertEqual(review_server.answer({"qid": "c1", "type": "cluster", "person": HIDDEN})[0], 200)
                meta = read(data / "people_meta.json")
                self.assertEqual(list(meta), [HIDDEN])
                self.assertNotIn("hidden", meta[HIDDEN])
                self.assertEqual(meta[HIDDEN]["name"], NAME)
                self.assertEqual([p["id"] for p in read(data / "people.json")], [HIDDEN])
                self.assertEqual([r["reg_no"] for r in read(data / "extra_students.json")], [NUMBER])

    def test_a_queued_correction_reveals_them(self):
        write(self.data / "people_meta.json", {HIDDEN: outsider()})
        store = remote.LocalRemote(self.root / "store")
        store.put_json("review/corrections/1.json", {"faces": {"p1:0": HIDDEN}})
        with patch.object(ci_scan, "DATA", self.data):
            ci_scan._merge_corrections(store)
        self.assertNotIn("hidden", read(self.data / "people_meta.json")[HIDDEN])

    def test_a_kept_hidden_answer_stays_hidden_in_later_scans(self):
        write(self.data / "people_meta.json", {HIDDEN: outsider()})
        store = remote.LocalRemote(self.root / "store")
        store.put_json("review/corrections/1.json", {"faces": {"p1:0": HIDDEN}, "keep_hidden": [HIDDEN]})
        with patch.object(ci_scan, "DATA", self.data):
            ci_scan._merge_corrections(store)
            store.put_json("review/corrections/2.json", {"faces": {"p2:0": "none"}})
            ci_scan._merge_corrections(store)
        self.assertTrue(read(self.data / "people_meta.json")[HIDDEN]["hidden"])
        self.assertEqual(read(self.data / "corrections.json")["faces"]["p1:0"], HIDDEN)

    def test_they_never_reach_the_roster(self):
        roster, _ = seed_roster.prepare({HIDDEN: outsider(), "S1001": person("S1001", "Test One")}, [])
        self.assertEqual(list(roster), ["1001"])


class MatchTest(Base):
    def run_match(self, refs, queries, hidden=(), fixed=None):
        """refs {pid: vector}; queries: one list of face vectors per photo. Returns faces.json."""
        raw, emb = [], []
        for n, photo in enumerate(queries):
            raw.append({"photo": f"p{n}", "faces": []})
            for i, v in enumerate(photo):
                raw[-1]["faces"].append({"e": len(emb), "px": 80, "q": .9, "bbox": [i / 10, 0, .1, .1]})
                emb.append(v)
        write(self.data / "faces_raw.json", raw)
        np.save(self.data / "face_emb.npy", np.array(emb, dtype=np.float32))
        np.save(self.data / "ref_emb.npy", np.array(list(refs.values()), dtype=np.float32))
        write(self.data / "ref_ids.json", list(refs))
        write(self.data / "people_meta.json", {pid: {"hidden": True} if pid in hidden else {} for pid in refs})
        write(self.data / "corrections.json", {"faces": fixed or {}})
        with patch.object(faces, "DATA", self.data):
            quietly(faces.match)
        return read(self.data / "faces.json")

    @staticmethod
    def vec(a, b=0.0, c=0.0):
        """A unit vector with these similarities to the references on axes 0, 1 and 2."""
        return [a, b, c, (1 - a * a - b * b - c * c) ** .5]

    def test_hidden_only_takes_free_faces_at_high_and_changes_nobody_else(self):
        refs = {"known": [1, 0, 0, 0], HIDDEN: [0, 1, 0, 0]}
        queries = [[self.vec(.1, .9)],      # clearly the hidden person
                   [self.vec(.1, .35)],     # only a candidate for them
                   [self.vec(.6, .58)],     # known is high; the margin would fail with the hidden reference counted
                   [self.vec(.6, .7)],      # known is high on its own, so it stays
                   [self.vec(.3, .8)],      # known is only a candidate, hidden is high
                   [self.vec(.1, .9), self.vec(.1, .8)]]   # one person, once per photo
        out = self.run_match(refs, queries, hidden=[HIDDEN])
        got = [[(f["person"], f["status"]) for f in out[f"p{n}"]] for n in range(len(queries))]
        self.assertEqual(got, [[(HIDDEN, "high")], [(None, "unknown")], [("known", "high")], [("known", "high")],
                               [(HIDDEN, "high")], [(HIDDEN, "high"), (None, "unknown")]])
        self.assertFalse(any(pid == HIDDEN for fs in out.values() for f in fs for pid, _ in f["cands"]))
        # Without the hidden reference, every face a visible person holds is exactly the same.
        alone = self.run_match({"known": refs["known"]}, queries)
        for photo, fs in out.items():
            for new, old in zip(fs, alone[photo]):
                if new["person"] != HIDDEN:
                    self.assertEqual({**new, "cluster": None}, {**old, "cluster": None})

    def test_a_confirmed_face_is_never_taken(self):
        out = self.run_match({"known": [1, 0, 0, 0], HIDDEN: [0, 1, 0, 0]}, [[self.vec(.1, .95)], [self.vec(.1, .95)]],
                             hidden=[HIDDEN], fixed={"p0:0": "known", "p1:0": "none"})
        self.assertEqual([(f["person"], f["status"]) for fs in out.values() for f in fs], [("known", "confirmed"), (None, "rejected")])


    def test_names_from_before_the_stricter_rules_stay_and_new_photos_are_strict(self):
        refs = {"known": [1, 0, 0, 0], "other": [0, 1, 0, 0]}
        weak = [self.vec(.5, .1)]      # over the old floor, under the new one
        write(self.data / "faces.json", {"p0": [{"bbox": [0, 0, .1, .1], "person": "known", "score": .5, "status": "high"}]})
        for _ in range(2):             # the second run reads the saved names, not its own output
            out = self.run_match(refs, [weak, weak])
            self.assertEqual([(f["person"], f["status"]) for fs in out.values() for f in fs],
                             [("known", "high"), (None, "candidate")])
        self.assertEqual(self.run_match(refs, [weak], fixed={"p0:0": "none"})["p0"][0]["status"], "rejected")
        self.assertIsNone(self.run_match({"other": refs["other"]}, [weak])["p0"][0]["person"])   # no longer in the bank


class BuildTest(Base):
    def face(self, i, pid=None, status="unknown", cands=(), cluster=None):
        return {"i": i, "bbox": [i / 10, .1, .05, .05], "person": pid, "status": status, "score": .9 if pid else .3,
                "cands": [[c, .4] for c in cands], "cluster": cluster}

    def build(self, hidden=True):
        meta = {"S1001": person("S1001", "Test One"), "S1002": person("S1002", "Test Two")}
        if hidden:
            meta[HIDDEN] = outsider()
        theirs = HIDDEN if hidden else None
        photos = {f"p0000000{n}": [self.face(0, "S1001", "high"), self.face(1, "S1002", "high"),
                                   self.face(2, theirs, "high" if hidden else "unknown"),
                                   self.face(3, status="candidate", cands=[HIDDEN, "S1002"]),
                                   self.face(4, status="candidate", cands=[HIDDEN], cluster=None),
                                   self.face(5, cands=[HIDDEN, "S1001"], cluster=7)] for n in (1, 2)}
        catalog = [{"id": pid, "scene": "hostel", "date": None, "width": 100, "height": 100} for pid in photos]
        catalog.append({"id": "p00000009", "scene": "hostel", "date": None, "width": 100, "height": 100, "pending": True})
        photos["p00000009"] = [self.face(0, theirs, "high")]
        write(self.data / "catalog.json", catalog)
        write(self.data / "faces.json", photos)
        write(self.data / "people_meta.json", meta)
        with patch.object(build, "DATA", self.data):
            quietly(build.main)
        return {p.stem: read(p) for p in self.data.glob("*.json")}

    def test_members_get_no_trace_of_a_hidden_person(self):
        files = self.build()
        obfuscate.build(self.root, self.root / "out", b"k" * 32, require_files=False)
        member = [self.data / f"{n}.json" for n in ("photos", "people", "graph", "questions", "clusters", "pending")]
        member += [self.root / "out" / "data" / p.name for p in member]
        for path in member:
            text = path.read_text(encoding="utf-8")
            for secret in (HIDDEN, NUMBER, NAME, "hidden"):
                self.assertNotIn(secret, text, f"{secret} in {path.parent.name}/{path.name}")
        face = files["photos"][0]["faces"][2]
        self.assertEqual((face["person"], face["status"], face["score"]), (None, "unknown", 0.0))
        self.assertEqual({q["id"] for q in files["questions"] if q["type"] != "scene"},
                         {"fp00000001:3", "fp00000002:3", "c7"})   # nothing about their faces, nor about them alone
        self.assertTrue((self.root / "out" / "data" / "others.json").is_file())
        others = files["others"]
        self.assertEqual(others["people"], [{"id": HIDDEN, "name": NAME, "reg_no": NUMBER, "photos": 2}])
        self.assertEqual(others["faces"], {f"p0000000{n}": [{"i": 2, "person": HIDDEN}] for n in (1, 2)})

    def test_the_graph_is_the_same_with_and_without_them(self):
        with_them = self.build()["graph"]
        self.assertEqual(with_them, self.build(hidden=False)["graph"])
        self.assertTrue(with_them["edges"])

    def test_single_faces_are_held_while_groups_are_open(self):
        questions = self.build()["questions"]
        self.assertEqual({q["type"] for q in questions if q.get("held")}, {"face"})
        self.assertTrue(all(q.get("held") for q in questions if q["type"] == "face"))
        write(self.data / "corrections.json", {"skipped": ["c7"]})
        with patch.object(build, "DATA", self.data):
            quietly(build.main)
        questions = read(self.data / "questions.json")
        self.assertFalse(any(q.get("held") for q in questions))
        self.assertIn("fp00000001:3", {q["id"] for q in questions})


class ImportTest(Base):
    def setUp(self):
        super().setUp()
        self.folder = self.root / "refs"
        self.folder.mkdir()
        for reg in ("99001", "1001", "1002"):
            Image.new("RGB", (20, 20)).save(self.folder / f"{reg}.jpg")
        (self.folder / "99002.jpg").write_bytes(b"not a picture")
        self.meta = {"S1001": person("S1001", "Test One")}
        self.extra = [{"reg_no": "1002"}]

    def test_dry_run_then_write_then_nothing_left(self):
        write(self.data / "people_meta.json", self.meta)
        write(self.data / "extra_students.json", self.extra)
        argv = [str(self.folder), "--data", str(self.data)]
        _, output = quietly(import_others.main, argv)
        self.assertIn("new 1, replaced 0, unchanged 0, known_student 2, invalid 1", output)
        self.assertNotIn(NUMBER, output)
        self.assertFalse((self.data / "extra_others.json").exists())
        quietly(import_others.main, argv + ["--write"])
        self.assertEqual(read(self.data / "extra_others.json"), [{"reg_no": NUMBER}])
        self.assertEqual([p.name for p in (self.data / "extra_refs").iterdir()], [f"{NUMBER}.jpg"])
        self.assertIn("new 0, replaced 0, unchanged 1", quietly(import_others.main, argv)[1])

    def test_storage_gets_the_same_files_and_the_scan_pulls_them(self):
        store = remote.LocalRemote(self.root / "store")
        store.put_json("state/people_meta.json", self.meta)
        store.put_json("state/extra_students.json", self.extra)
        quietly(import_others.main, [str(self.folder), "--storage", "--write"], remote=store)
        self.assertIn(f"extra_refs/{NUMBER}.jpg", store.get_json("state/manifest/state.json"))
        with patch.multiple(ci_scan, DATA=self.data, PEOPLE=self.root / "people"):
            ci_scan._pull(store)
        self.assertEqual(read(self.data / "extra_others.json"), [{"reg_no": NUMBER}])
        self.assertTrue((self.data / "extra_refs" / f"{NUMBER}.jpg").is_file())


if __name__ == "__main__":
    unittest.main()
