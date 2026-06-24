#!/usr/bin/env python3
"""Offline auto-calibration evaluation harness (Phase 0).

Scores the production calibration path (`calibrate_frame`) against hand-labelled
ground-truth frames, broken down by camera type, so every solver/model change
can be measured instead of eyeballed.

Fixture format — one pair per labelled frame in the fixtures dir:

    <name>.png            (or .jpg) — the source frame
    <name>.json:
        {
          "camera_type": "center-circle",      # free tag for grouping
          "correspondences": [                  # >= 4 hand-labelled pairs
            [px, py, fx, fy],                   # pixel (source px) <-> field (m)
            ...
          ]
        }

Label them with the app's manual N-point picker (place >= 6 visible landmarks,
then read the saved correspondences from the project DB / bindings), or any
tool that yields pixel<->field-metre pairs. More points + good spread = a more
trustworthy ground truth.

Metric: fit a ground-truth field->pixel homography from the labelled pairs, then
for each labelled field point measure how far the PREDICTED calibration places
it from the labelled pixel (reprojection error, px). Reports mean / median / max
per fixture and aggregated per camera type, plus the method + confidence the
pipeline chose.

Usage:
    python tools/eval_calibration.py [fixtures_dir]    # default: tools/calib_fixtures
"""

from __future__ import annotations

import json
import os
import sys
from collections import defaultdict

import numpy as np

# Make the package importable when run from the repo.
_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.normpath(os.path.join(_HERE, "..")))

try:
    import cv2
except ImportError:  # pragma: no cover
    print("eval_calibration requires opencv (pip install opencv-python-headless)")
    sys.exit(1)

from databallpro_ai.auto_calibrate import calibrate_frame  # noqa: E402
from databallpro_ai.auto_calibrate_lines import FIFA_CORNERS  # noqa: E402

_IMG_EXTS = (".png", ".jpg", ".jpeg", ".bmp")


def _homography_field_to_pixel(corr: np.ndarray):
    """Fit field(m) -> pixel H from N x [px, py, fx, fy] correspondences."""
    pixel = corr[:, :2].astype(np.float64)
    field = corr[:, 2:].astype(np.float64)
    if corr.shape[0] == 4:
        h = cv2.getPerspectiveTransform(field.astype(np.float32), pixel.astype(np.float32))
    else:
        h, _ = cv2.findHomography(field, pixel, cv2.RANSAC, 5.0)
    return h


def _project(h, field_pts):
    homog = np.hstack([field_pts, np.ones((field_pts.shape[0], 1))])
    proj = homog @ np.asarray(h).T
    return proj[:, :2] / proj[:, 2:3]


def _predicted_homography(result, corr_gt):
    """field -> pixel H from the pipeline result: prefer its on-screen
    correspondences, else the 4-corner quad."""
    if result is None:
        return None
    if result.correspondences and len(result.correspondences) >= 4:
        return _homography_field_to_pixel(np.asarray(result.correspondences, dtype=np.float64))
    quad = np.asarray(result.points_pixel, dtype=np.float32)
    fifa = np.asarray(FIFA_CORNERS, dtype=np.float32)
    try:
        return cv2.getPerspectiveTransform(fifa, quad)
    except cv2.error:
        return None


def _load_fixtures(fixtures_dir):
    items = []
    for name in sorted(os.listdir(fixtures_dir)):
        base, ext = os.path.splitext(name)
        if ext.lower() not in _IMG_EXTS:
            continue
        meta_path = os.path.join(fixtures_dir, base + ".json")
        if not os.path.exists(meta_path):
            print(f"  skip {name}: no {base}.json")
            continue
        with open(meta_path) as fh:
            meta = json.load(fh)
        corr = np.asarray(meta.get("correspondences", []), dtype=np.float64)
        if corr.ndim != 2 or corr.shape[0] < 4 or corr.shape[1] != 4:
            print(f"  skip {name}: need >= 4 [px,py,fx,fy] correspondences")
            continue
        items.append((base, os.path.join(fixtures_dir, name), meta, corr))
    return items


def _evaluate_one(img_path, corr):
    img = cv2.imread(img_path)
    if img is None:
        return None
    result = calibrate_frame(img)
    h_pred = _predicted_homography(result, corr)
    field = corr[:, 2:].astype(np.float64)
    pixel_gt = corr[:, :2].astype(np.float64)
    if h_pred is None:
        return {"result": result, "errors": None}
    pred = _project(h_pred, field)
    errs = np.linalg.norm(pred - pixel_gt, axis=1)
    return {"result": result, "errors": errs}


def main() -> int:
    fixtures_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(_HERE, "calib_fixtures")
    if not os.path.isdir(fixtures_dir):
        print(f"No fixtures dir at {fixtures_dir}. Create it and add <name>.png + <name>.json.")
        print(__doc__)
        return 1

    fixtures = _load_fixtures(fixtures_dir)
    if not fixtures:
        print(f"No usable fixtures in {fixtures_dir}.")
        return 1

    print(f"{'fixture':<24}{'camera':<16}{'method':<20}{'conf':>6}{'mean':>8}{'med':>8}{'max':>8}")
    print("-" * 90)
    by_type: dict[str, list[float]] = defaultdict(list)
    for base, img_path, meta, corr in fixtures:
        cam = meta.get("camera_type", "?")
        ev = _evaluate_one(img_path, corr)
        if ev is None:
            print(f"{base:<24}{cam:<16}{'<image read fail>':<20}")
            continue
        result = ev["result"]
        method = result.method if result else "FAILED"
        conf = f"{result.confidence:.2f}" if result else "-"
        if ev["errors"] is None:
            print(f"{base:<24}{cam:<16}{method:<20}{conf:>6}{'  no-H':>8}")
            continue
        e = ev["errors"]
        mean, med, mx = float(e.mean()), float(np.median(e)), float(e.max())
        by_type[cam].append(mean)
        print(
            f"{base:<24}{cam:<16}{method:<20}{conf:>6}{mean:>8.1f}{med:>8.1f}{mx:>8.1f}"
        )

    print("-" * 90)
    print("Per camera-type mean reprojection error (px):")
    for cam in sorted(by_type):
        vals = by_type[cam]
        print(f"  {cam:<18} n={len(vals):<3} mean={np.mean(vals):.1f}  worst={np.max(vals):.1f}")
    all_vals = [v for vs in by_type.values() for v in vs]
    if all_vals:
        print(f"  {'ALL':<18} n={len(all_vals):<3} mean={np.mean(all_vals):.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
