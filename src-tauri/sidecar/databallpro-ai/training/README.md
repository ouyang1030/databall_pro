# Pitch-keypoint training (Windows GPU box)

Trains `pitch_keypoints.onnx` — the cold-start initialiser for field
calibration. The app's sidecar (`databallpro_ai.auto_calibrate_tvcalib`) runs
this model, turns the 41 detected pitch landmarks into a homography, and snaps
it onto the white lines. Until you drop a trained `.onnx` into `../models/`, the
app falls back to the classical line-fit / manual calibration.

Contract (must not change without updating the runtime): input
`[1,3,540,960]` ImageNet-normalised RGB, output `[1,41,135,240]` sigmoid
heatmaps, channel order = `keypoints.py::PITCH_KEYPOINTS`. Full details in
`../models/PITCH_KEYPOINTS_MODEL_CARD.md`.

---

## 0. Setup (Windows + NVIDIA GPU)

```powershell
# Install Miniconda, then:
conda create -n dbp-ai python=3.11 -y
conda activate dbp-ai

# PyTorch with CUDA — pick the tag matching your driver (cu124 shown):
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
pip install -r requirements.txt

# sanity: should print True
python -c "import torch; print(torch.cuda.is_available())"
```

Copy this whole `training/` folder to the Windows machine (it's self-contained;
it does NOT need the rest of the app installed). Run every command from inside
`training/`.

## 1. Smoke-test the pipeline (no dataset, ~2 min)

Proves the model + training loop + ONNX export all work on your GPU before you
touch real data:

```powershell
python train.py --synthetic --steps 100 --batch 8 --out runs/smoke
python export_onnx.py --ckpt runs/smoke/best.pt --out runs/smoke/pitch_keypoints.onnx
```

A synthetic-only model is weak on real broadcast frames (domain gap) but it
validates the whole chain. Move on to real data for quality.

## 2. Get the data — SoccerNet calibration (all splits)

Real broadcast football with pitch-line annotations. Pull **train + valid +
test** — more stadiums = more cross-venue robustness. We train on train **+
test** and keep valid held-out for evaluation.

```powershell
pip install SoccerNet
python download_soccernet.py --out soccernet_data        # train + valid + test
```

(Accept the SoccerNet licence prompts. The calibration task ships frames +
per-frame line-class JSONs.)

## 3. Build the training manifest

Converts SoccerNet line annotations → the 41 keypoints. **Verify the mapping
first** on a handful of frames — the line-class names in `keypoints.py`
(`SOCCERNET_CONSTRUCTION`) must match your download:

```powershell
python prepare_soccernet.py --root soccernet_data\calibration\train --viz viz --limit 20
# open viz\*.jpg — yellow dots must sit on the real corners / box intersections.
# if dots are missing/wrong, fix the class-name strings in keypoints.py.

python prepare_soccernet.py --root soccernet_data\calibration\train --out data\train.jsonl
python prepare_soccernet.py --root soccernet_data\calibration\test  --out data\test.jsonl
python prepare_soccernet.py --root soccernet_data\calibration\valid --out data\val.jsonl
```

The sparse SoccerNet line intersections are fitted to a homography and then
projected into the full 41-channel atlas. Points that are constructible but
off-screen become all-zero negative heatmap targets; only visible points enter
the homography consistency loss.

## 4. Train

Train on **train + test** together (more stadiums), validate on the held-out
`val`:

```powershell
python train.py --manifest data\train.jsonl data\test.jsonl --val data\val.jsonl ^
                --epochs 50 --batch 32 --lr 1e-3 --out runs\pitch
```

- `--manifest` takes **multiple files** — they're concatenated (add your own
  `data\mine.jsonl` here too if you ever make some).
- **AMP is on by default on CUDA** (~half the VRAM, faster) so you can push
  `--batch` higher. `--no-amp` to disable.
- VRAM-limited but want a big effective batch? Use **gradient accumulation**:
  `--batch 16 --accum 4` ⇒ effective batch 64.
- The heatmap loss is peak-weighted rather than plain per-pixel MSE, so a
  silent all-zero model is penalised. Homography consistency is delayed by
  default (`--consistency-start-epoch 3 --consistency-warmup-epochs 5`) until
  visible landmarks start to emerge.

~50 epochs on a modern GPU is a few hours. `runs\pitch\best.pt` (lowest val) is
kept automatically.

## 5. Export + install

```powershell
python export_onnx.py --ckpt runs\pitch\best.pt --out ..\models\pitch_keypoints.onnx
```

It verifies the ONNX loads and emits `[1,41,135,240]` probabilities. Copy
`pitch_keypoints.onnx` into the app's `src-tauri/sidecar/databallpro-ai/models/`
on the Mac (the same place `best_stg2.onnx` lives — weights are distributed
out-of-band, not via git).

## 6. Confirm it works in the app

```bash
# on the Mac, in src-tauri/sidecar/databallpro-ai
pytest tests/test_auto_calibrate_tvcalib.py        # contract still holds
DBP_CALIB_DEBUG=/tmp/dbg <run the app>             # Auto map → check /tmp/dbg/calib_overlay.png
```

Then open a clip in the app and click **Auto map** on an end-on view.

---

## 7. If Auto map still fails on YOUR clips (camera-domain gap)

SoccerNet is almost entirely standard main-broadcast cameras. If your footage is
a different angle (tactical / behind-goal / Hawk-Eye), a SoccerNet-only model
detects keypoints confidently but in the _wrong_ places → `findHomography` gets
0 inliers → falls back to manual. Diagnose and fix:

**Diagnose** — measure real pixel error (the scalar loss alone is still less
important than recall / median pixel error):

```powershell
python eval_manifest.py --manifest data\val.jsonl --ckpt runs\pitch\best.pt --viz evalviz --limit 30
#  median < ~10 px on SoccerNet val  → model is fine; your clip is a DOMAIN gap → fixes below
#  median large on val too           → labels/training problem → re-check prepare_soccernet --viz
```

**Fix A — geometric augmentation (already on).** `dataset.py` now applies a
random perspective warp to image+keypoints (`GEOM_AUG_*`), synthesising new
viewpoints from every SoccerNet frame. Just retrain; it closes much of the gap
for free.

**Fix B — train on YOUR cameras (most effective).** Manually calibrate a handful
of your own clips in the app (Manual map — make sure the overlay snaps to the
lines), then turn those homographies into exact labels automatically:

```powershell
python prepare_from_app.py --project "C:\path\to\My Project" ^
       --frames-dir data\myframes --out data\mine.jsonl --every 25
# concatenate with SoccerNet and retrain:
type data\train.jsonl data\mine.jsonl > data\train_all.jsonl
python train.py --manifest data\train_all.jsonl --val data\val.jsonl --epochs 40 --out runs\pitch2
```

Calibrate a few DIFFERENT clips/angles for coverage. For moving-camera clips,
multiple app keyframes are interpolated by timestamp before labels are
projected, matching the app's runtime calibration path.

### Tuning notes

- Keep preprocessing identical everywhere (960×540, RGB, ImageNet norm) — it's
  baked into `dataset.preprocess_image` and `auto_calibrate_tvcalib._preprocess`.
- If `Auto map` confidence is low, drop `KP_PEAK_THRESHOLD` (runtime) or train
  longer / add SoccerNet `test` split.
- The model is camera-agnostic; more diverse training cameras = more robust
  cold-start. Mixing in your own labelled Hawk-Eye frames helps most.
