"""Turn the app's own manual calibrations into training labels — the fastest way
to teach the model YOUR cameras.

When you calibrate a clip in the app (Manual map / Auto map), it stores one or
more time-keyed homography keyframes in `project.sqlite::video_calibrations`.
For each sampled video frame this script uses the calibration at that timestamp
(interpolating between keyframes the same way the app does), then projects the
41 canonical pitch keypoints through the field→pixel homography to get labels
on your real footage.

    python prepare_from_app.py --project "C:\\path\\to\\My Project" ^
        --frames-dir data/myframes --out data/mine.jsonl --every 25

Then train on SoccerNet + your frames together:
    python train.py --manifest data/train_all.jsonl --val data/val.jsonl ...
(just `cat`/`type` the two manifests together, or pass several times).

Calibrate a handful of DIFFERENT clips (different camera angles / matches) for
the best coverage. Garbage in → garbage out: only use clips you calibrated
*correctly* (overlay snaps to the lines).
"""

from __future__ import annotations

import argparse
from bisect import bisect_right
import json
import os
import sqlite3

import cv2
import numpy as np

from keypoints import FIFA_CORNERS, FIELD_XY, NUM_KEYPOINTS


def _project(h_field_to_pixel: np.ndarray, pts: np.ndarray) -> np.ndarray:
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ h_field_to_pixel.T
    denom = proj[:, 2:3]
    denom[np.abs(denom) < 1e-9] = 1e-9
    return proj[:, :2] / denom


def _load_calibrations(con: sqlite3.Connection):
    """Return {video_id: [(time_ms, field_to_pixel_H), ...]}.

    v16+ projects are keyed by time_ms. Older project DBs did not have that
    column; those rows are treated as a static t=0 calibration.
    """
    columns = {row[1] for row in con.execute("PRAGMA table_info(video_calibrations)")}
    if "time_ms" in columns:
        rows = con.execute(
            "SELECT video_id, time_ms, inverse_homography_json "
            "FROM video_calibrations ORDER BY video_id, time_ms"
        ).fetchall()
    else:
        rows = con.execute(
            "SELECT video_id, 0, inverse_homography_json "
            "FROM video_calibrations ORDER BY video_id, segment_idx"
        ).fetchall()

    by_video: dict[str, list[tuple[int, np.ndarray]]] = {}
    for video_id, time_ms, inv_json in rows:
        h_fp = np.asarray(json.loads(inv_json), dtype=np.float64).reshape(3, 3)
        by_video.setdefault(video_id, []).append((int(time_ms), h_fp))
    for calibs in by_video.values():
        calibs.sort(key=lambda item: item[0])
    return by_video


def _homography_at_time(calibs: list[tuple[int, np.ndarray]], time_ms: int) -> np.ndarray:
    if len(calibs) == 1:
        return calibs[0][1]

    times = [t for t, _h in calibs]
    idx = bisect_right(times, time_ms)
    if idx <= 0:
        return calibs[0][1]
    if idx >= len(calibs):
        return calibs[-1][1]

    t0, h0 = calibs[idx - 1]
    t1, h1 = calibs[idx]
    alpha = 0.0 if t1 == t0 else (time_ms - t0) / (t1 - t0)
    c0 = _project(h0, FIFA_CORNERS)
    c1 = _project(h1, FIFA_CORNERS)
    corners = c0 * (1.0 - alpha) + c1 * alpha
    return cv2.getPerspectiveTransform(
        FIFA_CORNERS.astype(np.float32),
        corners.astype(np.float32),
    )


def _frame_time_ms(cap: cv2.VideoCapture, idx: int, fps: float) -> int:
    pos_ms = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
    if np.isfinite(pos_ms) and pos_ms > 0:
        return int(round(pos_ms))
    return int(round(idx / max(fps, 1e-6) * 1000.0))


def _record_keypoints(h_fp: np.ndarray, width: int, height: int):
    kp = _project(h_fp, FIELD_XY)
    rec_kp = []
    inframe = 0
    for k in range(NUM_KEYPOINTS):
        x, y = float(kp[k, 0]), float(kp[k, 1])
        ok_finite = np.isfinite(x) and np.isfinite(y)
        rec_kp.append([x, y, 1.0 if ok_finite else 0.0])
        if ok_finite and 0 <= x < width and 0 <= y < height:
            inframe += 1
    return rec_kp, inframe


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True, help="project dir (has project.sqlite + clips/)")
    ap.add_argument("--frames-dir", default="data/myframes")
    ap.add_argument("--out", default="data/mine.jsonl")
    ap.add_argument("--every", type=int, default=25, help="sample 1 frame every N frames")
    ap.add_argument("--max-per-clip", type=int, default=40,
                    help="cap labelled frames per clip; <=0 means unlimited")
    args = ap.parse_args()

    db = os.path.join(args.project, "project.sqlite")
    clips_dir = os.path.join(args.project, "clips")
    if not os.path.exists(db):
        raise SystemExit(f"no project.sqlite under {args.project}")
    os.makedirs(args.frames_dir, exist_ok=True)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)

    con = sqlite3.connect(db)
    by_video = _load_calibrations(con)
    if not by_video:
        raise SystemExit("no calibrations in this project — calibrate some clips first")

    written = 0
    with open(args.out, "w") as fout:
        for video_id, calibs in by_video.items():
            clip = os.path.join(clips_dir, video_id)
            if not os.path.exists(clip):
                print(f"  skip (clip missing): {video_id}")
                continue
            cap = cv2.VideoCapture(clip)
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
            kept = idx = 0
            frame_limit = float("inf") if args.max_per_clip <= 0 else args.max_per_clip
            while kept < frame_limit:
                ok, frame = cap.read()
                if not ok:
                    break
                if idx % max(args.every, 1) == 0:
                    h, w = frame.shape[:2]
                    time_ms = _frame_time_ms(cap, idx, fps)
                    h_fp = _homography_at_time(calibs, time_ms)
                    rec_kp, inframe = _record_keypoints(h_fp, w, h)
                    if inframe >= 4:
                        stem = f"{os.path.splitext(video_id)[0]}_t{time_ms:08d}_f{idx:06d}.jpg"
                        ipath = os.path.abspath(os.path.join(args.frames_dir, stem))
                        cv2.imwrite(ipath, frame)
                        fout.write(json.dumps({"image": ipath, "keypoints": rec_kp}) + "\n")
                        kept += 1
                        written += 1
                idx += 1
            cap.release()
            print(f"  {video_id}: {kept} frames from {len(calibs)} keyframe(s)")

    print(f"wrote {written} labelled frames → {args.out}")
    print("Mix with SoccerNet (concatenate manifests) and retrain.")


if __name__ == "__main__":
    main()
