"""Measure REAL keypoint accuracy (pixel error) on a manifest — the metric the
training loss hides. Heatmap MSE goes to ~0 just by predicting the zero
background, so a tiny `loss` can coexist with useless localisation. This reports
median/mean pixel error, detection rate on labelled frames, and false positives
on labelled-offscreen channels. Optionally dumps prediction-vs-label overlays.

    python eval_manifest.py --manifest data/val.jsonl --ckpt runs/pitch/best.pt --viz evalviz --limit 30

Read it like this:
  * median error < ~10 px on val  → model learned; a failing real clip is a
    DOMAIN gap (different camera) → add geometric augmentation / your own frames.
  * median error large on val too  → LABELS are wrong (mapping) or training bug
    → check prepare_soccernet --viz overlays.
"""

from __future__ import annotations

import argparse
import json
import os

import cv2
import numpy as np
import torch

from dataset import HM_H, HM_W, preprocess_image
from keypoints import KP_NAMES, NUM_KEYPOINTS
from model import PitchKeypointNet

PEAK_THR = 0.45


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--viz")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    args = ap.parse_args()

    model = PitchKeypointNet(pretrained=False).to(args.device).eval()
    model.load_state_dict(torch.load(args.ckpt, map_location=args.device))
    if args.viz:
        os.makedirs(args.viz, exist_ok=True)

    records = [json.loads(l) for l in open(args.manifest) if l.strip()]
    if args.limit:
        records = records[: args.limit]

    errors: list[float] = []
    detected = labeled = 0
    absent = false_positive = 0
    for n, rec in enumerate(records):
        img = cv2.imread(rec["image"])
        if img is None:
            continue
        h, w = img.shape[:2]
        kp = np.asarray(rec["keypoints"], dtype=np.float64)  # [41,3]
        with torch.no_grad():
            heat = torch.sigmoid(model(preprocess_image(img)[None].to(args.device)))[0].cpu().numpy()

        vis = img.copy() if args.viz else None
        for k in range(NUM_KEYPOINTS):
            lx, ly, lw = kp[k]
            finite = np.isfinite(lx) and np.isfinite(ly)
            supervised = lw > 0 and finite
            label_in = supervised and 0 <= lx < w and 0 <= ly < h
            hm = heat[k]
            idx = int(np.argmax(hm)); peak = float(hm.flat[idx])
            py, px = divmod(idx, HM_W)
            sx = (px + 0.5) / HM_W * w; sy = (py + 0.5) / HM_H * h
            pred_on = peak >= PEAK_THR
            if label_in:
                labeled += 1
                if pred_on:
                    detected += 1
                    errors.append(float(np.hypot(sx - lx, sy - ly)))
            elif supervised:
                absent += 1
                if pred_on:
                    false_positive += 1
            if vis is not None:
                if label_in:
                    cv2.circle(vis, (int(lx), int(ly)), 5, (0, 255, 0), 2)      # label = green
                if pred_on:
                    cv2.circle(vis, (int(sx), int(sy)), 4, (0, 0, 255), -1)     # pred = red
        if vis is not None and n < (args.limit or 30):
            cv2.imwrite(os.path.join(args.viz, f"eval_{n:03d}.jpg"), vis)

    errors_np = np.asarray(errors) if errors else np.asarray([np.nan])
    print(f"frames: {len(records)}")
    print(f"labeled in-frame keypoints: {labeled}   detected (peak≥{PEAK_THR}): {detected} "
          f"({100*detected/max(labeled,1):.0f}% recall)")
    print(f"labelled off-frame keypoints: {absent}   false positives: {false_positive} "
          f"({100*false_positive/max(absent,1):.1f}%)")
    print(f"pixel error  median={np.nanmedian(errors_np):.1f}  mean={np.nanmean(errors_np):.1f}  "
          f"p90={np.nanpercentile(errors_np,90):.1f}")
    if args.viz:
        print(f"overlays in {args.viz}/  (green=label, red=prediction)")


if __name__ == "__main__":
    main()
