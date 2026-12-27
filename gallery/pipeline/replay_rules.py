"""Replay human-confirmed student faces to compare the old and new matching rules.

Each photo is treated as unseen: its own faces and those of near-duplicate photos leave the bank.
The known test asks whether home-batch students are still found. The stranger test also removes the
person (card and confirmed faces) and asks how often the face still gets a home-batch name.
Reads private data, writes nothing, prints only anonymous rates.
"""

import argparse
from collections import defaultdict
import json
from pathlib import Path

import numpy as np

import batch_vote
from faces import LOWQ_EXTRA, Q_CORE, T_HIGH, UNKNOWN, decide, face_q, unit

DUP_SIM = 0.95   # a face pair this similar marks the other photo as a near-duplicate


class Bank:
    """Cards, confirmed faces and one quality-weighted prototype per person, as in prototype_bank."""

    def __init__(self, people, cards, samples, emb):
        """cards: [(person column, vector)]; samples: [(person column, photo, e, q)]."""
        self.n = len(people)
        dim = emb.shape[1]
        card_p = np.array([p for p, _ in cards], dtype=int)
        card_e = np.asarray([v for _, v in cards], dtype=np.float32).reshape(-1, dim)
        self.sample_p = np.array([s[0] for s in samples], dtype=int)
        self.sample_photo = np.array([s[1] for s in samples], dtype=int)
        sample_e = emb[[s[2] for s in samples]].reshape(-1, dim)
        sample_q = np.array([s[3] for s in samples], dtype=np.float32)
        owner = np.concatenate([card_p, self.sample_p])
        self.order = np.argsort(owner, kind="stable")
        self.matrix = np.concatenate([card_e, sample_e]).astype(np.float32)[self.order].T
        self.present, self.starts = np.unique(owner[self.order], return_index=True)
        # column of each sample inside the person-sorted matrix
        position = np.empty(len(owner), dtype=int)
        position[self.order] = np.arange(len(owner))
        self.sample_col = position[len(card_p):]
        self.core = sample_q >= Q_CORE
        self.weighted = sample_e * sample_q[:, None]
        self.total = np.zeros((self.n, dim), dtype=np.float32)
        np.add.at(self.total, self.sample_p[self.core], self.weighted[self.core])
        self.count = np.bincount(self.sample_p[self.core], minlength=self.n)
        self.proto = np.zeros((self.n, dim), dtype=np.float32)
        usable = (self.count >= 2) & (np.linalg.norm(self.total, axis=1) > 1e-12)
        self.proto[usable] = unit(self.total[usable])
        self.usable = usable

    def scores(self, faces_e, held_photos):
        """Best similarity of every face to every person with the held photos taken out."""
        sims = faces_e @ self.matrix
        held = np.isin(self.sample_photo, held_photos)
        sims[:, self.sample_col[held]] = -np.inf
        out = np.full((len(faces_e), self.n), -np.inf, dtype=np.float32)
        out[:, self.present] = np.maximum.reduceat(sims, self.starts, axis=1)
        proto, usable = self.proto, self.usable
        lost = held & self.core
        if lost.any():
            proto, usable = proto.copy(), usable.copy()
            who, inverse = np.unique(self.sample_p[lost], return_inverse=True)
            removed = np.zeros((len(who), faces_e.shape[1]), dtype=np.float32)
            np.add.at(removed, inverse, self.weighted[lost])
            rest = self.total[who] - removed
            keep = (self.count[who] - np.bincount(inverse) >= 2) & (np.linalg.norm(rest, axis=1) > 1e-12)
            usable[who] = keep
            proto[who[keep]] = unit(rest[keep])
        return np.where(usable, np.maximum(out, faces_e @ proto.T), out)


