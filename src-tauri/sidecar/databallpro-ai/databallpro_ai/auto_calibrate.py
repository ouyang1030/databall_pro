"""Auto-calibration dispatcher (Sprint 5.5a/b).

Run line-based calibration first (green-mask quad as the seed); if it can't
reach a confident fit, fall through to TVCalib ONNX (added in 5.5b). The Rust
caller decides whether to surface the manual CalibrationDialog when this
returns None.

A single sampled frame is enough — pitch geometry doesn't change during a
clip, so we pay the decode cost once per Telestration mount.
"""

from __future__ import annotations

import logging
import math
from dataclasses import replace

from .auto_calibrate_cv import AutoCalibResult, auto_calibrate_cv
from .auto_calibrate_lines import auto_calibrate_lines

LOGGER = logging.getLogger("databallpro-ai.auto_calibrate")


def auto_calibrate_field(
    video_path: str, time_ms: int = 0, seed_quad=None
) -> AutoCalibResult | None:
    """Decode one frame at `time_ms` and run the calibration ladder.

    Order:
        1. Line-fit (auto_calibrate_lines) — aligns the projected pitch-line
           template to the detected white markings. This is the primary path:
           it calibrates against the lines that actually define pitch geometry,
           not the grass blob.
        2. TVCalib ONNX (Sprint 5.5b)       — when trained weights ship.
        3. None → caller falls back to manual UI.

    `seed_quad` is an optional 4×[x, y] pixel seed supplied by the caller —
    typically the previous / manual calibration's corners. When present it
    becomes the primary refinement seed, which is the *reliable* mode: single-
    frame cold-start (no seed) is unreliable on end-on / partial views, so we
    refine a known-good pose instead. The green-mask quad is used as an extra
    cold-start seed only.

    The old green-mask result (`auto_calibrate_cv`) is no longer returned on
    its own — it fits the visible *grass* quad, which only coincides with the
    real pitch when the whole field is in frame and grass stops exactly at the
    touchline. We keep it purely as a line-fit seed.
    """
    frame = _sample_frame(video_path, time_ms)
    if frame is None:
        LOGGER.debug("auto_calibrate: no frame decoded from %s (t=%dms)", video_path, time_ms)
        return None
    LOGGER.debug(
        "auto_calibrate: frame %dx%d mean=%.1f seed=%s t=%dms src=%s",
        frame.shape[1], frame.shape[0], float(frame.mean()),
        seed_quad is not None, time_ms, video_path.rsplit("/", 1)[-1],
    )
    return calibrate_frame(frame, seed_quad=seed_quad)


def calibrate_frame(frame_bgr, seed_quad=None) -> AutoCalibResult | None:
    """Run the calibration ladder on an already-decoded BGR frame.

    Split out of `auto_calibrate_field` so the offline evaluation harness
    (`tools/eval_calibration.py`) can score the exact production path on labelled
    still frames without going through video decode.
    """
    # 1. Reliable path: refine a caller-supplied seed (existing / manual
    #    calibration) against the white lines. Cheap and robust when present.
    if seed_quad is not None:
        refined = auto_calibrate_lines(frame_bgr, seed_quad=seed_quad)
        if refined is not None:
            LOGGER.info("auto_calibrate: refined existing seed (conf=%.2f)", refined.confidence)
            return refined

    # 2. Cold-start ML: keypoint detector supplies the pose initialisation that
    #    classical CV can't get on end-on / panned views. Returns None silently
    #    until the ONNX weights ship.
    tvcalib_result = _try_tvcalib(frame_bgr)
    if tvcalib_result is not None:
        LOGGER.info("auto_calibrate: tvcalib succeeded (conf=%.2f)", tvcalib_result.confidence)
        return tvcalib_result

    # 3. Classical cold-start fallback: green-mask seed + line-fit. Works on
    #    full side-on views; honestly returns None on the hard ones.
    cv_seed = auto_calibrate_cv(frame_bgr)
    line_result = auto_calibrate_lines(
        frame_bgr, seed_quad=cv_seed.points_pixel if cv_seed is not None else None
    )
    if line_result is not None:
        LOGGER.info("auto_calibrate: classical line-fit succeeded (conf=%.2f)", line_result.confidence)
        return line_result

    LOGGER.info("auto_calibrate: all strategies failed; manual fallback expected")
    return None


