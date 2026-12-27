"""Naming rules and clean references. Every id and number here is made up."""
import unittest

import numpy as np

import batch_vote
from batch_vote import apply_rules, clean_reference
from faces import prototype_bank

META = {"S1": {"batch": "MB27"}, "S2": {"batch": "MB27"}, "S3": {"batch": "MB28"}, "S4": {},
        "S5": {"batch": "MB27", "left": True}, "STAFF_1": {}}


def face(x, person=None, score=0.8, status=None, px=80, q=0.9):
    return {"bbox": [x, 0, 1, 1], "px": px, "q": q, "person": person, "score": score,
            "status": status or ("high" if person else "unknown")}


def first(*others, n=6, **target):
    """The unclear MB27 face at x=0 and its neighbours, padded to n faces."""
    faces = [face(0, **{"person": "S1", "q": 0.2, **target}), *[face(i + 1, *o) for i, o in enumerate(others)]]
    faces += [face(i + 1) for i in range(len(faces) - 1, n - 1)]
    return apply_rules(faces, META)[0]["person"]


class ReferenceTest(unittest.TestCase):
    def test_limits(self):
        card, far = [1.0, 0.0], [0.0, 1.0]
        self.assertTrue(clean_reference(card, 45, 0.5, card))
        self.assertTrue(clean_reference(far, 45, 0.5, None))
        self.assertFalse(clean_reference(far, 45, 0.5, card))
        self.assertFalse(clean_reference(card, 44, 0.9, card))
        self.assertFalse(clean_reference(card, 80, 0.49, card))

    def test_bank_keeps_cards_and_drops_poor_faces_and_leavers(self):
        emb = np.eye(3)[[0, 1, 0]]
        raw = [{"photo": "p", "faces": [{"e": 0, "px": 80, "q": 0.9}, {"e": 1, "px": 80, "q": 0.9},
                                        {"e": 2, "px": 30, "q": 0.9}]}]
        _, ids = prototype_bank(raw, emb, [emb[0], emb[1]], ["S1", "S5"], {f"p:{i}": "S1" for i in range(3)}, META)
        self.assertEqual(list(ids), ["S1", "S1"])   # the S1 card and its one clean face


class RulesTest(unittest.TestCase):
    def test_floors_and_leavers(self):
        faces = [face(0, "S1", score=0.54), face(1, "S1", px=35), face(2, "S1", q=0.14), face(3, "S5"),
                 face(4, "S1", score=0.55, px=36, q=0.15), face(5, "S5", status="confirmed", px=10, q=0.0)]
        before = [dict(f) for f in faces]
        out = apply_rules(faces[:5], META) + apply_rules(faces[5:], META)
        self.assertEqual([(f["person"], f["status"]) for f in out],
                         [(None, "candidate")] * 4 + [("S1", "high"), ("S5", "confirmed")])
        self.assertEqual(faces, before)

    def test_neighbours(self):
        self.assertIsNone(first(score=0.6))                               # nobody to go by, weak match
        self.assertEqual(first(score=batch_vote.LONE_MIN), "S1")          # nobody to go by, strong match
        self.assertIsNone(first(("S3",), ("S4",)))                        # only other batches
        self.assertEqual(first(("S3",), ("S4",), ("S2",)), "S1")
        self.assertEqual(first(("S3",)), "S1")                            # one is not enough to reject
        self.assertIsNone(first(("STAFF_1",), score=0.6))                            # staff are ignored
        self.assertIsNone(first(("S2", 0.5), score=0.6))                             # a weak match does not count
        self.assertEqual(first(("S2", 0.1, "confirmed")), "S1")
        self.assertEqual(first(n=5), "S1")                                # not a group photo
        self.assertEqual(first(q=batch_vote.CLEAR_Q), "S1")               # clear face, no check
        self.assertEqual(first(person="S3"), "S3")                        # other batch, no check
        self.assertIsNone(first(*[(None,)] * 6, ("S2",), n=8, score=0.6))            # beyond the six nearest

    def test_rejections_do_not_cascade(self):
        faces = [face(0, "S1", q=0.2), face(1, "S2", px=40)] + [face(i) for i in range(2, 6)]
        faces.append(face(-1, "S3"))
        faces.append(face(-2, "S4"))
        self.assertIsNone(apply_rules(faces, META)[0]["person"])          # S2 is unclear, so two outsiders decide


if __name__ == "__main__":
    unittest.main()
