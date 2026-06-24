"""Unit tests for the RF-DETR detector pipeline (Epic 4 Sprint 3).

These tests drive `FootballDetector` with a fake ONNX session so the suite
runs without requiring the 117 MB `best_stg2.onnx` weights or CV2's
optimized resize path. The fake session accepts (class_ids, boxes_xyxy_px,
scores) in convenient pixel-space form and internally produces the raw
(dets cxcywh-normalized, class-logits) tensors the real ONNX export emits.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pytest

from databallpro_ai.detector import (
    CLASS_INDEX_MAP,
    CLASS_NAMES,
    Calibration,
    FootballDetector,
)


# ─── test doubles ────────────────────────────────────────────────────────────


_NUM_CLASS_LOGITS = 6  # matches the real ONNX (4 real classes + 2 padding)
_BG_LOGIT = -100.0     # sigmoid(-100) ≈ 0; used to mute non-target classes


@dataclass
class _FakeIO:
    name: str


class FakeSession:
    """Stand-in for ort.InferenceSession.

    Takes detections in the convenient form (class_ids, boxes_xyxy_px, scores)
    and converts to the raw (dets, logits) tensors the rfdetr ONNX export
    actually produces. `src_w` / `src_h` are the source-frame dims the boxes
    are expressed in — used to normalize cxcywh into [0,1].
    """

    def __init__(
        self,
        class_ids: np.ndarray,        # [1, N] int
        boxes_xyxy_px: np.ndarray,    # [1, N, 4] float
        scores: np.ndarray,           # [1, N] float in [0, 1]
        src_w: int = 1920,
        src_h: int = 1080,
        input_names: tuple[str, ...] = ("input",),
    ) -> None:
        cids = class_ids.reshape(-1).astype(int)
        boxes = boxes_xyxy_px.reshape(-1, 4).astype(np.float32)
        scs = scores.reshape(-1).astype(np.float32)
        n = cids.shape[0]
        n_queries = max(300, n)  # mimic the real model's 300-query head

        dets = np.zeros((1, n_queries, 4), dtype=np.float32)
        if n > 0:
            cx = (boxes[:, 0] + boxes[:, 2]) / 2.0 / src_w
            cy = (boxes[:, 1] + boxes[:, 3]) / 2.0 / src_h
            bw = (boxes[:, 2] - boxes[:, 0]) / src_w
            bh = (boxes[:, 3] - boxes[:, 1]) / src_h
            dets[0, :n, 0] = cx
            dets[0, :n, 1] = cy
            dets[0, :n, 2] = bw
            dets[0, :n, 3] = bh

        # Build logits so sigmoid(logits[i, c]) == scs[i] at the chosen class
        # and ≈ 0 everywhere else. Out-of-range class ids → logit stays at
        # _BG_LOGIT so all classes sigmoid to ≈ 0 → query gets argmax=0 with
        # score ≈ 0 → falls below conf_threshold → effectively unused query.
        logits = np.full((1, n_queries, _NUM_CLASS_LOGITS), _BG_LOGIT, dtype=np.float32)
        for i in range(n):
            cid = int(cids[i])
            if not 0 <= cid < _NUM_CLASS_LOGITS:
                continue  # query stays at BG everywhere
            s = float(np.clip(scs[i], 1e-9, 1.0 - 1e-9))
            logits[0, i, cid] = float(np.log(s / (1.0 - s)))  # inverse sigmoid

        self._inputs = [_FakeIO(name) for name in input_names]
        self.outputs = (dets, logits)
        self.last_feed: dict[str, np.ndarray] | None = None

    def get_inputs(self) -> list[_FakeIO]:
        return self._inputs

    def run(self, _outputs: Any, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        self.last_feed = feed
        return list(self.outputs)


# ─── fixtures ────────────────────────────────────────────────────────────────


def _identity_h() -> list[float]:
    """Row-major 3×3 identity — projects pixel == field 1:1, so ROI/scale
    prior reason in the same coordinate system as the input boxes."""
    return [1, 0, 0, 0, 1, 0, 0, 0, 1]


def _full_frame_calibration(w: int = 1920, h: int = 1080) -> Calibration:
    return Calibration(
        points_pixel=[[0, 0], [w, 0], [w, h], [0, h]],
        homography=_identity_h(),
        inverse_homography=_identity_h(),
        field_corners=[[0, 0], [w, 0], [w, h], [0, h]],
    )


def _tight_roi_calibration() -> Calibration:
    """Field occupies a centered 400×400 square inside a 1920×1080 image —
    used to test ROI rejection of boxes whose bottom-center sits in the
    surrounding "stands" region. Field corners use the same coordinates
    so identity homography keeps the scale-prior test honest."""
    return Calibration(
        points_pixel=[[760, 340], [1160, 340], [1160, 740], [760, 740]],
        homography=_identity_h(),
        inverse_homography=_identity_h(),
        field_corners=[[760, 340], [1160, 340], [1160, 740], [760, 740]],
    )


def _frame() -> np.ndarray:
    """Synthetic source frame — content doesn't matter, only its shape;
    the fake session ignores the image tensor entirely. 1080×1920 matches
    `src_w=1920, src_h=1080` default in FakeSession."""
    return np.zeros((1080, 1920, 3), dtype=np.uint8)


def _detector(session: FakeSession, calibration: Calibration, **kwargs: Any) -> FootballDetector:
    return FootballDetector(session, calibration, **kwargs)


# ─── constructor input-name validation ──────────────────────────────────────


def test_init_rejects_session_without_input_tensor() -> None:
    """Sanity check: an ONNX session whose inputs don't include `input` is
    not the RF-DETR export this detector expects."""
    session = FakeSession(
        class_ids=np.zeros((1, 0), dtype=np.int64),
        boxes_xyxy_px=np.zeros((1, 0, 4), dtype=np.float32),
        scores=np.zeros((1, 0), dtype=np.float32),
        input_names=("images",),  # wrong name → not our model
    )
    with pytest.raises(ValueError, match="RF-DETR"):
        FootballDetector(session, _full_frame_calibration())


# ─── class index → name mapping ─────────────────────────────────────────────


def test_class_index_maps_via_class_index_map() -> None:
    """rfdetr ONNX class indices are 1..4 (matching Roboflow `category_id`,
    NOT alphabetical 0-indexed). Indices 0 and 5 are background/padding and
    must be silently dropped."""
    # 6 queries: 4 real classes (idx 1..4) + 2 background (idx 0, 5).
    labels = np.array([[1, 2, 3, 4, 0, 5]], dtype=np.int64)
    boxes = np.array(
        [
            [
                [100, 100, 200, 200],
                [300, 100, 400, 200],
                [500, 100, 600, 200],
                [700, 100, 800, 200],
                [900, 100, 1000, 200],
                [1100, 100, 1200, 200],
            ]
        ],
        dtype=np.float32,
    )
    scores = np.array([[0.9] * 6], dtype=np.float32)
    detector = _detector(FakeSession(labels, boxes, scores), _full_frame_calibration())

    out = detector.detect(_frame())
    # Only indices 1..4 survive, mapped by CLASS_INDEX_MAP.
    assert [d.cls for d in out] == [CLASS_INDEX_MAP[i] for i in (1, 2, 3, 4)]
    assert list(CLASS_NAMES) == ["ball", "goalkeeper", "player", "referee"]


def test_drops_background_class_id() -> None:
    """Class ids outside CLASS_INDEX_MAP (the bg/padding logits) are dropped."""
    labels = np.array([[0]], dtype=np.int64)  # bg / unused
    boxes = np.array([[[100, 100, 200, 200]]], dtype=np.float32)
    scores = np.array([[0.9]], dtype=np.float32)
    detector = _detector(FakeSession(labels, boxes, scores), _full_frame_calibration())

    assert detector.detect(_frame()) == []


# ─── confidence threshold ────────────────────────────────────────────────────


def test_filters_below_confidence_threshold() -> None:
    labels = np.array([[3, 3]], dtype=np.int64)  # player (cat id 3)
    boxes = np.array(
        [[[100, 100, 200, 200], [300, 100, 400, 200]]],
        dtype=np.float32,
    )
    scores = np.array([[0.80, 0.10]], dtype=np.float32)
    detector = _detector(
        FakeSession(labels, boxes, scores), _full_frame_calibration(), conf_threshold=0.5
    )

    out = detector.detect(_frame())
    assert len(out) == 1
    assert out[0].conf == pytest.approx(0.80, abs=1e-3)


def test_returns_empty_when_all_scores_below_threshold() -> None:
    labels = np.array([[3]], dtype=np.int64)
    boxes = np.array([[[100, 100, 200, 200]]], dtype=np.float32)
    scores = np.array([[0.01]], dtype=np.float32)
    detector = _detector(
        FakeSession(labels, boxes, scores), _full_frame_calibration(), conf_threshold=0.45
    )

    assert detector.detect(_frame()) == []


# ─── ROI mask ───────────────────────────────────────────────────────────────


def test_rejects_box_outside_roi() -> None:
    """Tight 400×400 ROI in the center. A player at the top-left corner
    should be filtered; one inside the ROI should pass."""
    labels = np.array([[3, 3]], dtype=np.int64)
    boxes = np.array(
        [[
            [50, 50, 100, 150],     # bottom-center (75, 150) — outside ROI
            [900, 500, 1000, 700],  # bottom-center (950, 700) — inside ROI
        ]],
        dtype=np.float32,
    )
    scores = np.array([[0.9, 0.9]], dtype=np.float32)
    detector = _detector(FakeSession(labels, boxes, scores), _tight_roi_calibration())

    out = detector.detect(_frame())
    assert len(out) == 1
    x, y, w, h = out[0].bbox_xywh
    assert x == pytest.approx(900, abs=1.0)
    assert (y + h) == pytest.approx(700, abs=1.0)


# ─── scale prior ────────────────────────────────────────────────────────────


def test_rejects_box_via_scale_prior() -> None:
    """Place the calibrated field at the origin (100×100 box from (0,0) to
    (100,100)). A detection bottom-center at (10_000, 10_000) projects far
    outside `field_diagonal × 1.5`, so it must be dropped.

    Field is 100×100 so diagonal ≈ 141 and the rejection margin ≈ 212.
    The detection sits ~10000 away → safely outside.

    Source frame is bumped to 20000×20000 so the normalized cxcywh round-trips
    cleanly without getting clipped to a tiny frame's bounds."""
    field_w = 100
    field_h = 100
    calib = Calibration(
        points_pixel=[[0, 0], [field_w, 0], [field_w, field_h], [0, field_h]],
        homography=_identity_h(),
        inverse_homography=_identity_h(),
        field_corners=[[0, 0], [field_w, 0], [field_w, field_h], [0, field_h]],
    )
    labels = np.array([[3]], dtype=np.int64)
    boxes = np.array([[[9900, 9900, 10000, 10000]]], dtype=np.float32)
    scores = np.array([[0.9]], dtype=np.float32)
    session = FakeSession(labels, boxes, scores, src_w=20000, src_h=20000)
    big_frame = np.zeros((20000, 20000, 3), dtype=np.uint8)
    detector = _detector(session, calib)

    assert detector.detect(big_frame) == []


