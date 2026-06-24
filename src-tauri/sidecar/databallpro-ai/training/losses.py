"""Differentiable losses for pitch-keypoint training.

Two components:

1. `differentiable_soft_argmax` — temperature-scaled spatial softmax over each
   heatmap channel, returning (N, K, 2) sub-pixel coordinates *with gradients*.
   This is the differentiable counterpart of the runtime `_soft_argmax`.

2. `homography_consistency_loss` — for each sample, fits a differentiable
   field→pixel mapping via weighted least-squares DLT from the predicted
   coordinates, reprojects ALL atlas points, and penalises reprojection error.
   This explicitly rewards models whose predicted keypoints yield a *good
   homography* — near-collinear center-circle configurations produce large
   reprojection errors and thus large gradients, which is exactly the signal
   the per-pixel heatmap MSE misses.

Combined with the existing peak-weighted `masked_heatmap_loss` via
`combined_loss`.
"""

from __future__ import annotations

import torch
import torch.nn.functional as F

from keypoints import FIELD_XY, NUM_KEYPOINTS


def differentiable_soft_argmax(
    heatmaps: torch.Tensor, temperature: float = 1.0
) -> torch.Tensor:
    """Spatial softmax → (N, K, 2) predicted pixel coordinates.

    `heatmaps` is (N, K, H, W) logits or probabilities. A temperature < 1 sharpens
    the distribution (peakier); > 1 smooths it.
    """
    N, K, H, W = heatmaps.shape
    flat = heatmaps.reshape(N, K, -1)
    weights = F.softmax(flat / max(temperature, 1e-6), dim=-1)  # (N, K, H*W)

    # Coordinate grids [0, W-1] and [0, H-1]
    device = heatmaps.device
    gy, gx = torch.meshgrid(
        torch.arange(H, device=device, dtype=heatmaps.dtype),
        torch.arange(W, device=device, dtype=heatmaps.dtype),
        indexing="ij",
    )
    coords = torch.stack([gx.reshape(-1), gy.reshape(-1)], dim=-1)  # (H*W, 2)

    # Weighted sum: (N, K, H*W) @ (H*W, 2) → (N, K, 2)
    return torch.einsum("nkp,pd->nkd", weights, coords)


def _dlt_homography(src: torch.Tensor, dst: torch.Tensor) -> torch.Tensor | None:
    """Differentiable DLT homography from ≥4 (src, dst) point pairs.

    src, dst: (M, 2) float tensors. Returns (3, 3) homography or None.
    Uses the normalised DLT (Hartley normalisation) for numerical stability.
    """
    src = src.float()
    dst = dst.float()
    device = src.device
    if device.type == "cuda":
        if hasattr(torch, "amp") and hasattr(torch.amp, "autocast"):
            ctx = torch.amp.autocast("cuda", enabled=False)
        else:
            ctx = torch.cuda.amp.autocast(enabled=False)
        with ctx:
            return _dlt_homography_impl(src.cuda(), dst.cuda())
    else:
        if hasattr(torch, "amp") and hasattr(torch.amp, "autocast"):
            with torch.amp.autocast(device_type=device.type, enabled=False):
                return _dlt_homography_impl(src, dst)
        else:
            return _dlt_homography_impl(src, dst)


