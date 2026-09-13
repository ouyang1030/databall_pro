# Model Card — `best_stg2.onnx`

## Identity

| Field         | Value                                                              |
| ------------- | ------------------------------------------------------------------ |
| File          | `best_stg2.onnx`                                                   |
| Size          | 124 940 515 bytes (≈ 119 MiB)                                      |
| SHA-256       | `c516e98aed03887497af73d962395cd432940bbc854f32d22f56948485c7ab3e` |
| Bundled since | 2026-09-12 (RFDETRMedium, `football-data-1520`, baseline)          |
| Consumer      | Rust `inference::detector::FootballDetector` (native `ort`)        |

If you swap this file, **update the SHA above** and re-run
`cargo test --test native_inference detector_loads_and_runs_on_real_weights -- --ignored --nocapture`
to confirm the I/O contract still holds.

> **Note on distribution.** `*.onnx` and this entire `models/`
> directory are listed in the repo's root `.gitignore` (line 54-55).
> The weights are **not in version control** — they're distributed
> separately (release artifact, conda bundle, or built by the
> training pipeline below) and dropped into this directory at install
> time. CI that needs the model must download it first.

## Architecture

- **Family**: [RF-DETR](https://github.com/roboflow/rf-detr) (Roboflow's
  fine-tuneable DETR variant)
- **Checkpoint**: `checkpoint_best_total.pth`; the legacy `best_stg2.onnx`
  bundle name is retained so existing app installations remain compatible.
- **Backbone**: RFDETRMedium (32-stride backbone → block size 32). The prior
  Base checkpoint used DINOv2 patch14 × 4-window (block size 56).
- **Detection head**: 300 DETR queries; post-process applied in the Rust
  consumer (NOT baked into the graph — see I/O contract below)
- **Input resolution**: 1024×1024 — a multiple of the Medium backbone's block
  size 32 (1024 = 32 × 32). Must equal `detector::DEFAULT_INPUT_SIZE`; the graph
  carries a **fixed** input shape, so a mismatch is a hard `ort` error. (The
  prior Base checkpoint ran at 1288 = 56 × 23.)

## Training dataset

[Roboflow `new`](https://universe.roboflow.com/jiangyans-workspace-bzaln/new-oqnb5)
dataset tag `football-data-1520`; training output
`football-medium-v5-1520-baseline`.

`checkpoint_best_total.pth` selected the EMA weights: best validation
mAP@50:95 was 0.7561, versus 0.7283 for the best regular checkpoint. Training
stopped after epoch 29. The epoch-29 regular model recorded mAP@50:95 0.7272,
AP50 0.9461, AP75 0.8153, and mAR@500 0.7781. Its player-class AP@50:95 was
0.8551 with 0.8820 AR and 0.9814 recall at the reported F1 operating point.

| Field                              | Value                                                              |
| ---------------------------------- | ------------------------------------------------------------------ |
| Class ids (Roboflow `category_id`) | 1=`ball`, 2=`goalkeeper`, 3=`player`, 4=`referee`                  |
| Class count                        | 4 real + 2 background (indices 0 and 5)                            |
| Norm                               | ImageNet mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]` |
| Expected w/h ratio                 | player/goalkeeper/referee ~ 0.27 (broadcast view); ball ~ 0.5      |

The class indices match Roboflow's `category_id` rather than alphabetical
0-indexed order, because rfdetr's exporter keeps the dataset's native ids.
Indices 0 and 5 in the logit dim are background / padding and must be
silently dropped. See `DetectionClass::from_logit_index` and its regression
tests in `inference/detector.rs`.

## I/O contract

```
Inputs
  input    [1, 3, 1024, 1024] float32  — ImageNet-normalized, BGR→RGB→CHW

Outputs (RAW — post-process happens in Rust)
  dets     [1, 300, 4]  float32  — (cx, cy, w, h) normalized to [0, 1]
  labels   [1, 300, 6]  float32  — per-class logits (apply sigmoid in code)
```

Pre-processing: **straight resize to 1024×1024** (no letterbox — the
model was trained that way).

Post-processing in Rust `FootballDetector::detect`:

1. `sigmoid(labels)` → per-class scores; `argmax` → best (cls, score) per query
2. Filter `score >= 0.1` AND `cls ∈ {1,2,3,4}`. The low emit floor feeds
   ByteTrack's second association stage; `0.45` remains the confident-detection
   threshold used by sanity checks.
3. cxcywh → xyxy, denormalize by source pixel dims
4. ROI mask + scale-prior

## Re-export caveats

Some rfdetr/PyTorch combinations use `_upsample_bicubic2d_aa` while resizing
the positional encoding to the export resolution. If export fails because
that operator has no ONNX symbolic, monkey-patch
`torch.nn.functional.interpolate` with `antialias=False` before calling
`model.export(...)`. Do not apply the patch when the pinned exporter succeeds
without it.

## Evaluation

The new `football-data-1520` ONNX passed the native ORT load and forward smoke
test on 2026-09-12. A production-compatible COCO evaluation has not yet been
run for this artifact. The following results belong to the replaced
`football-data-1100` ONNX and are retained only as its comparison baseline:

| Split      | Images | mAP@50:95 |   AP50 |   AP75 |
| ---------- | -----: | --------: | -----: | -----: |
| Validation |    113 |    0.6533 | 0.9150 | 0.7345 |
| Test       |     57 |    0.6578 | 0.9091 | 0.7396 |

That historical evaluation omitted the pitch ROI and homography scale-prior
because the COCO dataset has no field-calibration payload. On this reference
test split, the previous `football-data-880` model scored 0.6523 mAP@50:95 and
0.7038 AP75; the `football-data-1100` model improved those metrics by 0.0055
and 0.0358.

## Expected behaviour

On the reference COCO validation split:

- Typical per-frame detection count: 15–25 (22 players + crew + ball variations)
- Mean confidence on a clean broadcast frame: ≥ 0.6
- Sanity gate (`detector.sanity_check`): `mean_count < 5` OR
  `mean_conf < 0.4` over the first 5 processed frames → `RecoverableAiTrackingError`

## ONNX provider preferences

`inference/backend.rs` selects the first usable provider from:

1. `CoreMLExecutionProvider` (Apple Silicon — measured ~5.1 fps on this model)
2. `CPUExecutionProvider` (fallback everywhere — slower)

CUDA / TensorRT not currently wired; the sidecar target is desktop laptops, not GPU servers.

## Re-training

This file is the output of a **separate** training pipeline (not in
this repo). To reproduce:

1. Pull the `football-data-1520` COCO dataset from Roboflow.
2. Fine-tune RF-DETR with the upstream `rf_detr/train.py` script.
3. Export the raw `dets` and `labels` tensors to ONNX; post-processing remains
   in the Rust consumer.
4. Verify I/O shapes match the contract above using
   `python3 -c "import onnxruntime; s=onnxruntime.InferenceSession('best_stg2.onnx'); print([(i.name, i.shape) for i in s.get_inputs()])"`
5. Update the SHA-256 here.
6. Re-run the ignored `native_inference` detector smoke test shown above.

> **TODO** Once we publish a training repo, link it here.

## Licensing

Inherits the RF-DETR upstream license (Apache-2.0 at time of fine-tuning) and
the Roboflow dataset export's MIT license. Dataset attribution must be
preserved in any redistribution.
