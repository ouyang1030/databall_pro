"""Tests for loss functions in losses.py."""

from __future__ import annotations

import os
import sys
import torch
import pytest

# Make the training module importable from the tests directory.
_TRAIN_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "training"))
if _TRAIN_DIR not in sys.path:
    sys.path.insert(0, _TRAIN_DIR)

import losses
import dataset
from keypoints import FIELD_XY, NUM_KEYPOINTS


def test_differentiable_soft_argmax():
    # Shape: (N, K, H, W)
    N, K, H, W = 2, NUM_KEYPOINTS, 135, 240
    heatmaps = torch.zeros((N, K, H, W), dtype=torch.float32)
    
    # Place a peak in the first channel of first sample
    heatmaps[0, 0, 50, 100] = 10.0
    
    coords = losses.differentiable_soft_argmax(heatmaps, temperature=0.1)
    
    # The coordinate should be close to (100, 50)
    assert coords.shape == (N, K, 2)
    assert abs(coords[0, 0, 0].item() - 100.0) < 0.5
    assert abs(coords[0, 0, 1].item() - 50.0) < 0.5


def test_homography_consistency_loss_perfect_fit():
    # Define a clean, projectively consistent layout of 4 points
    # Field coordinates in meters
    field_pts = torch.tensor([
        [0.0, 0.0],
        [100.0, 0.0],
        [0.0, 50.0],
        [100.0, 50.0]
    ], dtype=torch.float32)
    
    # Source image pixels (960x540)
    # Simple scale x_pixel = 8 * x_field, y_pixel = 8 * y_field
    src_w, src_h = 960, 540
    hm_w, hm_h = 240, 135
    
    # Map back to heatmap coordinates: x_hm = x_pixel / src_w * hm_w - 0.5
    # For (0,0): (-0.5, -0.5)
    # For (800,0): (199.5, -0.5)
    # For (0,400): (-0.5, 99.5)
    # For (800,400): (199.5, 99.5)
    
    # Let's shift everything by some offset so they are strictly positive and in-bounds
    # Say, field coords are shifted so pixels are centered
    # x_pixel = 8 * x_field + 80
    # y_pixel = 8 * y_field + 70
    # For (0,0) field: px = 80, py = 70 => x_hm = 80/4 - 0.5 = 19.5, y_hm = 70/4 - 0.5 = 17.0
    # For (100,0) field: px = 880, py = 70 => x_hm = 880/4 - 0.5 = 219.5, y_hm = 17.0
    # For (0,50) field: px = 80, py = 470 => x_hm = 19.5, y_hm = 470/4 - 0.5 = 117.0
    # For (100,50) field: px = 880, py = 470 => x_hm = 219.5, y_hm = 117.0
    
    # We will define our coordinates
    coords = torch.tensor([[
        [19.5, 17.0],
        [219.5, 17.0],
        [19.5, 117.0],
        [219.5, 117.0]
    ]], dtype=torch.float32) # (1, 4, 2)
    
    # Expand field_pts to match the full atlas size (K points)
    # We'll just create a dummy atlas where the first 4 points are the ones we test
    full_field_xy = torch.zeros((NUM_KEYPOINTS, 2), dtype=torch.float32)
    full_field_xy[:4] = field_pts
    
    # Expand coordinates and weight
    full_pred_coords = torch.zeros((1, NUM_KEYPOINTS, 2), dtype=torch.float32)
    full_pred_coords[0, :4] = coords
    
    # The GT coordinates are identical
    full_gt_coords = full_pred_coords.clone()
    
    # Weights: only the first 4 points are valid
    weight = torch.zeros((1, NUM_KEYPOINTS), dtype=torch.float32)
    weight[0, :4] = 1.0
    
    # Compute consistency loss with correct dimensions
    loss = losses.homography_consistency_loss(
        full_pred_coords, full_gt_coords, full_field_xy, weight,
        hm_w=hm_w, hm_h=hm_h, src_w=src_w, src_h=src_h
    )
    
    # Perfect fit should have zero (or extremely small) loss
    assert loss.item() < 0.05


def test_homography_consistency_loss_ignores_off_frame_negative_channels():
    src_w, src_h = 960, 540
    hm_w, hm_h = 240, 135
    field_xy = torch.from_numpy(FIELD_XY.astype("float32"))

    # First four atlas points are the pitch corners. Map them through a simple
    # in-frame affine transform; all other channels are supervised as absent
    # heatmap negatives but must not enter DLT.
    full_pred_coords = torch.zeros((1, NUM_KEYPOINTS, 2), dtype=torch.float32)
    full_gt_coords = torch.zeros((1, NUM_KEYPOINTS, 2), dtype=torch.float32)
    for k in range(4):
        fx, fy = field_xy[k].tolist()
        px = 60.0 + fx * 8.0
        py = 40.0 + fy * 6.0
        coord = torch.tensor([px / src_w * hm_w - 0.5, py / src_h * hm_h - 0.5])
        full_pred_coords[0, k] = coord
        full_gt_coords[0, k] = coord

    weight = torch.ones((1, NUM_KEYPOINTS), dtype=torch.float32)
    visible_mask = torch.zeros((1, NUM_KEYPOINTS), dtype=torch.bool)
    visible_mask[0, :4] = True

    loss = losses.homography_consistency_loss(
        full_pred_coords,
        full_gt_coords,
        field_xy,
        weight,
        hm_w=hm_w,
        hm_h=hm_h,
        src_w=src_w,
        src_h=src_h,
        valid_mask=visible_mask,
    )

    assert loss.item() < 0.05


def test_masked_heatmap_loss_penalizes_missing_visible_peak():
    target = torch.zeros((1, 1, 16, 16), dtype=torch.float32)
    target[0, 0, 8, 9] = 1.0
    weight = torch.ones((1, 1), dtype=torch.float32)

    all_off_logits = torch.full_like(target, -10.0)
    peak_logits = torch.full_like(target, -10.0)
    peak_logits[0, 0, 8, 9] = 10.0

    all_off_loss = dataset.masked_heatmap_loss(all_off_logits, target, weight)
    peak_loss = dataset.masked_heatmap_loss(peak_logits, target, weight)

    assert peak_loss.item() < all_off_loss.item() * 0.01


def test_masked_heatmap_loss_keeps_off_frame_false_positive_pressure():
    target = torch.zeros((1, 1, 16, 16), dtype=torch.float32)
    weight = torch.ones((1, 1), dtype=torch.float32)

    quiet_logits = torch.full_like(target, -10.0)
    false_positive_logits = torch.full_like(target, -10.0)
    false_positive_logits[0, 0, 4, 5] = 10.0

    quiet_loss = dataset.masked_heatmap_loss(quiet_logits, target, weight)
    false_positive_loss = dataset.masked_heatmap_loss(false_positive_logits, target, weight)

    assert false_positive_loss.item() > quiet_loss.item() + 0.005


def test_combined_loss_execution():
    N, K, H, W = 2, NUM_KEYPOINTS, 135, 240
    
    pred_logits = torch.randn((N, K, H, W), dtype=torch.float32, requires_grad=True)
    target = torch.zeros((N, K, H, W), dtype=torch.float32)
    for n in range(N):
        for k in range(K):
            target[n, k, 60, 120] = 1.0
            
    weight = torch.ones((N, K), dtype=torch.float32)
    field_xy = torch.from_numpy(FIELD_XY.astype("float32"))
    
    loss = losses.combined_loss(
        pred_logits, target, weight, field_xy, consistency_weight=0.1
    )
    
    assert loss.item() > 0
    loss.backward()
    assert pred_logits.grad is not None