# ─── Temporal smoothing (anti-jitter) ───────────────────────────────────────
# Every track frame is solved INDEPENDENTLY (a keypoint cold-start each frame).
# Each fit is individually accurate — which is why the
# overlay looks crisp when the video is *paused* — but the few-pixel keypoint
# noise differs frame-to-frame, so during playback the corners wobble and the
# overlay visibly shakes. We low-pass the four corner pixels across frames with a
# One-Euro filter: it smooths hard when the camera is near-static (kills the
# jitter) and relaxes automatically when the camera pans fast (so it doesn't lag
# the motion). https://gery.casiez.net/1euro/
#
# Tunables (pixel units at source resolution; cutoffs in Hz):
_OE_MIN_CUTOFF = 1.0   # at-rest cutoff: lower ⇒ stronger smoothing / more lag
_OE_BETA = 0.05        # speed coupling: higher ⇒ follows fast pans more eagerly
_OE_DCUTOFF = 1.0      # cutoff for the velocity estimate itself


def _oe_alpha(cutoff: float, dt: float) -> float:
    tau = 1.0 / (2.0 * math.pi * cutoff)
    return 1.0 / (1.0 + tau / dt)


class _OneEuroQuad:
    """One-Euro filter over a 4×[x, y] corner quad (8 scalar channels).

    Corner identity is stable across frames (every AutoCalibResult orders its
    quad TL,TR,BR,BL), so per-index filtering is well-defined. `reset()` is
    called on calibration gaps (None frames) so the next valid frame re-anchors
    instead of smoothing across a discontinuity."""

    def __init__(self) -> None:
        self._t_ms: float | None = None
        self._x: list[float] | None = None      # last filtered value (flat 8)
        self._dx: list[float] | None = None      # last filtered velocity (flat 8)

    def reset(self) -> None:
        self._t_ms = None
        self._x = None
        self._dx = None

    def filter(self, quad: list[list[float]], t_ms: float) -> list[list[float]]:
        flat = [c for pt in quad for c in pt]
        if self._x is None or self._t_ms is None:
            self._t_ms, self._x, self._dx = t_ms, list(flat), [0.0] * len(flat)
            return quad
        dt = (t_ms - self._t_ms) / 1000.0
        if dt <= 0.0:
            dt = 1.0 / 30.0
        out_x: list[float] = []
        out_dx: list[float] = []
        for i, value in enumerate(flat):
            dx = (value - self._x[i]) / dt
            a_d = _oe_alpha(_OE_DCUTOFF, dt)
            dx_hat = a_d * dx + (1.0 - a_d) * self._dx[i]
            cutoff = _OE_MIN_CUTOFF + _OE_BETA * abs(dx_hat)
            a = _oe_alpha(cutoff, dt)
            x_hat = a * value + (1.0 - a) * self._x[i]
            out_x.append(x_hat)
            out_dx.append(dx_hat)
        self._t_ms, self._x, self._dx = t_ms, out_x, out_dx
        return [[out_x[0], out_x[1]], [out_x[2], out_x[3]],
                [out_x[4], out_x[5]], [out_x[6], out_x[7]]]


def _smooth_track_result(
    result: AutoCalibResult, t_ms: float, oe: _OneEuroQuad, frame_bgr
) -> AutoCalibResult:
    """Return `result` with its corner quad One-Euro-smoothed in time.

    The correspondences' *field* coordinates are kept (they already carry the
    upstream detection-backed filtering) and only their *pixel* positions are
    re-projected through the smoothed pose. Regenerating the full atlas here
    would re-introduce the phantom handles the tvcalib filter just removed; this
    keeps the save consistent with the smoothed corners without that regression."""
    smoothed = oe.filter(result.points_pixel, t_ms)
    corr = None
    if result.correspondences is not None and len(result.correspondences) >= 4:
        try:
            import cv2  # type: ignore[import-not-found]
            import numpy as np  # type: ignore[import-not-found]

            from .auto_calibrate_lines import FIFA_CORNERS

            h, w = frame_bgr.shape[:2]
            field = np.asarray([[c[2], c[3]] for c in result.correspondences], dtype=np.float64)
            h_inv = cv2.getPerspectiveTransform(
                np.asarray(FIFA_CORNERS, dtype=np.float32),
                np.asarray(smoothed, dtype=np.float32),
            )
            homog = np.hstack([field, np.ones((field.shape[0], 1))])
            proj = homog @ np.asarray(h_inv).T
            reprojected: list[list[float]] = []
            for k in range(field.shape[0]):
                d = proj[k, 2]
                if not np.isfinite(d) or abs(d) < 1e-9:
                    continue
                x, y = proj[k, 0] / d, proj[k, 1] / d
                if np.isfinite(x) and np.isfinite(y) and 0 <= x < w and 0 <= y < h:
                    reprojected.append([float(x), float(y), float(field[k, 0]), float(field[k, 1])])
            if len(reprojected) >= 4:
                corr = reprojected
        except Exception as exc:  # noqa: BLE001 — fall back to raw corners on any failure
            LOGGER.debug("track smoothing: correspondence reproject failed: %s", exc)
    return replace(result, points_pixel=smoothed, correspondences=corr)


