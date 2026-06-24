"""Export a trained checkpoint to `pitch_keypoints.onnx` (the runtime contract).

    python export_onnx.py --ckpt runs/pitch/best.pt --out ../models/pitch_keypoints.onnx

Produces a fixed [1,3,540,960]→[1,41,135,240] graph with sigmoid baked in, then
verifies it: (1) shape/range, and (2) SPATIAL correctness on real frames — the
ONNX must reproduce the checkpoint's per-channel peaks (faithful export), the
confident channels must land on distinct landmarks, and labelled manifests must
clear recall / pixel-error / false-positive gates. The spatial gate is what
stops a useless ONNX from shipping while passing shape+range. Skipped only when
no verify frames are available (or --skip-spatial).
"""

from __future__ import annotations

import argparse

import numpy as np
import torch

from dataset import HM_H, HM_W, INPUT_H, INPUT_W
from keypoints import NUM_KEYPOINTS, tools_check_contract
from model import ExportWrapper, PitchKeypointNet


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out", default="../models/pitch_keypoints.onnx")
    ap.add_argument("--opset", type=int, default=17)
    ap.add_argument("--verify-manifest", default="data/val.jsonl",
                    help="jsonl of labeled frames for the spatial check")
    ap.add_argument("--verify-image", default=None,
                    help="single image for the spatial check (overrides manifest)")
    ap.add_argument("--verify-limit", type=int, default=5)
    ap.add_argument("--skip-spatial", action="store_true",
                    help="export even if the spatial check can't run / fails")
    args = ap.parse_args()

    tools_check_contract()
    net = PitchKeypointNet(pretrained=False)
    net.load_state_dict(torch.load(args.ckpt, map_location="cpu"))
    net.eval()
    wrapped = ExportWrapper(net).eval()

    dummy = torch.zeros(1, 3, INPUT_H, INPUT_W)
    kwargs = dict(
        input_names=["input"], output_names=["heatmaps"],
        opset_version=args.opset, dynamic_axes=None,  # fixed batch=1
    )
    # Prefer the legacy TorchScript exporter (no `onnxscript` dependency). Newer
    # torch defaults to the dynamo exporter; `dynamo=False` forces the old path.
    try:
        torch.onnx.export(wrapped, dummy, args.out, dynamo=False, **kwargs)
    except TypeError:  # older torch: no `dynamo` kwarg
        torch.onnx.export(wrapped, dummy, args.out, **kwargs)
    print(f"exported {args.out}")
    _verify(args.out, dummy)
    _verify_spatial(args.out, net, args)


def _verify(path: str, dummy: torch.Tensor) -> None:
    import onnxruntime as ort

    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    inp = {sess.get_inputs()[0].name: dummy.numpy().astype(np.float32)}
    out = sess.run(None, inp)[0]
    assert out.shape == (1, NUM_KEYPOINTS, HM_H, HM_W), f"bad output shape {out.shape}"
    assert 0.0 <= float(out.min()) and float(out.max()) <= 1.0, "outputs must be sigmoid probabilities"
    print(f"verified ✓  output {out.shape}  range [{out.min():.3f},{out.max():.3f}]")


def _verify_spatial(path: str, net: PitchKeypointNet, args) -> None:
    """Gate the export on faithfulness + non-collapse over real frames. Raises
    SystemExit(1) on failure so a broken ONNX never reaches models/."""
    from verify_onnx_spatial import evaluate, iter_frames

    frames = iter_frames(args.verify_manifest, args.verify_image, args.verify_limit)
    if not frames:
        msg = (f"spatial check SKIPPED: no frames from "
               f"{args.verify_image or args.verify_manifest}")
        if args.skip_spatial:
            print(f"⚠ {msg}")
            return
        raise SystemExit(
            f"✗ {msg}\n  provide --verify-manifest/--verify-image, or pass "
            f"--skip-spatial to export without the spatial guard."
        )

    import onnxruntime as ort

    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    _rows, ok, lines = evaluate(net.eval(), sess, frames)
    print("\n".join(lines))
    if ok:
        print("spatial verified ✓  drop in models/ and run: "
              "pytest tests/test_auto_calibrate_tvcalib.py")
    elif args.skip_spatial:
        print("⚠ spatial check FAILED but --skip-spatial set; exporting anyway.")
    else:
        raise SystemExit(
            "✗ spatial check FAILED — refusing to ship this ONNX. Re-export the "
            "right checkpoint, fix training (see message above), or override with "
            "--skip-spatial if you know what you're doing."
        )


if __name__ == "__main__":
    main()