# ─── box hygiene ────────────────────────────────────────────────────────────


def test_drops_tiny_boxes() -> None:
    """Boxes smaller than 2×2 are unusable downstream — drop them."""
    labels = np.array([[3]], dtype=np.int64)
    boxes = np.array([[[500, 500, 500.5, 500.5]]], dtype=np.float32)  # 0.5×0.5
    scores = np.array([[0.9]], dtype=np.float32)
    detector = _detector(FakeSession(labels, boxes, scores), _full_frame_calibration())

    assert detector.detect(_frame()) == []


def test_clips_boxes_to_frame_bounds() -> None:
    """RF-DETR can emit boxes whose normalized centers + sizes overhang the
    [0,1] range. detect() must clip the denormalized xyxy to frame bounds —
    otherwise downstream renderers crash on negative / OOB coords."""
    labels = np.array([[3]], dtype=np.int64)
    # Box overhanging top-left and bottom-right edges of a 1920×1080 frame.
    boxes = np.array([[[-20, -10, 1925, 1085]]], dtype=np.float32)
    scores = np.array([[0.9]], dtype=np.float32)
    detector = _detector(FakeSession(labels, boxes, scores), _full_frame_calibration())

    out = detector.detect(_frame())
    assert len(out) == 1
    x, y, w, h = out[0].bbox_xywh
    assert x >= 0
    assert y >= 0
    assert x + w <= 1919  # clipped to source_w - 1
    assert y + h <= 1079


