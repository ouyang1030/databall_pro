"""Tests for training-loop schedules."""

from __future__ import annotations

import os
import sys

import pytest

# Make the training module importable from the tests directory.
_TRAIN_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "training"))
if _TRAIN_DIR not in sys.path:
    sys.path.insert(0, _TRAIN_DIR)

import train  # noqa: E402


def test_consistency_weight_starts_after_heatmap_warmup():
    target = 0.01

    assert train._consistency_weight_for_epoch(0, target, start_epoch=3, warmup_epochs=5) == 0.0
    assert train._consistency_weight_for_epoch(2, target, start_epoch=3, warmup_epochs=5) == 0.0
    assert train._consistency_weight_for_epoch(3, target, start_epoch=3, warmup_epochs=5) == pytest.approx(0.002)
    assert train._consistency_weight_for_epoch(7, target, start_epoch=3, warmup_epochs=5) == pytest.approx(target)
    assert train._consistency_weight_for_epoch(8, target, start_epoch=3, warmup_epochs=5) == pytest.approx(target)
