"""Tests for ONNX spatial export gate."""

from __future__ import annotations

import os
import sys

import numpy as np
import torch

_TRAIN_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "training"))
if _TRAIN_DIR not in sys.path:
    sys.path.insert(0, _TRAIN_DIR)

import verify_onnx_spatial as vos  # noqa: E402
from keypoints import NUM_KEYPOINTS  # noqa: E402


class _Input:
    name = "input"


class _ZeroSession:
    def get_inputs(self):
        return [_Input()]

    def run(self, _outputs, _feed):
        return [np.zeros((1, NUM_KEYPOINTS, 135, 240), dtype=np.float32)]


class _ZeroModel(torch.nn.Module):
    def forward(self, x):
        return torch.full(
            (x.shape[0], NUM_KEYPOINTS, 135, 240),
            -20.0,
            dtype=x.dtype,
            device=x.device,
        )


def test_spatial_gate_rejects_all_off_model_even_when_export_is_faithful():
    frame = np.zeros((540, 960, 3), dtype=np.uint8)
    keypoints = [[0.0, 0.0, 0.0] for _ in range(NUM_KEYPOINTS)]
    keypoints[0] = [100.0, 100.0, 1.0]
    keypoints[1] = [860.0, 100.0, 1.0]
    keypoints[2] = [860.0, 440.0, 1.0]
    keypoints[3] = [100.0, 440.0, 1.0]

    _rows, ok, lines = vos.evaluate(
        _ZeroModel().eval(),
        _ZeroSession(),
        [{"frame": frame, "keypoints": keypoints}],
    )

    assert not ok
    assert any("too few confident keypoints" in line for line in lines)