# Per-frame calibration cold-starts a keypoint fit on *every* sampled frame
# (offline benchmarking showed that's both faster AND more accurate than
# threading the previous pose through the ~200 ms chamfer refiner: the keypoint
# model is ~40 ms). The chamfer track is now used only to *verify and repair*
# the occasional catastrophic cold-start — see the temporal-consistency block.

# ─── Temporal consistency (gross-outlier repair) ─────────────────────────────
# Cold-starting every frame is accurate on good framings but the keypoint model
# can fail catastrophically on hard ones (e.g. a wide-grass penalty-box view
# where it places the center circle on the box) — and report *high* confidence
# while doing it, so the inlier ratio can't gate it. The reliable signal is
# TEMPORAL: a one-frame pose whose *visible field* jumps half a frame from the
# smoothly-tracked history can't be explained by real camera motion. When that
# happens we verify the jump with a chamfer track from the last good pose: if the
# line-anchored track corroborates the move it was real motion (keep the accurate
# cold-start); if it disagrees, the cold-start was the outlier (use the track).
#
# Consistency is measured by reprojecting an ON-SCREEN field grid through both
# poses — NOT by comparing the four FIFA corners. On a zoomed / partial broadcast
# view those corners extrapolate thousands of px off-screen, where a visually
# negligible pose change swings them by hundreds of px; comparing them would
# false-trigger on essentially every frame. The visible-field displacement is the
# quantity the overlay actually shows.
#
# Max plausible visible-field motion as a fraction of the frame diagonal, per
# SECOND of pan — turned into a per-frame budget via the inter-frame dt so it
# scales with frame_step. A gross half-pitch error moves the visible field
# ~40–50% of the diagonal, an order of magnitude over any real broadcast pan
# between adjacent frames.
_MOTION_BUDGET_PER_SEC = 1.5
_MOTION_BUDGET_MIN = 0.08
_MOTION_BUDGET_MAX = 0.45

# Coarse field grid (metres on a 105×68 pitch) used to measure how much the
# *visible* pitch moved between two poses.
_FIELD_GRID_PTS = [
    [x, y]
    for x in (0.0, 17.5, 35.0, 52.5, 70.0, 87.5, 105.0)
    for y in (0.0, 17.0, 34.0, 51.0, 68.0)
]


def _motion_budget(dt_sec: float) -> float:
    """Per-frame visible-field motion budget (fraction of diagonal) for `dt`."""
    if dt_sec <= 0.0:
        return _MOTION_BUDGET_MIN
    return max(_MOTION_BUDGET_MIN, min(_MOTION_BUDGET_MAX, _MOTION_BUDGET_PER_SEC * dt_sec))


def _pose_disp_frac(quad_a, quad_b, w: int, h: int) -> float:
    """Mean pixel displacement of the field grid between two poses, measured only
    where the grid lands on-screen under `quad_a` (the reference / last good pose),
    as a fraction of the frame diagonal. Robust to off-screen corner blow-up.
    Returns `inf` when the poses are degenerate (treated as a jump)."""
    import cv2  # type: ignore[import-not-found]
    import numpy as np  # type: ignore[import-not-found]

    from .auto_calibrate_lines import FIFA_CORNERS

    diag = math.hypot(w, h)
    if diag <= 0.0:
        return 0.0
    fifa = np.asarray(FIFA_CORNERS, dtype=np.float32)
    try:
        h_a = cv2.getPerspectiveTransform(fifa, np.asarray(quad_a, dtype=np.float32))
        h_b = cv2.getPerspectiveTransform(fifa, np.asarray(quad_b, dtype=np.float32))
    except cv2.error:
        return float("inf")
    grid = np.asarray(_FIELD_GRID_PTS, dtype=np.float64)
    pa = _project_pts(h_a, grid, np)
    pb = _project_pts(h_b, grid, np)
    if pa is None or pb is None:
        return float("inf")
    on = (pa[:, 0] >= 0) & (pa[:, 0] < w) & (pa[:, 1] >= 0) & (pa[:, 1] < h)
    if int(on.sum()) < 3:
        on = np.ones(grid.shape[0], dtype=bool)  # nothing on-screen → compare all
    d = np.hypot(pa[on, 0] - pb[on, 0], pa[on, 1] - pb[on, 1])
    return float(np.mean(d)) / diag