def _dlt_homography_impl(src: torch.Tensor, dst: torch.Tensor) -> torch.Tensor | None:
    M = src.shape[0]
    if M < 4:
        return None

    # Hartley normalisation
    def _normalise(pts):
        c = pts.mean(dim=0, keepdim=True)
        # Use safe norm (with 1e-8 epsilon) to prevent NaN gradients if a coordinate is equal to the mean
        d = torch.sqrt((pts - c).pow(2).sum(dim=-1) + 1e-8).mean().clamp_min(1e-6)
        s = 1.4142 / d
        T = torch.eye(3, device=pts.device, dtype=pts.dtype)
        T[0, 0] = s; T[1, 1] = s
        T[0, 2] = -s * c[0, 0]; T[1, 2] = -s * c[0, 1]

        T_inv = torch.eye(3, device=pts.device, dtype=pts.dtype)
        T_inv[0, 0] = 1.0 / s
        T_inv[1, 1] = 1.0 / s
        T_inv[0, 2] = c[0, 0]
        T_inv[1, 2] = c[0, 1]
        return (pts - c) * s, T, T_inv

    src_n, T_src, _ = _normalise(src)
    dst_n, _, T_dst_inv = _normalise(dst)

    zeros = torch.zeros(M, device=src.device, dtype=src.dtype)
    ones = torch.ones(M, device=src.device, dtype=src.dtype)
    x, y = src_n[:, 0], src_n[:, 1]
    u, v = dst_n[:, 0], dst_n[:, 1]

    # Build matrix B (2M, 8) and vector Y (2M, 1)
    row0 = torch.stack([x, y, ones, zeros, zeros, zeros, -u * x, -u * y], dim=-1)
    row1 = torch.stack([zeros, zeros, zeros, x, y, ones, -v * x, -v * y], dim=-1)
    B = torch.stack([row0, row1], dim=1).reshape(-1, 8)
    Y = torch.stack([u, v], dim=1).reshape(-1, 1)

    # Solve via regularized linear system (Ridge Regression)
    BtB = B.T @ B
    BtY = B.T @ Y
    reg = 1e-4 * torch.eye(8, device=src.device, dtype=src.dtype)
    try:
        h_sol = torch.linalg.solve(BtB + reg, BtY).squeeze(-1)
    except Exception:
        return None
        
    # Reconstruct 3x3 homography matrix (h8 = 1.0)
    h = torch.cat([h_sol, torch.tensor([1.0], device=src.device, dtype=src.dtype)])
    h = h.reshape(3, 3)

    # Denormalise analytically using T_dst_inv to avoid solve numerical gradient instability
    H = T_dst_inv @ (h @ T_src)
    
    # Sign-preserving normalization of the homography matrix
    h22 = H[2, 2]
    h22_sign = torch.sign(h22)
    h22_sign = torch.where(h22_sign == 0, torch.ones_like(h22), h22_sign)
    h22_clamp = h22_sign * torch.clamp(h22.abs(), min=1e-9)
    return H / h22_clamp



