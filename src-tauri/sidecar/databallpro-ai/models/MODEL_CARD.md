# Model Card — `best_stg2.onnx`

## Identity

| Field            | Value                                                              |
| ---------------- | ------------------------------------------------------------------ |
| File             | `best_stg2.onnx`                                                   |
| Size             | 117 722 158 bytes (≈ 112 MB)                                       |
| SHA-256          | `bfc36c5297c5bf7b3b53d2cdcf3a5ae46f4cc21e9bf3a6a1f3c1bc547fb1ed01` |
| Bundled since    | 2026-06-04 (re-trained on RTX 5090, rfdetr 1.7.1)                  |
| Sidecar consumer | `databallpro_ai.detector.FootballDetector`                         |

If you swap this file, **update the SHA above** and re-run
`python3 -m pytest tests/test_detector.py` to confirm the I/O contract
still holds.

> **Note on distribution.** `*.onnx` and this entire `models/`
> directory are listed in the repo's root `.gitignore` (line 54-55).
> The weights are **not in version control** — they're distributed
> separately (release artifact, conda bundle, or built by the
> training pipeline below) and dropped into this directory at install
> time. CI that needs the model must download it first.

## Architecture

- **Family**: [RF-DETR](https://github.com/roboflow/rf-detr) (Roboflow's
  fine-tuneable DETR variant)
- **Stage**: post stage-2 fine-tuning (hence `stg2`)
- **Backbone**: DINOv2 (RFDETRBase, patch_size=14, num_windows=4)
- **Detection head**: 300 DETR queries; post-process applied in Python
  (NOT baked into the graph anymore — see I/O contract below)
- **Input resolution**: 1288×1288 — closest multiple of `patch_size ×
num_windows = 56` to the old 1280 target. The old 1280 fails the
  divisibility constraint of newer rfdetr (≥ 1.7) so this constant
  changed slightly during retraining.

## Training dataset

[Roboflow football-players-detection](https://universe.roboflow.com/roboflow-jvuqo/football-players-detection-3zvbc)
COCO export (version 12, downloaded 2026-06-03).

| Field                              | Value                                                              |
| ---------------------------------- | ------------------------------------------------------------------ |
| Class ids (Roboflow `category_id`) | 1=`ball`, 2=`goalkeeper`, 3=`player`, 4=`referee`                  |
| Class count                        | 4 real + 2 background (indices 0 and 5)                            |
| Norm                               | ImageNet mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]` |
| Expected w/h ratio                 | player/goalkeeper/referee ~ 0.27 (broadcast view); ball ~ 0.5      |

The class indices match Roboflow's `category_id` rather than alphabetical
0-indexed order, because rfdetr's exporter keeps the dataset's native ids.
Indices 0 and 5 in the logit dim are background / padding and must be
silently dropped. See `detector.CLASS_INDEX_MAP` and the regression test
`tests/test_detector.py::test_class_index_maps_via_class_index_map`.

## I/O contract

```
Inputs
  input    [N, 3, 1288, 1288] float32  — ImageNet-normalized, BGR→RGB→CHW

Outputs (RAW — post-process happens in detector.py)
  dets     [N, 300, 4]  float32  — (cx, cy, w, h) normalized to [0, 1]
  labels   [N, 300, 6]  float32  — per-class logits (apply sigmoid in code)
```

Pre-processing: **straight resize to 1288×1288** (no letterbox — the
model was trained that way).

Post-processing in `detector.FootballDetector.detect`:

1. `sigmoid(labels)` → per-class scores; `argmax` → best (cls, score) per query
2. Filter `score >= 0.45` AND `cls ∈ {1,2,3,4}`
3. cxcywh → xyxy, denormalize by source pixel dims
4. ROI mask + scale-prior

## Re-export caveats

rfdetr's `torch.onnx.export` path uses `_upsample_bicubic2d_aa` for the
position-encoding upsample (PE was trained at 560 → has to interpolate to
match 1288). That op has no ONNX symbolic at any opset version, so the
export script must monkey-patch `torch.nn.functional.interpolate` with
`antialias=False` before calling `model.export(...)`. The quality
difference from disabling AA on a 37×37 → 92×92 upsample is negligible.

## Expected behaviour

On the bundled football-players-detection validation split:

- Typical per-frame detection count: 15–25 (22 players + crew + ball variations)
- Mean confidence on a clean broadcast frame: ≥ 0.6
- Sanity gate (`detector.sanity_check`): `mean_count < 5` OR
  `mean_conf < 0.4` over the first 5 processed frames → `RecoverableAiTrackingError`

## ONNX provider preferences

`backend.py` selects the first usable provider from:

1. `CoreMLExecutionProvider` (Apple Silicon — measured ~6 fps on M-series)
2. `CPUExecutionProvider` (fallback everywhere — slower)

CUDA / TensorRT not currently wired; the sidecar target is desktop laptops, not GPU servers.

## Re-training

This file is the output of a **separate** training pipeline (not in
this repo). To reproduce:

1. Pull the football-players-detection COCO dataset from Roboflow.
2. Fine-tune RF-DETR with the upstream `rf_detr/train.py` script.
3. Export to ONNX with post-process baked in (see
   `rf_detr/export.py --bake_postprocess`).
4. Verify I/O shapes match the contract above using
   `python3 -c "import onnxruntime; s=onnxruntime.InferenceSession('best_stg2.onnx'); print([(i.name, i.shape) for i in s.get_inputs()])"`
5. Update the SHA-256 here.
6. Re-run `pytest tests/test_detector.py`.

> **TODO** Once we publish a training repo, link it here.

## Licensing

Inherits the RF-DETR upstream license (Apache-2.0 at time of
fine-tuning) and the Roboflow football-players-detection dataset
license (CC BY 4.0). Dataset attribution must be preserved in any
redistribution.