def top_three(scores, people):
    """Per face, the three best (person, score) pairs, best first."""
    k = min(3, scores.shape[1])
    best = np.argpartition(-scores, k - 1, axis=1)[:, :k]
    value = np.take_along_axis(scores, best, axis=1)
    order = np.argsort(-value, axis=1)
    best = np.take_along_axis(best, order, axis=1)
    value = np.take_along_axis(value, order, axis=1)
    return [[(people[p], float(s)) for p, s in zip(row, vals) if np.isfinite(s)]
            for row, vals in zip(best.tolist(), value.tolist())]


def name_photo(faces, ranked, removed, new_rules):
    """Automatic names for one photo, as faces.match gives them, then the extra rules if asked."""
    out = []
    for face, top in zip(faces, ranked):
        if removed is not None:
            top = [kv for kv in top if kv[0] != removed]
        q = face["q"]
        t_high = batch_vote.T_HIGH if new_rules else T_HIGH + (LOWQ_EXTRA if q < Q_CORE else 0)
        person, score, status = decide(top, face["px"], t_high=t_high)
        out.append({"bbox": face["bbox"], "px": face["px"], "q": q, "person": person,
                    "score": score, "status": status})
    seen = {}
    for r in out:   # a person appears once per photo
        if r["status"] != "high":
            continue
        previous = seen.get(r["person"])
        if previous is None:
            seen[r["person"]] = r
        elif r["score"] > previous["score"]:
            previous.update(person=None, status="candidate")
            seen[r["person"]] = r
        else:
            r.update(person=None, status="candidate")
    return out


