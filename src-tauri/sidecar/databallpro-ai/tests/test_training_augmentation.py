"""Tests for the v2 training augmentations and atlas expansion."""

from __future__ import annotations

import os
import sys

import numpy as np
import pytest

# Make the training module importable from the tests directory.
_TRAIN_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "training"))
if _TRAIN_DIR not in sys.path:
    sys.path.insert(0, _TRAIN_DIR)

import keypoints as kp  # noqa: E402
import dataset  # noqa: E402


def test_flip_pairs_symmetric_and_covers_left_right():
    """FLIP_PAIRS must be symmetric: each pair (i, j) has i < j, no index
    appears twice, and every left-prefixed keypoint is paired with its right."""
    seen = set()
    for i, j in kp.FLIP_PAIRS:
        assert i < j, f"FLIP_PAIRS should have i < j, got ({i}, {j})"
        assert i not in seen, f"index {i} appears in multiple pairs"
        assert j not in seen, f"index {j} appears in multiple pairs"
        seen.add(i)
        seen.add(j)
        # The paired keypoints must be the left↔right mirror of each other
        name_i, xi, yi = kp.PITCH_KEYPOINTS[i]
        name_j, xj, yj = kp.PITCH_KEYPOINTS[j]
        # Under horizontal flip (x → L-x), their field positions must match
        assert abs((kp.L - xi) - xj) < 0.01, f"{name_i} x-flip mismatch with {name_j}"
        assert abs(yi - yj) < 0.01, f"{name_i} y mismatch with {name_j}"


def test_flip_pairs_covers_all_asymmetric_keypoints():
    """Every keypoint whose name contains '-l' or '-r' must be in FLIP_PAIRS."""
    paired = set()
    for i, j in kp.FLIP_PAIRS:
        paired.add(i)
        paired.add(j)

    for k, (name, _x, _y) in enumerate(kp.PITCH_KEYPOINTS):
        # Self-symmetric keypoints should NOT be in any pair
        if name in ("center-spot", "halfway-top", "halfway-bot",
                     "center-circle-top", "center-circle-bot"):
            assert k not in paired, f"self-symmetric {name} should not be in FLIP_PAIRS"
        # Left/right asymmetric keypoints must be paired
        if "-l-" in name or name.endswith("-l"):
            assert k in paired, f"left keypoint {name} should be in FLIP_PAIRS"


def test_atlas_matches_frontend_count():
    """The training atlas must have exactly 41 keypoints (matching the frontend)."""
    assert kp.NUM_KEYPOINTS == 41


def test_field_xy_shape():
    """FIELD_XY must be (41, 2)."""
    assert kp.FIELD_XY.shape == (41, 2)


def test_old_35_to_new_41_remap():
    """The backwards-compat remap in auto_calibrate_tvcalib must map old channels
    to the correct new indices."""
    from databallpro_ai.auto_calibrate_tvcalib import (
        NUM_KEYPOINTS,
        _OLD_35_TO_NEW_41,
        _remap_35_to_41,
    )
    assert NUM_KEYPOINTS == 41
    assert len(_OLD_35_TO_NEW_41) == 35

    # Build a 35-channel heatmap where channel k has value k+1
    hm = np.zeros((35, 10, 10), dtype=np.float32)
    for k in range(35):
        hm[k] = float(k + 1)

    out = _remap_35_to_41(hm)
    assert out.shape == (41, 10, 10)
    # New channels should be zero-filled
    for new_ch in (6, 7, 8, 9, 15, 16, 17, 18):
        assert out[new_ch].max() == 0.0, f"new channel {new_ch} should be zero"
    # Old corners should map to the same indices
    for old_ch in range(6):  # corners + halfway
        new_ch = _OLD_35_TO_NEW_41[old_ch]
        if new_ch >= 0:
            assert out[new_ch, 0, 0] == float(old_ch + 1)
    # Dropped channels (goalline midpoints at old indices 6, 7) → -1
    assert _OLD_35_TO_NEW_41[6] == -1
    assert _OLD_35_TO_NEW_41[7] == -1


def test_runtime_atlas_matches_training():
    """The runtime and training atlases must have the same keypoint names and order."""
    from databallpro_ai.auto_calibrate_tvcalib import PITCH_KEYPOINTS as RT
    assert tuple(n for n, *_ in RT) == kp.KP_NAMES, "atlas names drifted!"
    assert len(RT) == kp.NUM_KEYPOINTS


def test_manifest_dataset_accepts_augmentation_prob_controls(tmp_path):
    manifest = tmp_path / "empty.jsonl"
    manifest.write_text("")

    ds = dataset.ManifestDataset(
        str(manifest),
        augment=True,
        crop_prob=0.0,
        flip_prob=0.0,
    )

    assert ds.crop_prob == 0.0
    assert ds.flip_prob == 0.0