# ─── feed shape contract ────────────────────────────────────────────────────


def test_detect_feeds_single_input_tensor() -> None:
    """rfdetr ≥ 1.7 ONNX exports take a single `input` tensor; the legacy
    `(images, orig_target_sizes)` two-input contract is gone. Verify the
    fed tensor matches the model's expected NCHW shape + dtype."""
    labels = np.array([[3]], dtype=np.int64)
    boxes = np.array([[[100, 100, 200, 200]]], dtype=np.float32)
    scores = np.array([[0.9]], dtype=np.float32)
    session = FakeSession(labels, boxes, scores)
    detector = _detector(session, _full_frame_calibration())

    detector.detect(_frame())
    assert session.last_feed is not None
    assert set(session.last_feed.keys()) == {"input"}

    images = session.last_feed["input"]
    assert images.shape == (1, 3, detector.input_size, detector.input_size)
    assert images.dtype == np.float32


# ─── sanity_check aggregation ───────────────────────────────────────────────


def test_sanity_check_aggregates_counts_and_confidence() -> None:
    """Spec S5: caller compares mean_count / mean_conf against thresholds
    to surface a UI warning. Verify the arithmetic."""
    detector = _detector(
        FakeSession(
            np.zeros((1, 0), dtype=np.int64),
            np.zeros((1, 0, 4), dtype=np.float32),
            np.zeros((1, 0), dtype=np.float32),
        ),
        _full_frame_calibration(),
    )
    from databallpro_ai.detector import Detection

    batch = [
        [Detection("player", (0, 0, 10, 10), 0.8), Detection("ball", (0, 0, 5, 5), 0.6)],
        [Detection("player", (0, 0, 10, 10), 0.4)],
        [],
    ]
    report = detector.sanity_check(batch)
    assert report["mean_count"] == pytest.approx((2 + 1 + 0) / 3)
    assert report["mean_conf"] == pytest.approx((0.8 + 0.6 + 0.4) / 3)


def test_sanity_check_handles_empty_batch() -> None:
    detector = _detector(
        FakeSession(
            np.zeros((1, 0), dtype=np.int64),
            np.zeros((1, 0, 4), dtype=np.float32),
            np.zeros((1, 0), dtype=np.float32),
        ),
        _full_frame_calibration(),
    )
    report = detector.sanity_check([])
    assert report == {"mean_count": 0.0, "mean_conf": 0.0}