def homography_consistency_loss(
    pred_coords: torch.Tensor,
    gt_coords: torch.Tensor,
    field_xy: torch.Tensor,
    weight: torch.Tensor,
    hm_w: int,
    hm_h: int,
    src_w: int = 960,
    src_h: int = 540,
    valid_mask: torch.Tensor | None = None,
) -> torch.Tensor:
    """Reprojection loss through a DLT homography fitted from predicted keypoints.

    Args:
        pred_coords: (N, K, 2) predicted pixel coords in heatmap space
        gt_coords:   (N, K, 2) ground-truth pixel coords in heatmap space
        field_xy:    (K, 2) field-metre positions of the atlas
        weight:      (N, K) per-keypoint loss weight
        hm_w, hm_h: heatmap grid dimensions
        src_w, src_h: source image dimensions (for scaling coords)
        valid_mask: optional (N, K) boolean mask for visible in-frame keypoints.
            This must be stricter than `weight`: off-frame keypoints keep
            weight=1 for negative heatmap supervision, but must not enter DLT.

    Returns a scalar loss (mean over the batch). Samples with < 4 valid
    keypoints are skipped (undefined H).
    """
    # SVD/DLT solvers (cuSolver) do not support float16 (Half) under PyTorch AMP on GPU.
    # Cast coordinate/weight tensors to float32 for stable, high-precision geometry computation.
    pred_coords = pred_coords.float()
    gt_coords = gt_coords.float()
    field_xy = field_xy.float()
    weight = weight.float()
    if valid_mask is not None:
        valid_mask = valid_mask.bool()

    N, K, _ = pred_coords.shape
    device = pred_coords.device
    total_loss = torch.tensor(0.0, device=device, dtype=torch.float32)
    count = 0

    device_type = device.type
    if device_type == "cuda":
        if hasattr(torch, "amp") and hasattr(torch.amp, "autocast"):
            ctx = torch.amp.autocast("cuda", enabled=False)
        else:
            ctx = torch.cuda.amp.autocast(enabled=False)
    elif hasattr(torch, "amp") and hasattr(torch.amp, "autocast"):
        ctx = torch.amp.autocast(device_type=device_type, enabled=False)
    else:
        import contextlib
        ctx = contextlib.nullcontext()

    with ctx:
        for n in range(N):
            # Scale heatmap coords → source pixels
            px = (pred_coords[n, :, 0] + 0.5) / hm_w * src_w
            py = (pred_coords[n, :, 1] + 0.5) / hm_h * src_h
            gx = (gt_coords[n, :, 0] + 0.5) / hm_w * src_w
            gy = (gt_coords[n, :, 1] + 0.5) / hm_h * src_h

            # Select valid visible keypoints. Off-frame supervised channels have
            # weight=1 and all-zero targets; their soft-argmax would land near
            # image centre, so they must be excluded from geometry fitting.
            w = weight[n]
            if valid_mask is None:
                valid = w > 0
            else:
                valid = valid_mask[n]
            valid = valid & (gx >= 0) & (gx < src_w) & (gy >= 0) & (gy < src_h)
            idx = valid.nonzero(as_tuple=True)[0]
            if idx.shape[0] < 4:
                continue

            # Fit H from predicted keypoints → field coords
            src_pts = field_xy[idx]                             # (M, 2)
            dst_pts = torch.stack([px[idx], py[idx]], dim=-1)   # (M, 2)
            H = _dlt_homography(src_pts, dst_pts)
            if H is None:
                continue

            # Reproject all valid GT field points through predicted H
            gt_px = torch.stack([gx[idx], gy[idx]], dim=-1)     # (M, 2)
            field_h = torch.cat([src_pts, torch.ones(idx.shape[0], 1, device=device)], dim=-1)
            proj = field_h @ H.T
            # Robust denom with sign-preserving clamp (min=1e-2) to avoid gradient explosion on highly warped/degenerate homographies
            w_coord = proj[:, 2:3]
            w_sign = torch.sign(w_coord)
            w_sign = torch.where(w_sign == 0, torch.ones_like(w_coord), w_sign)
            denom = w_sign * torch.clamp(w_coord.abs(), min=1e-2)
            reproj = proj[:, :2] / denom

            # L2 reprojection error using safe norm (with 1e-8 epsilon) to prevent NaN gradients at zero
            err = torch.sqrt((reproj - gt_px).pow(2).sum(dim=-1) + 1e-8)
            # Robust loss: clamp reprojection error to prevent gradient explosion from degenerate/noisy H on early epochs
            err = torch.clamp(err, max=100.0)
            total_loss = total_loss + err.mean()
            count += 1

    return total_loss / max(count, 1)


def combined_loss(
    pred_logits: torch.Tensor,
    target: torch.Tensor,
    weight: torch.Tensor,
    field_xy: torch.Tensor,
    consistency_weight: float = 0.1,
) -> torch.Tensor:
    """Peak-weighted heatmap loss + homography consistency loss.

    Args:
        pred_logits: (N, K, H, W) raw model output (logits)
        target:      (N, K, H, W) ground-truth heatmaps
        weight:      (N, K) per-keypoint loss weight
        field_xy:    (K, 2) field-metre atlas coordinates
        consistency_weight: λ for the consistency term (0 disables)
    """
    from dataset import masked_heatmap_loss

    hm_loss = masked_heatmap_loss(pred_logits, target, weight)

    if consistency_weight <= 0:
        return hm_loss

    N, K, H, W = target.shape

    # Extract predicted keypoint coords via soft-argmax on raw logits (retains peak gradients)
    pred_coords = differentiable_soft_argmax(pred_logits, temperature=0.1)

    # GT coords from the target heatmaps via exact hard argmax
    with torch.no_grad():
        target_flat = target.reshape(N, K, -1)
        _, target_idx = target_flat.max(dim=-1)
        gt_x = (target_idx % W).float()
        gt_y = torch.div(target_idx, W, rounding_mode="floor").float()
        gt_coords = torch.stack([gt_x, gt_y], dim=-1)

    target_peak = target.amax(dim=(2, 3))
    visible_mask = (weight > 0) & (target_peak > 1e-4)

    cons_loss = homography_consistency_loss(
        pred_coords, gt_coords, field_xy, weight, W, H, valid_mask=visible_mask
    )

    # Scale consistency loss by 1e-3 to match the human-readable scaling of hm_loss (Focal Loss)
    return hm_loss + consistency_weight * cons_loss * 1e-3
