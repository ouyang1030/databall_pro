#!/usr/bin/env python3
"""Single-frame keypoint health check for pitch_keypoints.onnx.

Runs the exact inference + preprocessing path of auto_calibrate_tvcalib on one
image (or one frame grabbed from a video) and prints, per channel:

    - the heatmap peak value
    - whether it clears KP_PEAK_THRESHOLD (would contribute a correspondence)
    - the source-pixel location of the peak

It also writes an annotated overlay so you can eyeball *where* the model thinks
each keypoint is — the thing the UI debug dir can't show you when auto-map bails
before the line-refine stage (which is the only place DBP_CALIB_DEBUG writes).

Usage:
    python tools/probe_keypoints.py FRAME.png
    python tools/probe_keypoints.py CLIP.mp4 --time 0.5
    python tools/probe_keypoints.py FRAME.png --overlay /tmp/kp_overlay.png
"""

from __future__ import annotations

import argparse
import sys

import cv2
import numpy as np
import onnxruntime as ort

from databallpro_ai import auto_calibrate_tvcalib as cal


def grab_frame(path: str, time_s: float) -> np.ndarray:
    if path.lower().endswith((".png", ".jpg", ".jpeg", ".bmp", ".webp")):
        img = cv2.imread(path)
        if img is None:
            sys.exit(f"could not read image: {path}")
        return img
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        sys.exit(f"could not open video: {path}")
    cap.set(cv2.CAP_PROP_POS_MSEC, time_s * 1000.0)
    ok, frame = cap.read()
    cap.release()
    if not ok:
        sys.exit(f"could not read frame at t={time_s}s from {path}")
    return frame


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("frame", help="image, or video to grab a frame from")
    ap.add_argument("--time", type=float, default=0.0, help="grab time (s) for video input")
    ap.add_argument(
        "--model",
        default="models/pitch_keypoints.onnx",
        help="path to pitch_keypoints.onnx",
    )
    ap.add_argument("--overlay", default="/tmp/kp_overlay.png", help="annotated overlay output")
    args = ap.parse_args()

    frame = grab_frame(args.frame, args.time)
    src_h, src_w = frame.shape[:2]

    sess = ort.InferenceSession(args.model, providers=["CPUExecutionProvider"])
    heatmaps = cal._run(sess, frame)  # [K, h, w], sigmoid already in-graph

    thr = cal.KP_PEAK_THRESHOLD
    _, hm_h, hm_w = heatmaps.shape
    rows = []
    fired = 0
    for k in range(cal.NUM_KEYPOINTS):
        hm = heatmaps[k]
        idx = int(np.argmax(hm))
        peak = float(hm.flat[idx])
        py, px = divmod(idx, hm_w)
        sx = (px + 0.5) / hm_w * src_w
        sy = (py + 0.5) / hm_h * src_h
        name = cal.PITCH_KEYPOINTS[k][0]
        hit = peak >= thr
        fired += hit
        rows.append((k, name, peak, hit, sx, sy))

    rows.sort(key=lambda r: r[2], reverse=True)
    print(f"frame {src_w}x{src_h}  grid {hm_w}x{hm_h}  threshold={thr}")
    print(f"global max peak = {heatmaps.max():.3f}   channels >= thr = {fired}/{cal.NUM_KEYPOINTS}\n")
    print(f"{'ch':>3} {'name':<20} {'peak':>6}  {'fires':>5}  px,py")
    print("-" * 56)
    for k, name, peak, hit, sx, sy in rows:
        flag = "✓" if hit else " "
        print(f"{k:>3} {name:<20} {peak:6.3f}  {flag:>5}  ({sx:6.1f},{sy:6.1f})")

    # Overlay: green = fired (used), red = below threshold (ignored)
    vis = frame.copy()
    for k, name, peak, hit, sx, sy in rows:
        if peak < 0.15:
            continue  # don't clutter with near-zero noise
        color = (0, 220, 0) if hit else (0, 0, 220)
        cv2.circle(vis, (int(sx), int(sy)), 6, color, 2)
        cv2.putText(vis, name, (int(sx) + 7, int(sy) - 7),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.4, color, 1, cv2.LINE_AA)
    cv2.imwrite(args.overlay, vis)
    print(f"\noverlay → {args.overlay}  (green=used, red=below threshold)")

    if fired < cal.MIN_KEYPOINTS:
        print(f"\n⚠️  only {fired} keypoints fire (need ≥{cal.MIN_KEYPOINTS}); "
              "auto-map returns None *before* line-refine → 0% confidence, no /tmp/dbg dump.")


if __name__ == "__main__":
    main()
