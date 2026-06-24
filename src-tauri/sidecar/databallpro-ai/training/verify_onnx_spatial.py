"""Spatial-correctness checks the bare shape/range verify in export_onnx.py
misses. Runs BOTH the torch checkpoint and the exported ONNX on real frames and
reports, per source:

  * FAITHFULNESS — per-channel argmax disagreement between .pt and .onnx
    (should be ~0 cells if the export reproduces the checkpoint),
  * COLLAPSE — how many of the confident channels land on *distinct* cells.
    A healthy model puts ~one unique argmax per visible landmark; untrained /
    spurious channels collapse many channels onto the same cell (the failure
    that shipped a useless ONNX while passing shape+range checks).
  * LABEL ACCURACY — when a manifest provides keypoints, require recall,
    median pixel error, and off-frame false-positive rate to clear runtime-ish
    thresholds.

`export_onnx.py` imports `evaluate()` to gate every export. Standalone CLI
re-checks an already-shipped pair without re-exporting:

    python verify_onnx_spatial.py --ckpt runs/pitch2/best.pt \
        --onnx ../models/pitch_keypoints.onnx --manifest data/val.jsonl --limit 5
"""
from __future__ import annotations

import argparse
import json
import os

import cv2
import numpy as np
import torch

from dataset import preprocess_image
from keypoints import NUM_KEYPOINTS
from model import PitchKeypointNet

PEAK_THR = 0.45

# Gate thresholds. Faithfulness is an export guarantee (always true for a correct
# export, footage-independent). Collapse is a model-quality gate: even one good
# in-distribution frame of a properly-supervised model stays well under it.
FAITHFUL_MAX_CELLS = 1.0   # median .pt-vs-.onnx argmax disagreement (cells)
COLLAPSE_MAX_RATIO = 0.15  # mean (1 - unique/active) across frames
MIN_MEAN_ACTIVE = 4.0      # enough confident channels for a homography
MIN_LABEL_RECALL = 0.35
MAX_LABEL_MEDIAN_PX = 25.0
MAX_FALSE_POSITIVE_RATE = 0.30


def _argmax_cells(heat: np.ndarray):
    """Per-channel (px, py, peak) plus the count of *unique* cells among
    channels whose peak clears PEAK_THR."""
    cells = []
    seen = set()
    _channels, _hm_h, hm_w = heat.shape
    for k in range(NUM_KEYPOINTS):
        idx = int(np.argmax(heat[k]))
        py, px = divmod(idx, hm_w)
        peak = float(heat[k].flat[idx])
        cells.append((px, py, peak))
        if peak >= PEAK_THR:
            seen.add((px, py))
    return cells, len(seen)


def iter_frames(manifest: str | None, image: str | None, limit: int):
    """Yield frame samples from a manifest or single --image.

    Manifest samples carry their keypoint labels so the export gate can reject
    all-off / low-recall models. A standalone --image has no labels and only
    exercises faithfulness + active/collapse checks.
    """
    if image:
        img = cv2.imread(image)
        return [{"frame": img, "keypoints": None}] if img is not None else []
    if not manifest or not os.path.exists(manifest):
        return []
    frames = []
    with open(manifest) as f:
        for i, line in enumerate(f):
            if i >= limit:
                break
            rec = json.loads(line)
            path = rec.get("image") or rec.get("path") or rec.get("frame")
            img = cv2.imread(path) if path else None
            if img is not None:
                frames.append({"frame": img, "keypoints": rec.get("keypoints")})
    return frames


