"""Export the tracking windows an annotator needs for one match's label sample.

Reads the project's provider data read-only and writes one JSON bundle for
sync-label.html: for every sampled event, every native frame within
`--window-s` seconds of the event's own clock, with all players and the ball.
The bundle holds provider data only — no synchronization result of any method
— so labels placed with it are blind.

    python3 export_label_bundle.py <project dir> <sample.csv> <bundle.json> [--window-s 12]

`sample.csv` comes from draw_label_sample.py beside this file. Close the
project in the app first: DuckDB allows one process at a time.
"""

import argparse
import csv
import json
import os

import duckdb


def centimetres(value):
    return None if value is None else round(value * 100)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("project")
    parser.add_argument("sample")
    parser.add_argument("bundle")
    parser.add_argument("--window-s", type=float, default=12.0)
    args = parser.parse_args()

    con = duckdb.connect(os.path.join(args.project, "project-tracking.duckdb"), read_only=True)
    dataset, match_id, frame_rate = con.execute(
        "SELECT dataset_id, match_id, frame_rate FROM provider_datasets WHERE is_active LIMIT 1"
    ).fetchone()
    length, width = con.execute(
        "SELECT COALESCE(MAX(pitch_length_m), 105), COALESCE(MAX(pitch_width_m), 68)"
        " FROM provider_coordinate_transforms WHERE dataset_id = ?",
        [dataset],
    ).fetchone()
    teams = {
        team_id: {"name": name, "side": side}
        for team_id, side, name in con.execute(
            "SELECT team_id, side, name FROM provider_teams WHERE dataset_id = ?", [dataset]
        ).fetchall()
    }
    players = {
        player_id: {"name": name, "jersey": jersey, "team": team_id, "gk": bool(keeper)}
        for player_id, team_id, name, jersey, keeper in con.execute(
            "SELECT player_id, team_id, name, jersey, is_goalkeeper FROM provider_players WHERE dataset_id = ?",
            [dataset],
        ).fetchall()
    }
    raw = {
        source_id: (period, time_ms, player_id, original_type)
        for source_id, period, time_ms, player_id, original_type in con.execute(
            "SELECT source_event_id, period_id, period_time_ms, player_id, original_type"
            " FROM provider_raw_events WHERE dataset_id = ?",
            [dataset],
        ).fetchall()
    }

    half = int(args.window_s * 1000)
    events, missing = [], []
    with open(args.sample, newline="", encoding="utf-8") as handle:
        sample = list(csv.DictReader(handle))
    for row in sample:
        known = raw.get(row["source_event_id"])
        if known is None:
            missing.append(row["source_event_id"])
            continue
        period, clock_ms, player_id, original_type = known
        frames = con.execute(
            "SELECT frame.frame_id, frame.period_time_ms, LOWER(COALESCE(frame.ball_status, '')),"
            "       COALESCE(frame.is_gap_fill, FALSE), ball.x, ball.y, ball.z"
            "  FROM provider_frame_metadata AS frame"
            "  LEFT JOIN provider_ball_positions AS ball"
            "    ON ball.dataset_id = frame.dataset_id AND ball.frame_id = frame.frame_id"
            " WHERE frame.dataset_id = ? AND frame.period_id = ?"
            "   AND frame.period_time_ms BETWEEN ? AND ?"
            " ORDER BY frame.frame_id",
            [dataset, period, clock_ms - half, clock_ms + half],
        ).fetchall()
        if not frames:
            missing.append(row["source_event_id"])
            continue
        index_of = {frame[0]: index for index, frame in enumerate(frames)}
        tracks = {}
        for pid, frame_id, x, y in con.execute(
            "SELECT player_id, frame_id, x, y FROM provider_tracking_frames"
            " WHERE dataset_id = ? AND frame_id BETWEEN ? AND ?",
            [dataset, frames[0][0], frames[-1][0]],
        ).fetchall():
            index = index_of.get(frame_id)
            if index is None:
                continue
            track = tracks.setdefault(pid, [None] * (2 * len(frames)))
            track[2 * index], track[2 * index + 1] = centimetres(x), centimetres(y)
        ball = []
        for frame in frames:
            ball.extend([centimetres(frame[4]), centimetres(frame[5]), centimetres(frame[6])])
        events.append(
            {
                "id": row["source_event_id"],
                "stratum": row["stratum"],
                "type": original_type,
                "period": period,
                "clock_ms": clock_ms,
                "player": player_id,
                "termination": row.get("label_termination") == "yes",
                "frames": [frame[0] for frame in frames],
                "t": [frame[1] for frame in frames],
                # a = alive, d = dead, g = gap-fill row, ? = no provider marker
                "state": "".join(
                    "g" if frame[3] else {"alive": "a", "dead": "d"}.get(frame[2], "?") for frame in frames
                ),
                "ball": ball,
                "players": tracks,
            }
        )

    bundle = {
        "version": 1,
        "match_id": match_id,
        "project": os.path.basename(os.path.normpath(args.project)),
        "frame_rate": frame_rate,
        "window_s": args.window_s,
        "pitch": {"length": length, "width": width},
        "teams": teams,
        "players": players,
        "events": events,
    }
    with open(args.bundle, "w", encoding="utf-8") as handle:
        json.dump(bundle, handle, separators=(",", ":"))
    size_mb = os.path.getsize(args.bundle) / 1e6
    print(f"{len(events)} of {len(sample)} sampled events -> {args.bundle} ({size_mb:.1f} MB)")
    if missing:
        print(f"not in this project's provider data: {missing}")


if __name__ == "__main__":
    main()