def _project_pts(h_mat, pts, np):
    """Apply a 3×3 homography to Nx2 points; None if any projection is degenerate."""
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ np.asarray(h_mat).T
    den = proj[:, 2]
    if not np.all(np.isfinite(den)) or np.any(np.abs(den) < 1e-9):
        return None
    out = proj[:, :2] / den[:, None]
    if not np.all(np.isfinite(out)):
        return None
    return out


def _carry_forward(quad) -> AutoCalibResult:
    """A low-confidence result that holds the last good pose — used when a frame
    jumps but there are no white lines to verify the jump, so freezing beats
    accepting a possibly-catastrophic cold-start."""
    return AutoCalibResult(
        points_pixel=[[float(p[0]), float(p[1])] for p in quad],
        confidence=0.0,
        method="carry",
        correspondences=None,
    )


def iter_clip_calibrations(
    video_path: str,
    *,
    frame_step: int = 1,
):
    """Decode `video_path` sequentially (one pass) and yield
    ``(time_ms, AutoCalibResult | None)`` for every `frame_step`-th frame.

    This is the per-frame field tracker: instead of calibrating a few sparse
    keyframes and interpolating between them (which lags a moving broadcast
    camera by tens of pixels over a multi-second pan), it calibrates *each*
    sampled frame with a keypoint cold-start, then applies two guards:

      • **Temporal-consistency repair** — a cold-start that jumps further than
        real camera motion allows is verified against a chamfer track from the
        last good pose; if the track disagrees the cold-start was a gross outlier
        and the track is used instead (see `_motion_budget`).
      • **One-Euro corner smoothing** — low-passes the accepted corners in time
        so independent per-frame fits don't make the overlay shake.

    Yields the (smoothed) `AutoCalibResult` (4 corner pixels + confidence +
    optional N-point correspondences); the caller solves/persists the
    homography. A `None` result means that frame couldn't be calibrated (e.g. a
    black cut) — the caller can carry the last good pose forward or skip it.
    """
    try:
        import av  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            "per-frame calibration needs PyAV but it is not installed in this "
            "sidecar Python. Set DATABALLPRO_AI_SIDECAR_PYTHON to a Python that "
            "has `av` (e.g. the project conda env)."
        ) from exc

    container = av.open(video_path)
    try:
        if not container.streams.video:
            return
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        time_base = float(stream.time_base) if stream.time_base else 0.0

        last_good = None       # last accepted corner quad (the tracking anchor)
        prev_t_ms = None
        smoother = _OneEuroQuad()
        decoded = 0
        for frame in container.decode(stream):
            if decoded % frame_step != 0:
                decoded += 1
                continue
            time_ms = (
                int(round(frame.pts * time_base * 1000.0))
                if frame.pts is not None and time_base > 0
                else int(round(decoded / (stream.average_rate or 25) * 1000.0))
            )
            img = frame.to_ndarray(format="bgr24")
            img_h, img_w = img.shape[:2]
            dt_sec = ((time_ms - prev_t_ms) / 1000.0) if prev_t_ms is not None else 0.0
            budget = _motion_budget(dt_sec)

            # Accurate-but-occasionally-catastrophic detector.
            cold = calibrate_frame(img, seed_quad=None)

            if cold is None:
                # Gap (black cut / miss): drop history + filter so the next valid
                # frame re-anchors cleanly instead of tracking a stale pose.
                chosen = None
                smoother.reset()
                last_good = None
            elif last_good is None:
                chosen = cold                      # first valid frame / after a gap
            elif _pose_disp_frac(cold.points_pixel, last_good, img_w, img_h) <= budget:
                chosen = cold                      # visible field consistent → trust it
            else:
                # Cold-start's visible field jumped further than real motion
                # allows. Verify with a chamfer track from the last good pose.
                seeded = calibrate_frame(img, seed_quad=last_good)
                if seeded is None:
                    # No line evidence to corroborate the jump → freeze.
                    chosen = _carry_forward(last_good)
                elif _pose_disp_frac(cold.points_pixel, seeded.points_pixel, img_w, img_h) <= budget:
                    chosen = cold                  # track corroborates → real motion
                else:
                    chosen = seeded                # cold-start was the outlier → repair
                    LOGGER.info(
                        "field_track: repaired outlier cold-start at t=%dms (jump=%.2f diag)",
                        time_ms,
                        _pose_disp_frac(cold.points_pixel, last_good, img_w, img_h),
                    )

            if chosen is not None:
                # Low-pass the corners in time so independent per-frame fits don't
                # make the overlay shake during playback.
                chosen = _smooth_track_result(chosen, time_ms, smoother, img)
                last_good = chosen.points_pixel
            prev_t_ms = time_ms
            yield time_ms, chosen
            decoded += 1
    finally:
        container.close()