def replay(raw, emb, ref_emb, ref_ids, face_fix, meta, drop):
    """Return {variant: rates} and the anonymous sizes of the test."""
    emb = unit(np.asarray(emb, dtype=np.float32))
    ref_emb = unit(np.asarray(ref_emb, dtype=np.float32))
    confirmed = {}
    for n, row in enumerate(raw):
        for i, f in enumerate(row["faces"]):
            pid = face_fix.get(f"{row['photo']}:{i}")
            if pid and pid != "none" and pid not in UNKNOWN and not f.get("embedding_missing"):
                confirmed[n, i] = pid
    hidden = {pid for pid, person in meta.items() if person.get("hidden")}
    people = sorted((set(ref_ids) | set(confirmed.values())) - drop - hidden)
    column = {pid: c for c, pid in enumerate(people)}
    cards = [(column[pid], v) for pid, v in zip(ref_ids, ref_emb) if pid in column]
    card_of = {pid: v.tolist() for pid, v in zip(ref_ids, ref_emb)}
    samples, clean = [], []
    for (n, i), pid in confirmed.items():
        if pid not in column:
            continue
        f = raw[n]["faces"][i]
        sample = (column[pid], n, f["e"], face_q(f))
        samples.append(sample)
        if batch_vote.clean_reference(emb[f["e"]].tolist(), f["px"], sample[3], card_of.get(pid)):
            clean.append(sample)
    old_bank, new_bank = Bank(people, cards, samples, emb), Bank(people, cards, clean, emb)

    students = {key: pid for key, pid in confirmed.items() if meta.get(pid, {}).get("kind") == "student"}
    tested = defaultdict(list)
    for (n, i), pid in students.items():
        tested[n].append((i, pid))

    face_photo = np.array([n for n, row in enumerate(raw) for _ in row["faces"]])
    all_e = emb[[f["e"] for row in raw for f in row["faces"]]]
    variants = ("OLD", "NEW", "NEW no-neighbour")
    tally = {v: defaultdict(int) for v in variants}
    flagged_photos = {v: set() for v in variants}
    stranger_photos = set()

    def home(pid):
        return meta.get(pid, {}).get("batch") == batch_vote.HOME_BATCH and meta[pid].get("kind") == "student"

    group_faces = batch_vote.GROUP_FACES
    for n, wanted in sorted(tested.items()):
        faces = [dict(f, q=face_q(f)) for f in raw[n]["faces"]]
        faces_e = emb[[f["e"] for f in faces]]
        twins = face_photo[((faces_e @ all_e.T) >= DUP_SIM).any(axis=0)]
        held = np.union1d(twins, [n])
        ranked = {"OLD": top_three(old_bank.scores(faces_e, held), people),
                  "NEW": top_three(new_bank.scores(faces_e, held), people)}
        ranked["NEW no-neighbour"] = ranked["NEW"]
        stranger_photos.add(n)
        for variant in variants:
            new_rules = variant != "OLD"
            batch_vote.GROUP_FACES = float("inf") if variant == "NEW no-neighbour" else group_faces

            def run(removed):
                out = name_photo(faces, ranked[variant], removed, new_rules)
                return batch_vote.apply_rules(out, meta) if new_rules else out

            t = tally[variant]
            known = run(None)
            for i, pid in wanted:
                if home(pid) and pid not in drop:
                    r = known[i]
                    t["known"] += 1
                    if r["status"] == "high":
                        t["found"] += r["person"] == pid
                        t["wrong"] += r["person"] != pid
            removed_runs = {}
            for i, pid in wanted:
                if pid not in removed_runs:
                    removed_runs[pid] = run(pid)
                r = removed_runs[pid][i]
                t["strangers"] += 1
                if r["status"] == "high" and home(r["person"]):
                    t["flagged"] += 1
                    flagged_photos[variant].add(n)
    batch_vote.GROUP_FACES = group_faces

    rates = {}
    for v in variants:
        t = tally[v]
        rates[v] = {
            "found": 100 * t["found"] / max(t["known"], 1),
            "wrong": 100 * t["wrong"] / max(t["known"], 1),
            "flagged_face": 100 * t["flagged"] / max(t["strangers"], 1),
            "flagged_photo": 100 * len(flagged_photos[v]) / max(len(stranger_photos), 1),
        }
    sizes = {"known": tally["OLD"]["known"], "strangers": tally["OLD"]["strangers"],
             "photos": len(stranger_photos), "confirmed_refs": len(samples), "clean_refs": len(clean)}
    return rates, sizes


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True, help="folder with faces_raw.json and embeddings")
    parser.add_argument("--corrections", type=Path, required=True)
    parser.add_argument("--drop", nargs="*", default=[], help="ids of people who left")
    args = parser.parse_args(argv)

    def load(path):
        return json.loads(path.read_text(encoding="utf-8-sig"))

    raw, ref_ids = load(args.state / "faces_raw.json"), load(args.state / "ref_ids.json")
    meta = load(args.state / "people_meta.json")
    face_fix = load(args.corrections).get("faces", {})
    aliases_path = args.state / "aliases.json"
    if aliases_path.exists():
        aliases = load(aliases_path)
        ref_ids = [aliases.get(pid, pid) for pid in ref_ids]
        face_fix = {k: aliases.get(pid, pid) for k, pid in face_fix.items()}
    drop = set(args.drop)
    for pid in drop & set(meta):
        meta[pid] = dict(meta[pid], left=True)
    emb = np.load(args.state / "face_emb.npy", allow_pickle=False)
    ref_emb = np.load(args.state / "ref_emb.npy", allow_pickle=False)
    rates, sizes = replay(raw, emb, ref_emb, ref_ids, face_fix, meta, drop)

    print(f"known faces {sizes['known']}, strangers {sizes['strangers']} in {sizes['photos']} photos, "
          f"references {sizes['confirmed_refs']} old / {sizes['clean_refs']} clean, left {len(drop)}")
    print(f"{'rule':<18}{'found%':>8}{'wrong%':>8}{'stranger/face%':>16}{'stranger/photo%':>17}")
    for name, r in rates.items():
        print(f"{name:<18}{r['found']:8.2f}{r['wrong']:8.2f}{r['flagged_face']:16.2f}{r['flagged_photo']:17.2f}")
    new = rates["NEW"]
    met = new["flagged_face"] <= 0.5 and new["found"] >= 70
    print(f"target (strangers <= 0.5% per face, known found >= 70%): {'MET' if met else 'NOT MET'}")


if __name__ == "__main__":
    main()
