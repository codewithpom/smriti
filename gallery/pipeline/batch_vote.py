"""Stricter naming rules applied after face matching, plus the test for clean reference faces."""
import re

T_HIGH = 0.45          # passed to faces.decide
NAME_MIN = 0.55        # an automatic match below this is not a name
NAME_MIN_PX = 36
NAME_MIN_Q = 0.15
REF_MIN_PX = 45
REF_MIN_Q = 0.5
REF_MIN_CARD = 0.35    # similarity of a confirmed face to the person's ID card
CLEAR_Q = 0.35
CLEAR_PX = 45
LONE_MIN = 0.65        # no clear neighbour to go by: only a strong match stays
GROUP_FACES = 6        # the neighbour check needs at least this many faces in the photo
NEIGHBOURS = 6
HOME_BATCH = "MB27"
STUDENT_ID = re.compile(r"S\d+")


def clean_reference(vector, px, q, card):
    """May a human-confirmed face be a matching reference? vector and card are unit embeddings."""
    return bool(px >= REF_MIN_PX and q >= REF_MIN_Q
                and (card is None or sum(a * b for a, b in zip(vector, card)) >= REF_MIN_CARD))


def _clear(face):
    return face["q"] >= CLEAR_Q and face["px"] >= CLEAR_PX


def _centre(face):
    x, y, w, h = face["bbox"]
    return x + w / 2, y + h / 2


def _neighbours_disagree(i, faces, meta):
    """True if the clear students around face i give no reason to believe it is a home-batch student."""
    x, y = _centre(faces[i])
    others = sorted((f for j, f in enumerate(faces) if j != i),
                    key=lambda f: (_centre(f)[0] - x) ** 2 + (_centre(f)[1] - y) ** 2)
    batches = [meta.get(f["person"], {}).get("batch") for f in others[:NEIGHBOURS]
               if _clear(f) and STUDENT_ID.fullmatch(f["person"] or "")
               and (f["status"] == "confirmed" or f["status"] == "high" and f["score"] >= NAME_MIN)]
    if not batches:
        return faces[i]["score"] < LONE_MIN
    return len(batches) >= 2 and HOME_BATCH not in batches


def apply_rules(faces, meta):
    """One photo's faces -> new dicts; only person and status of "high" faces may change.

    Every check reads the input names, so one rejection never causes another.
    """
    out = []
    for i, face in enumerate(faces):
        new = dict(face)
        out.append(new)
        if face["status"] != "high":
            continue
        person = meta.get(face["person"], {})
        if (person.get("left") or face["px"] < NAME_MIN_PX or face["q"] < NAME_MIN_Q or face["score"] < NAME_MIN
                or (person.get("batch") == HOME_BATCH and STUDENT_ID.fullmatch(face["person"])
                    and not _clear(face) and len(faces) >= GROUP_FACES and _neighbours_disagree(i, faces, meta))):
            new.update(person=None, status="candidate")
    return out