def evaluate(model: PitchKeypointNet, sess, frames):
    """Compare torch checkpoint vs ONNX over `frames`.

    Returns (rows, ok, lines): rows are per-frame metric dicts, `ok` is the
    overall gate verdict, `lines` are printable report lines (incl. verdict).
    `model` is the bare net (logits); sigmoid is applied here to match the
    ExportWrapper / runtime contract.
    """
    in_name = sess.get_inputs()[0].name
    rows = []
    label_errors: list[float] = []
    total_labeled = total_detected = 0
    total_absent = total_false_positive = 0
    for sample in frames:
        if isinstance(sample, dict):
            frame = sample["frame"]
            labels = sample.get("keypoints")
        else:  # Backwards-compatible for older tests/helpers.
            frame = sample
            labels = None
        blob = preprocess_image(frame)[None]
        with torch.no_grad():
            pt = torch.sigmoid(model(blob))[0].numpy()
        onnx = np.asarray(sess.run(None, {in_name: blob.numpy().astype(np.float32)})[0])[0]

        pt_cells, pt_uniq = _argmax_cells(pt)
        on_cells, on_uniq = _argmax_cells(onnx)
        active = sum(1 for *_p, pk in pt_cells if pk >= PEAK_THR)

        d = []
        for k in range(NUM_KEYPOINTS):
            if pt_cells[k][2] >= PEAK_THR:
                dx = pt_cells[k][0] - on_cells[k][0]
                dy = pt_cells[k][1] - on_cells[k][1]
                d.append((dx * dx + dy * dy) ** 0.5)

        labeled = detected = absent = false_positive = 0
        frame_errors: list[float] = []
        if labels is not None:
            kp = np.asarray(labels, dtype=np.float64)
            src_h, src_w = frame.shape[:2]
            _channels, hm_h, hm_w = pt.shape
            for k in range(min(NUM_KEYPOINTS, kp.shape[0])):
                lx, ly, lw = kp[k]
                finite = np.isfinite(lx) and np.isfinite(ly)
                supervised = lw > 0 and finite
                label_in = supervised and 0 <= lx < src_w and 0 <= ly < src_h
                pred_on = pt_cells[k][2] >= PEAK_THR
                sx = (pt_cells[k][0] + 0.5) / hm_w * src_w
                sy = (pt_cells[k][1] + 0.5) / hm_h * src_h
                if label_in:
                    labeled += 1
                    if pred_on:
                        detected += 1
                        err = float(np.hypot(sx - lx, sy - ly))
                        frame_errors.append(err)
                        label_errors.append(err)
                elif supervised:
                    absent += 1
                    if pred_on:
                        false_positive += 1
            total_labeled += labeled
            total_detected += detected
            total_absent += absent
            total_false_positive += false_positive

        rows.append({
            "active": active,
            "pt_uniq": pt_uniq,
            "onnx_uniq": on_uniq,
            "median_dpx": float(np.median(d)) if d else 0.0,
            "max_dpx": float(np.max(d)) if d else 0.0,
            "collapse": (1.0 - pt_uniq / active) if active else 0.0,
            "label_recall": detected / max(labeled, 1),
            "label_median_px": float(np.median(frame_errors)) if frame_errors else float("nan"),
            "false_positive_rate": false_positive / max(absent, 1),
        })

    med = float(np.median([r["median_dpx"] for r in rows]))
    collapse = float(np.mean([r["collapse"] for r in rows]))
    mean_active = float(np.mean([r["active"] for r in rows]))
    faithful = med <= FAITHFUL_MAX_CELLS
    not_collapsed = collapse <= COLLAPSE_MAX_RATIO
    active_enough = mean_active >= MIN_MEAN_ACTIVE
    has_labels = total_labeled > 0
    label_recall = total_detected / max(total_labeled, 1)
    label_median = float(np.median(label_errors)) if label_errors else float("inf")
    fp_rate = total_false_positive / max(total_absent, 1)
    label_ok = (
        not has_labels
        or (
            label_recall >= MIN_LABEL_RECALL
            and label_median <= MAX_LABEL_MEDIAN_PX
            and fp_rate <= MAX_FALSE_POSITIVE_RATE
        )
    )
    ok = faithful and not_collapsed and active_enough and label_ok

    lines = [
        f"{'frame':>5}  {'active':>6}  {'pt_uniq':>7}  {'onnx_uniq':>9}  "
        f"{'median_dpx':>10}  {'collapse':>8}  {'recall':>7}  {'err_px':>7}  {'fp':>6}"
    ]
    for i, r in enumerate(rows):
        err = r["label_median_px"]
        err_s = "n/a" if np.isnan(err) else f"{err:.1f}"
        lines.append(
            f"{i:>5}  {r['active']:>6}  {r['pt_uniq']:>7}  {r['onnx_uniq']:>9}  "
            f"{r['median_dpx']:>10.1f}  {r['collapse']:>8.2f}  "
            f"{100*r['label_recall']:>6.0f}%  {err_s:>7}  "
            f"{100*r['false_positive_rate']:>5.1f}%"
        )
    lines.append("")
    lines.append(
        f"faithfulness: median {med:.2f} cells (<= {FAITHFUL_MAX_CELLS}) -> "
        f"{'OK' if faithful else 'BROKEN: ONNX does not match the checkpoint'}"
    )
    lines.append(
        f"collapse:     {collapse:.2f} (<= {COLLAPSE_MAX_RATIO}) -> "
        f"{'OK' if not_collapsed else 'BAD: channels collapse onto shared cells (untrained / spurious)'}"
    )
    lines.append(
        f"active:       mean {mean_active:.1f} (>= {MIN_MEAN_ACTIVE}) -> "
        f"{'OK' if active_enough else 'BAD: too few confident keypoints for homography'}"
    )
    if has_labels:
        lines.append(
            f"labels:       recall {100*label_recall:.0f}% (>= {100*MIN_LABEL_RECALL:.0f}%), "
            f"median {label_median:.1f}px (<= {MAX_LABEL_MEDIAN_PX}), "
            f"fp {100*fp_rate:.1f}% (<= {100*MAX_FALSE_POSITIVE_RATE:.0f}%) -> "
            f"{'OK' if label_ok else 'BAD: localisation/false-positive gate failed'}"
        )
    else:
        lines.append("labels:       skipped (no keypoints in --image input)")
    if not not_collapsed:
        lines.append(
            "  fix: give unlabeled channels negative supervision (target=0, weight=1) "
            "instead of weight==0, and/or match the pitch atlas to the footage."
        )
    return rows, ok, lines


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--onnx", default="../models/pitch_keypoints.onnx")
    ap.add_argument("--manifest", default="data/val.jsonl")
    ap.add_argument("--image", default=None)
    ap.add_argument("--limit", type=int, default=5)
    args = ap.parse_args()

    model = PitchKeypointNet(pretrained=False).eval()
    model.load_state_dict(torch.load(args.ckpt, map_location="cpu"))

    import onnxruntime as ort

    sess = ort.InferenceSession(args.onnx, providers=["CPUExecutionProvider"])
    frames = iter_frames(args.manifest, args.image, args.limit)
    if not frames:
        print("no frames loaded — check --manifest/--image paths")
        return

    _rows, ok, lines = evaluate(model, sess, frames)
    print("\n".join(lines))
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
