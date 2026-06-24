"""Football detector wrapping an RF-DETR ONNX export + calibration-guided
filtering (Epic 4 Sprint 3, T18).

Model contract (`best_stg2.onnx`, RF-DETR fine-tuned on Roboflow's
football-players-detection COCO export, exported with rfdetr ≥ 1.7):

    Inputs
      input    [N, 3, 1288, 1288] float32  — ImageNet-normalized, BGR→RGB→CHW

    Outputs (300 DETR queries, RAW — post-process applied in this file)
      dets     [N, 300, 4]  float32  — (cx, cy, w, h) normalized to [0, 1]
      labels   [N, 300, 6]  float32  — per-class logits (NOT sigmoid'd)

    Class index mapping (matches Roboflow dataset `category_id`, NOT
    alphabetical; indices 0 and 5 are background / padding):
      0:  (unused / background)
      1:  ball
      2:  goalkeeper
      3:  player
      4:  referee
      5:  (unused / background)

Pipeline per frame:
    1. Resize directly to 1288×1288 (no letterbox — RF-DETR was trained with
       a straight resize).
    2. BGR→RGB, /255, ImageNet mean/std normalization, NCHW float32.
    3. ONNX forward (single `input` tensor).
    4. sigmoid(labels) → per-class scores; argmax over the class dim →
       (best_cls, best_score) per query.
    5. Filter queries by `best_score >= conf_threshold` and
       `best_cls ∈ {1,2,3,4}`. No NMS — DETR's bipartite-match training
       already dedupes.
    6. cxcywh → xyxy, denormalize by **source** pixel dims so ROI mask /
       homography / wire payload all share the calibration's pixel space.
    7. ROI mask — drop boxes whose bottom-center is outside the calibrated
       field bounds + 50 px buffer (kills crowd / sideline / coach bench).
    8. Scale-prior — project bbox bottom-center through homography to field
       meters; drop boxes more than 1.5× the field diagonal outside it.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Iterable

import numpy as np

LOGGER = logging.getLogger("databallpro-ai.detector")

DEFAULT_INPUT_SIZE = 1288
DEFAULT_CONF_THRESHOLD = 0.45
ROI_BUFFER_PX = 50
FIELD_OUTLIER_MULTIPLIER = 1.5  # boxes >1.5× field diagonal away are dropped

# ImageNet stats — match RF-DETR's training preprocess.
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(3, 1, 1)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(3, 1, 1)


@dataclass(frozen=True)
class Detection:
    """Pixel-space detection in the *original* video frame coordinates."""

    cls: str
    bbox_xywh: tuple[float, float, float, float]  # (x, y, w, h) top-left + size
    conf: float


@dataclass(frozen=True)
class Calibration:
    """Subset of the FieldCalibration record the detector needs at runtime.

    All fields use the same shapes the Rust side persists, so the
    orchestrator can pass `dict(json.loads(payload))` straight in.
    """

    points_pixel: list[list[float]]            # 4 × [x, y] in original pixels
    homography: list[float]                    # row-major 3×3, pixel → field
    inverse_homography: list[float]            # row-major 3×3, field → pixel
    field_corners: list[list[float]]           # 4 × [u, v] in meters
    # Time-keyed calibration keyframes for a moving camera, sorted by time:
    # ((time_ms, ((x,y)×4 pitch-corner pixels)), …). Empty or single ⇒ static
    # (use `homography` / `points_pixel`); ≥2 ⇒ interpolate per frame time.
    keyframes: tuple = ()

    def _corners_at(self, ts_ms: int) -> list[list[float]]:
        """Linearly interpolate the four pitch-corner pixels at `ts_ms` between
        the bracketing keyframes (clamps outside the range)."""
        kf = self.keyframes
        if len(kf) < 2:
            return self.points_pixel
        if ts_ms <= kf[0][0]:
            return [list(p) for p in kf[0][1]]
        if ts_ms >= kf[-1][0]:
            return [list(p) for p in kf[-1][1]]
        i1 = next(i for i, k in enumerate(kf) if k[0] >= ts_ms)
        t0, c0 = kf[i1 - 1]
        t1, c1 = kf[i1]
        if t1 == t0:
            return [list(p) for p in c0]
        a = (ts_ms - t0) / (t1 - t0)
        return [
            [c0[j][0] * (1 - a) + c1[j][0] * a, c0[j][1] * (1 - a) + c1[j][1] * a]
            for j in range(4)
        ]

    def points_pixel_at(self, ts_ms: int) -> list[list[float]]:
        return self._corners_at(ts_ms) if len(self.keyframes) >= 2 else self.points_pixel

    def homography_at(self, ts_ms: int) -> list[float]:
        """Pixel→field homography at `ts_ms`. Re-solved from the interpolated
        corners (4-point exact solve) so it matches the Rust DLT convention."""
        if len(self.keyframes) < 2:
            return self.homography
        import cv2  # type: ignore[import-not-found]
        import numpy as np

        cp = np.asarray(self._corners_at(ts_ms), dtype=np.float32)
        fc = np.asarray(self.field_corners, dtype=np.float32)
        return cv2.getPerspectiveTransform(cp, fc).flatten().tolist()


# Map ONNX class-logit index → class name. Indices not present here
# (background / padding) are dropped silently.
CLASS_INDEX_MAP: dict[int, str] = {
    1: "ball",
    2: "goalkeeper",
    3: "player",
    4: "referee",
}
# Convenience tuple for tests / external lookups — names in index order.
CLASS_NAMES: tuple[str, ...] = tuple(
    CLASS_INDEX_MAP[i] for i in sorted(CLASS_INDEX_MAP)
)

_INPUT_NAME = "input"


class FootballDetector:
    """RF-DETR ONNX-backed detector. Holds the session + a Calibration so
    per-frame `detect()` is just numpy + ROI math."""

    def __init__(
        self,
        session,
        calibration: Calibration,
        input_size: int = DEFAULT_INPUT_SIZE,
        conf_threshold: float = DEFAULT_CONF_THRESHOLD,
        class_index_map: dict[int, str] = CLASS_INDEX_MAP,
    ) -> None:
        self.session = session
        self.calibration = calibration
        self.input_size = input_size
        self.conf_threshold = conf_threshold
        self.class_index_map = class_index_map

        input_names = {inp.name for inp in session.get_inputs()}
        if _INPUT_NAME not in input_names:
            raise ValueError(
                f"ONNX model is not an RF-DETR export — expected input "
                f"{{{_INPUT_NAME!r}}}, got {sorted(input_names)}"
            )

        self._roi_polygon = _polygon_with_buffer(calibration.points_pixel, ROI_BUFFER_PX)
        self._field_bounds = _bounds_of(calibration.field_corners)
        self._field_diagonal = _diagonal_of(self._field_bounds)
        # Active homography / ROI for the frame currently being processed. Static
        # by default; `detect()` refreshes them per frame when the calibration
        # carries ≥2 keyframes (moving camera).
        self._active_homography = list(calibration.homography)

    def detect(
        self, frame_bgr: np.ndarray, scale: float = 1.0, ts_ms: int = 0
    ) -> list[Detection]:
        """Run the full pipeline on a single processed-resolution frame.

        `scale = source_dim / processed_dim` — the same value `VideoSource`
        emits on `Frame.scale`. The model emits normalized [0,1] coords; we
        denormalize by **source** pixel dims so all downstream code
        (ROI mask, homography, wire payload) sees source-space pixels — the
        coordinate system the calibration polygon + homography matrix live in.
        """
        # Moving camera: refresh ROI polygon + homography for this frame's time
        # from the interpolated keyframes. No-op (stays static) when the
        # calibration has <2 keyframes.
        if len(self.calibration.keyframes) >= 2:
            self._roi_polygon = _polygon_with_buffer(
                self.calibration.points_pixel_at(ts_ms), ROI_BUFFER_PX
            )
            self._active_homography = self.calibration.homography_at(ts_ms)

        processed_h, processed_w = frame_bgr.shape[:2]
        source_h = int(round(processed_h * scale))
        source_w = int(round(processed_w * scale))
        blob = _preprocess(frame_bgr, self.input_size)

        dets, logits = self.session.run(None, {_INPUT_NAME: blob})
        dets = dets[0]      # [Q, 4] cxcywh normalized
        logits = logits[0]  # [Q, C] class logits

        # sigmoid → per-class scores; argmax over class dim → best (cls, score).
        # Clip avoids `exp` overflow at extreme negative logits (sigmoid(-30)
        # is already <1e-13 — the rest is numerically meaningless noise).
        scores_per_cls = 1.0 / (1.0 + np.exp(-np.clip(logits, -30.0, 30.0)))
        best_cls = scores_per_cls.argmax(axis=1)
        best_score = scores_per_cls.max(axis=1)

        keep_mask = best_score >= self.conf_threshold
        if not np.any(keep_mask):
            return []

        dets_k = dets[keep_mask]
        cls_ids = best_cls[keep_mask].astype(int)
        scores_k = best_score[keep_mask]

        # cxcywh normalized → xyxy in source pixels, clipped to bounds.
        cx, cy, bw, bh = dets_k[:, 0], dets_k[:, 1], dets_k[:, 2], dets_k[:, 3]
        x1 = np.clip((cx - bw / 2.0) * source_w, 0, source_w - 1)
        y1 = np.clip((cy - bh / 2.0) * source_h, 0, source_h - 1)
        x2 = np.clip((cx + bw / 2.0) * source_w, 0, source_w - 1)
        y2 = np.clip((cy + bh / 2.0) * source_h, 0, source_h - 1)

        detections: list[Detection] = []
        for i in range(len(dets_k)):
            cls_id = int(cls_ids[i])
            cls_name = self.class_index_map.get(cls_id)
            if cls_name is None:
                # Background / padding class — silently skip.
                continue
            bx1, by1, bx2, by2 = float(x1[i]), float(y1[i]), float(x2[i]), float(y2[i])
            w = max(0.0, bx2 - bx1)
            h = max(0.0, by2 - by1)
            if w < 2 or h < 2:
                continue
            bottom_center = (bx1 + w / 2.0, by2)
            if not self._inside_roi(bottom_center):
                continue
            if not self._scale_prior_ok(bottom_center):
                continue
            detections.append(
                Detection(
                    cls=cls_name,
                    bbox_xywh=(bx1, by1, w, h),
                    conf=float(scores_k[i]),
                )
            )
        return detections

    def sanity_check(self, batch: Iterable[list[Detection]]) -> dict[str, float]:
        """Summary stats over the first N frames — flagged in spec S5 as the
        "are we detecting anything reasonable?" gate after a job starts.
        Caller decides whether to surface a warning to the UI based on
        thresholds (mean_conf < 0.4 OR mean_count < 5)."""
        counts: list[int] = []
        confs: list[float] = []
        for frame_dets in batch:
            counts.append(len(frame_dets))
            confs.extend(det.conf for det in frame_dets)
        return {
            "mean_count": float(np.mean(counts)) if counts else 0.0,
            "mean_conf": float(np.mean(confs)) if confs else 0.0,
        }

    # ─── internal helpers ────────────────────────────────────────────────

    def _inside_roi(self, point: tuple[float, float]) -> bool:
        return _point_in_polygon(point, self._roi_polygon)

    def _scale_prior_ok(self, point: tuple[float, float]) -> bool:
        """Project to field coords; reject if absurdly far outside field."""
        field_pt = _apply_h(self._active_homography, point)
        min_x, min_y, max_x, max_y = self._field_bounds
        margin = self._field_diagonal * FIELD_OUTLIER_MULTIPLIER
        return (
            min_x - margin <= field_pt[0] <= max_x + margin
            and min_y - margin <= field_pt[1] <= max_y + margin
        )


# ─── module-level numeric helpers (pure, no ORT/cv dependence) ─────────────


def _preprocess(image_bgr: np.ndarray, target_size: int) -> np.ndarray:
    """Resize directly to `target_size × target_size`, BGR→RGB, ImageNet
    normalize, NCHW float32. No letterbox — RF-DETR was trained with a
    straight resize."""
    import cv2  # type: ignore[import-not-found]

    resized = cv2.resize(image_bgr, (target_size, target_size), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    chw = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))
    chw = (chw - IMAGENET_MEAN) / IMAGENET_STD
    return np.ascontiguousarray(chw[None, ...])


def _polygon_with_buffer(quad: list[list[float]], buffer_px: float) -> list[tuple[float, float]]:
    """Expand a convex quadrilateral outward by `buffer_px` along the
    centroid → vertex direction. Cheap and good enough for ROI culling —
    not a true Minkowski sum but visually identical for ~50 px buffers."""
    cx = sum(p[0] for p in quad) / 4.0
    cy = sum(p[1] for p in quad) / 4.0
    out: list[tuple[float, float]] = []
    for x, y in quad:
        dx, dy = x - cx, y - cy
        norm = (dx * dx + dy * dy) ** 0.5
        if norm < 1e-6:
            out.append((x, y))
            continue
        factor = (norm + buffer_px) / norm
        out.append((cx + dx * factor, cy + dy * factor))
    return out


def _point_in_polygon(point: tuple[float, float], polygon: list[tuple[float, float]]) -> bool:
    """Ray-casting test. polygon must be closed implicitly (last → first)."""
    if not polygon:
        return True
    x, y = point
    inside = False
    n = len(polygon)
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        intersects = ((yi > y) != (yj > y)) and (
            x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi
        )
        if intersects:
            inside = not inside
        j = i
    return inside


def _bounds_of(corners: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [c[0] for c in corners]
    ys = [c[1] for c in corners]
    return min(xs), min(ys), max(xs), max(ys)


def _diagonal_of(bounds: tuple[float, float, float, float]) -> float:
    min_x, min_y, max_x, max_y = bounds
    return ((max_x - min_x) ** 2 + (max_y - min_y) ** 2) ** 0.5


def _apply_h(h_flat: list[float], pt: tuple[float, float]) -> tuple[float, float]:
    x, y = pt
    denom = h_flat[6] * x + h_flat[7] * y + h_flat[8]
    if abs(denom) < 1e-12:
        return (0.0, 0.0)
    return (
        (h_flat[0] * x + h_flat[1] * y + h_flat[2]) / denom,
        (h_flat[3] * x + h_flat[4] * y + h_flat[5]) / denom,
    )
