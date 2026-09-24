# Model Card — `pitch_keypoints.onnx`

The cold-start initialiser for field calibration. A heatmap keypoint detector
that locates named pitch landmarks in a single frame; the native runtime
(`src/inference/pitch_keypoints.rs`, then `src/inference/field_calib`) turns the
detected keypoints into a homography and then snaps it onto the white lines with
the chamfer refiner.

> **Backwards compatibility.** The runtime accepts **both** 35-channel (v1) and
> 41-channel (v2) models. When a 35-channel model is loaded, channels are
> remapped to the v2 layout automatically (the 8 new channels — 6–9 and 15–18 —
> are zero-filled, 2 dropped channels are discarded). Retrain to get the full 41-channel atlas.

## I/O contract

|        | Name       | Shape               | dtype   | Notes                                                                                                                          |
| ------ | ---------- | ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Input  | `input`    | `[1, 3, 540, 960]`  | float32 | ImageNet-normalised, **RGB**, CHW. Straight resize from source frame (no letterbox).                                           |
| Output | `heatmaps` | `[1, 41, 135, 240]` | float32 | Per-keypoint probability in `[0, 1]` (apply sigmoid **in-graph**). Channel order = the table below. Output stride 4 (input/4). |

`pitch_keypoints::extract_keypoints` peak-picks each channel; a channel whose
max ≥ `KP_PEAK_THRESHOLD` (0.45) contributes one correspondence at the
soft-argmax position around the peak cell, mapped back to source pixels. Off-screen / occluded
keypoints should be all-zero channels.

Constants to keep in sync if you change the architecture: `INPUT_W=960`,
`INPUT_H=540`, `MODEL_INPUT_NAME="input"`, `NUM_KEYPOINTS=41` in
`src/inference/pitch_keypoints.rs`. The grid resolution (135×240) is read from the
output tensor at runtime, so only the **channel count + order** are hard
contracts.

## Keypoint channels (order IS the contract)

Coordinates are metres on a 105×68 FIFA pitch (x = goal-line→goal-line,
y = top-touchline→bottom-touchline), mirroring the frontend `FIELD_REFERENCES`
atlas (`src/features/tracking-ai/utils/fieldReferences.ts`).

v2 atlas (41 channels) — 4+2+4+1+4+4+8+8+2+4:

```
 ch  name                  field (x, y)       ch  name                  field (x, y)
 ── ────────────────────── ─────────────       ── ────────────────────── ─────────────
  0  corner-tl             (  0.00,  0.00)     21  pa-l-bot-in          ( 16.50, 54.16)
  1  corner-tr             (105.00,  0.00)     22  pa-l-bot-out         (  0.00, 54.16)
  2  corner-br             (105.00, 68.00)     23  pa-r-top-out         (105.00, 13.84)
  3  corner-bl             (  0.00, 68.00)     24  pa-r-top-in          ( 88.50, 13.84)
  4  halfway-top           ( 52.50,  0.00)     25  pa-r-bot-in          ( 88.50, 54.16)
  5  halfway-bot           ( 52.50, 68.00)     26  pa-r-bot-out         (105.00, 54.16)
  6  halfway-top-l ★       ( 43.35,  0.00)     27  ga-l-top-out         (  0.00, 24.84)
  7  halfway-top-r ★       ( 61.65,  0.00)     28  ga-l-top-in          (  5.50, 24.84)
  8  halfway-bot-l ★       ( 43.35, 68.00)     29  ga-l-bot-in          (  5.50, 43.16)
  9  halfway-bot-r ★       ( 61.65, 68.00)     30  ga-l-bot-out         (  0.00, 43.16)
 10  center-spot           ( 52.50, 34.00)     31  ga-r-top-out         (105.00, 24.84)
 11  center-circle-top     ( 52.50, 24.85)     32  ga-r-top-in          ( 99.50, 24.84)
 12  center-circle-bot     ( 52.50, 43.15)     33  ga-r-bot-in          ( 99.50, 43.16)
 13  center-circle-l       ( 43.35, 34.00)     34  ga-r-bot-out         (105.00, 43.16)
 14  center-circle-r       ( 61.65, 34.00)     35  pen-spot-l           ( 11.00, 34.00)
 15  center-grid-tl ★      ( 43.35, 24.85)     36  pen-spot-r           ( 94.00, 34.00)
 16  center-grid-tr ★      ( 61.65, 24.85)     37  pa-arc-l-top         ( 16.50, 26.69)
 17  center-grid-bl ★      ( 43.35, 43.15)     38  pa-arc-l-bot         ( 16.50, 41.31)
 18  center-grid-br ★      ( 61.65, 43.15)     39  pa-arc-r-top         ( 88.50, 26.69)
 19  pa-l-top-out          (  0.00, 13.84)     40  pa-arc-r-bot         ( 88.50, 41.31)
 20  pa-l-top-in           ( 16.50, 13.84)

★ = new in v2 (not present in the old 35-channel model)
```

### Changes from v1 (35 channels)

| Change                            | Channels                             | Rationale                                                                |
| --------------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| **+4 circle-tangent touchline**   | `halfway-top-l/r`, `halfway-bot-l/r` | The x-coordinate where center circle tangent columns meet the touchlines |
| **+4 center-circle bounding-box** | `center-grid-tl/tr/bl/br`            | Breaks the near-collinear degeneracy on center-circle views              |
| **−2 goal-line midpoints**        | `goalline-l-mid`, `goalline-r-mid`   | Not in the manual picker; rarely visible in broadcast                    |

## Training recipe (local, GPL → ONNX)

1. **Dataset.** [SoccerNet camera-calibration](https://www.soccer-net.org/)
   Map its line-intersection labels onto the 41 named keypoints above.
   `prepare_soccernet.py` handles the mapping + fills all 41 channels via
   homography projection. Regenerate manifests after upgrading from v1.
2. **Architecture.** ResNet34-UNet heatmap regressor. Final layer: 41-channel
   1×1 conv + sigmoid.
3. **Loss.** `masked_heatmap_loss` (per-pixel MSE) + `combined_loss` with a
   differentiable homography consistency term (rewards keypoint configurations
   that yield good homographies — directly penalises the center-circle
   collinearity problem).
4. **Augmentation.** Photometric jitter, random perspective warp (12% corner
   jitter), random crop (40–80%, simulating zoomed views), horizontal flip
   with left↔right keypoint identity swap, Gaussian noise, JPEG compression.
5. **Preprocess (must match inference).** Resize to 960×540, RGB, `/255`,
   ImageNet mean/std, NCHW.
6. **Export.**
   ```python
   torch.onnx.export(
       model, dummy_960x540, "pitch_keypoints.onnx",
       input_names=["input"], output_names=["heatmaps"],
       opset_version=17, dynamic_axes=None,   # fixed [1,3,540,960]
   )
   ```
   Keep sigmoid inside the graph. Drop the file here and re-run
   `cargo test --test native_inference pitch_keypoint`.
7. **Sanity.** With the real model in place, run the app's _Auto map_ on an
   end-on clip and judge the result on the manual-keyframe benchmark
   (`calibration_benchmark` in `src/inference/field_calib/bench.rs`).

## Licensing

Train with whatever (GPL) code is convenient; only the resulting `.onnx`
tensors ship. The fitting + refinement (`src/inference/pitch_keypoints.rs`,
`src/inference/field_calib/`) is our own code. Flag the dataset
licence (SoccerNet is research-use) separately from the weights.
