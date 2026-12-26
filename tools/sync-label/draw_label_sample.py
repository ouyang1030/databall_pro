"""Draw the stratified annotation sample for one match from its raw F24 file.

Depends only on the provider file and a fixed seed, never on a synchronization
result, so the sample cannot favour any method. See annotation-protocol.md.

    python3 draw_label_sample.py <opta_f24.xml> <out.csv>
"""

import csv
import random
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

SEED = 20261012
# (label, F24 type ids, quota per match; None = take all)
STRATA = [
    ("pass", {1}, 80),
    ("recovery", {49, 8}, 25),
    ("clearance", {12}, 20),
    ("tackle", {7}, 10),
    ("take_on", {3}, 10),
    ("shot", {13, 14, 15, 16}, None),
]
TERMINATION_PASSES = 50


def main(source, target):
    text = Path(source).read_text(encoding="utf-8", errors="replace")
    events = [dict(re.findall(r'(\w+)="([^"]*)"', tag)) for tag in re.findall(r"<Event ([^>]*)>", text)]
    playable = [e for e in events if e.get("period_id") in {"1", "2"} and e.get("player_id")]
    rng = random.Random(SEED)
    rows = []
    for label, type_ids, quota in STRATA:
        pool = [e for e in playable if int(e["type_id"]) in type_ids]
        pool.sort(key=lambda e: int(e["id"]))
        picked = pool if quota is None or len(pool) <= quota else rng.sample(pool, quota)
        for order, event in enumerate(picked):
            rows.append(
                {
                    "source_event_id": event["id"],
                    "stratum": label,
                    "type_id": event["type_id"],
                    "period_id": event["period_id"],
                    "min": event["min"],
                    "sec": event["sec"],
                    "player_id": event["player_id"],
                    "team_id": event.get("team_id", ""),
                    "label_termination": "yes" if label == "pass" and order < TERMINATION_PASSES else "",
                }
            )
    rows.sort(key=lambda r: (int(r["period_id"]), int(r["min"]), int(r["sec"]), int(r["source_event_id"])))
    if not rows:
        raise ValueError("No eligible F24 events. The sample was left unchanged.")
    target = Path(target)
    with TemporaryDirectory(dir=target.parent) as temp:
        sample = Path(temp) / "sample.csv"
        with sample.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
        sample.replace(target)
    counts = {}
    for row in rows:
        counts[row["stratum"]] = counts.get(row["stratum"], 0) + 1
    print(f"{len(rows)} events -> {target}: {counts}")


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2])
    except ValueError as error:
        sys.exit(str(error))