# A clip's first frame is often a black cover/leader. Calibrating on it detects
# zero keypoints → "all strategies failed". Skip near-black frames and return the
# first one with real content (callers pass time_ms=0, so we always start at the
# head). Bounded scan so a genuinely dark clip still terminates.
_BLACK_MEAN_THRESH = 12.0   # mean BGR value below this ⇒ treat as black/leader
_MAX_SCAN_FRAMES = 150      # ~5–6 s at 25–30 fps; caps decode cost


def _sample_frame(video_path: str, time_ms: int):
    """Grab one non-black decoded frame near `time_ms` via PyAV.

    Returns None when the codec can't be opened or no frame decodes — the caller
    treats that as an auto-calibration miss and falls back to the manual dialog.
    Near-black leader frames are skipped; if every scanned frame is black the
    brightest one is returned so we still hand the model *something*.

    A *missing* PyAV is different from a per-clip decode miss: it's an
    environment misconfiguration (the sidecar is running a Python without the
    `av` dependency, e.g. a bare `python3` fallback instead of the project env).
    We raise so the failure surfaces as a clear error in the UI instead of
    masquerading as "low confidence 0%" on every clip."""
    try:
        import av  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            "auto-calibration needs PyAV but it is not installed in this sidecar "
            "Python. The sidecar is likely running a fallback interpreter without "
            "the project dependencies — set DATABALLPRO_AI_SIDECAR_PYTHON to a "
            "Python that has `av` (e.g. the project conda env)."
        ) from exc

    try:
        container = av.open(video_path)
    except Exception as exc:  # noqa: BLE001 — codec / IO failures all collapse here
        LOGGER.warning("auto_calibrate: open failed: %s", exc)
        return None

    try:
        if not container.streams.video:
            return None
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"

        if time_ms > 0 and stream.time_base:
            seek_ts = int((time_ms / 1000.0) / float(stream.time_base))
            try:
                container.seek(seek_ts, stream=stream, any_frame=False)
            except Exception:  # noqa: BLE001 — seek failures are non-fatal
                pass

        brightest = None
        brightest_mean = -1.0
        scanned = 0
        for frame in container.decode(stream):
            img = frame.to_ndarray(format="bgr24")
            mean = float(img.mean())
            if mean >= _BLACK_MEAN_THRESH:
                if scanned:
                    LOGGER.debug("auto_calibrate: skipped %d black leader frame(s)", scanned)
                return img
            if mean > brightest_mean:
                brightest_mean, brightest = mean, img
            scanned += 1
            if scanned >= _MAX_SCAN_FRAMES:
                break
        if brightest is not None:
            LOGGER.warning(
                "auto_calibrate: no non-black frame in first %d (brightest mean=%.1f)",
                scanned, brightest_mean,
            )
        return brightest
    finally:
        container.close()


def _try_tvcalib(_frame) -> AutoCalibResult | None:
    """Sprint 5.5b plug. When the user trains TVCalib and the ONNX is
    available, this loads the segmentation+render pipeline and runs it.

    Until then it returns None silently — the dispatcher just falls through
    to manual."""
    try:
        from .auto_calibrate_tvcalib import auto_calibrate_tvcalib  # noqa: F401
    except ImportError:
        return None
    try:
        return auto_calibrate_tvcalib(_frame)
    except Exception as exc:  # noqa: BLE001 — never let TVCalib break the manual fallback
        LOGGER.warning("auto_calibrate: tvcalib failed: %s", exc)
        return None


def auto_calibrate_result_message(request_id: str, result: AutoCalibResult | None) -> dict:
    """Wire payload for `AutoCalibrateResult` op. Sends `null` fields when
    nothing was found so the Rust side can match-skip cleanly."""
    if result is None:
        return {
            "op": "auto_calibrate_result",
            "request_id": request_id,
            "points_pixel": None,
            "confidence": 0.0,
            "method": "",
            "correspondences": None,
        }
    return {
        "op": "auto_calibrate_result",
        "request_id": request_id,
        "points_pixel": result.points_pixel,
        "confidence": float(result.confidence),
        "method": result.method,
        # N × [px, py, fx, fy] for the DLT N-point save path; None when the
        # result carries only a 4-corner quad (e.g. degenerate sampling).
        "correspondences": result.correspondences,
    }
