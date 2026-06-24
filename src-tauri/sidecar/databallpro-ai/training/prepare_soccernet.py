"""Convert SoccerNet camera-calibration annotations → a training manifest.

SoccerNet's calibration data ships, per frame, an image plus a JSON of named
line classes, each a polyline of normalized {x, y} points. This script fits each
line, constructs the line-intersection keypoints (see
`keypoints.SOCCERNET_CONSTRUCTION`), then fits a pitch homography from them and
projects ALL 41 canonical points through it — so the curve/spot landmarks with no
line construction are still labelled, and off-frame keypoints become target-zero
negative supervision (the fix for off-screen hallucination). It writes one JSONL
record per frame:

    {"image": "<abs path>", "keypoints": [[x, y, w], … 41]}   # x,y source pixels

Usage:
    python prepare_soccernet.py --root path/to/soccernet/calibration/train ^
                                --out data/train.jsonl
    # sanity-check the line→keypoint mapping on a few frames first:
    python prepare_soccernet.py --root ... --viz viz/ --limit 20

Layout assumed: <root>/<id>.jpg (or .png) alongside <root>/<id>.json. Pass
`--images` / `--labels` if your split keeps them in separate folders.
"""

from __future__ import annotations

import argparse
import glob
import json
import os

import cv2
import numpy as np

from keypoints import (
    KP_NAMES,
    NUM_KEYPOINTS,
    full_labels_from_homography,
    homography_field_to_pixel,
    keypoints_from_soccernet,
)


def find_pairs(root: str, images: str | None, labels: str | None):
    img_dir = images or root
    lab_dir = labels or root
    pairs = []
    for jpath in sorted(glob.glob(os.path.join(lab_dir, "*.json"))):
        stem = os.path.splitext(os.path.basename(jpath))[0]
        for ext in (".jpg", ".png", ".jpeg"):
            ipath = os.path.join(img_dir, stem + ext)
            if os.path.exists(ipath):
                pairs.append((ipath, jpath))
                break
    return pairs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--images")
    ap.add_argument("--labels")
    ap.add_argument("--out", default="data/train.jsonl")
    ap.add_argument("--viz", help="dir to dump keypoint overlays for QC")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--min-keypoints", type=int, default=4,
                    help="skip frames with fewer constructible in-frame keypoints")
    ap.add_argument("--no-homography-fill", action="store_true",
                    help="keep sparse line-only labels (disable full 41-kp supervision)")
    ap.add_argument("--max-reproj-px", type=float, default=6.0,
                    help="max median reprojection error to trust the fitted homography")
    args = ap.parse_args()

    pairs = find_pairs(args.root, args.images, args.labels)
    if not pairs:
        raise SystemExit(f"no image/json pairs under {args.root}")
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    if args.viz:
        os.makedirs(args.viz, exist_ok=True)

    written = kept = 0
    with open(args.out, "w") as fout:
        for ipath, jpath in pairs:
            if args.limit and written >= args.limit:
                break
            img = cv2.imread(ipath)
            if img is None:
                continue
            h, w = img.shape[:2]
            ann = json.load(open(jpath))
            xy, weight = keypoints_from_soccernet(ann, w, h)
            # Fit a pitch homography from the line intersections and project ALL
            # 41 canonical points: fills the curve/spot landmarks that have no
            # line construction AND marks off-frame keypoints as target-zero
            # (negative supervision). Falls back to sparse labels when the fit is
            # untrustworthy. Matches prepare_from_app.py's full-supervision labels.
            if not args.no_homography_fill:
                hom = homography_field_to_pixel(xy, weight, max_reproj_px=args.max_reproj_px)
                if hom is not None:
                    xy, weight = full_labels_from_homography(hom, w, h)
            inframe = sum(
                1 for k in range(NUM_KEYPOINTS)
                if weight[k] > 0 and 0 <= xy[k, 0] < w and 0 <= xy[k, 1] < h
            )
            written += 1
            if inframe < args.min_keypoints:
                continue
            kept += 1
            rec = {"image": os.path.abspath(ipath),
                   "keypoints": [[float(xy[k, 0]), float(xy[k, 1]), float(weight[k])]
                                 for k in range(NUM_KEYPOINTS)]}
            fout.write(json.dumps(rec) + "\n")
            if args.viz and kept <= (args.limit or 30):
                _dump_viz(img, xy, weight, os.path.join(args.viz, os.path.basename(ipath)))

    print(f"scanned {written} frames, kept {kept} → {args.out}")
    if args.viz:
        print(f"QC overlays in {args.viz} — verify dots sit on real intersections")


def _dump_viz(img, xy, weight, path):
    vis = img.copy()
    for k in range(NUM_KEYPOINTS):
        if weight[k] <= 0:
            continue
        x, y = int(xy[k, 0]), int(xy[k, 1])
        if 0 <= x < vis.shape[1] and 0 <= y < vis.shape[0]:
            cv2.circle(vis, (x, y), 5, (0, 255, 255), -1)
            cv2.putText(vis, KP_NAMES[k], (x + 6, y), cv2.FONT_HERSHEY_PLAIN, 0.8, (0, 255, 255), 1)
    cv2.imwrite(path, vis)


if __name__ == "__main__":
    main()
