"""Datasets + heatmap rendering for pitch-keypoint training.

Two datasets share one output format — `(image[3,540,960], target[41,135,240],
weight[41])`:

  * `ManifestDataset` — real frames from a JSONL manifest (built by
    `prepare_soccernet.py`). Each record: {image, keypoints:[[x,y,w],…41]} in
    *source* pixels; w is the per-keypoint loss weight.
  * `SyntheticPitchDataset` — procedurally rendered pitches under random
    homographies. No data needed; good for smoke-testing the whole pipeline on
    the GPU box and for a weak pre-train. All 41 keypoints are supervised.
"""

from __future__ import annotations

import json
import random

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import Dataset

from keypoints import FIFA_CORNERS, FIELD_XY, FLIP_PAIRS, NUM_KEYPOINTS

INPUT_W, INPUT_H = 960, 540
HM_W, HM_H = 240, 135          # stride-4 heatmaps
GAUSS_SIGMA = 2.0              # heatmap peak σ, in heatmap cells

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(3, 1, 1)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(3, 1, 1)


def preprocess_image(frame_bgr: np.ndarray) -> torch.Tensor:
    """BGR uint8 (any size) → normalized CHW float tensor at the model input."""
    resized = cv2.resize(frame_bgr, (INPUT_W, INPUT_H), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    chw = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))
    chw = (chw - IMAGENET_MEAN) / IMAGENET_STD
    return torch.from_numpy(np.ascontiguousarray(chw))


def _render_targets(kp_src_xy: np.ndarray, weight: np.ndarray, src_w: int, src_h: int):
    """kp in *source* pixels → (target[K,135,240], weight[K]).

    A constructible keypoint (weight>0) that lands inside the frame gets a
    Gaussian; one that projects outside keeps weight (target stays zero →
    teaches absence). weight==0 channels are left for the loss to ignore.
    """
    target = np.zeros((NUM_KEYPOINTS, HM_H, HM_W), dtype=np.float32)
    out_w = weight.astype(np.float32).copy()
    ys, xs = np.mgrid[0:HM_H, 0:HM_W]
    for k in range(NUM_KEYPOINTS):
        if out_w[k] <= 0:
            continue
        sx, sy = kp_src_xy[k]
        if not (0 <= sx < src_w and 0 <= sy < src_h):
            continue  # constructible but off-frame → target stays zero
        cx = sx / src_w * HM_W
        cy = sy / src_h * HM_H
        target[k] = np.exp(-((xs - cx) ** 2 + (ys - cy) ** 2) / (2.0 * GAUSS_SIGMA ** 2))
    return target, out_w


class ManifestDataset(Dataset):
    def __init__(
        self,
        manifest_path: str,
        augment: bool = True,
        crop_prob: float | None = None,
        flip_prob: float | None = None,
    ) -> None:
        self.records = [json.loads(l) for l in open(manifest_path) if l.strip()]
        self.augment = augment
        self.crop_prob = CROP_AUG_PROB if crop_prob is None else crop_prob
        self.flip_prob = FLIP_AUG_PROB if flip_prob is None else flip_prob

    def __len__(self) -> int:
        return len(self.records)

    def __getitem__(self, idx: int):
        rec = self.records[idx]
        img = cv2.imread(rec["image"])
        if img is None:
            raise FileNotFoundError(rec["image"])
        h, w = img.shape[:2]
        kp = np.asarray(rec["keypoints"], dtype=np.float64)  # [41,3] x,y,weight
        if kp.shape[0] != NUM_KEYPOINTS:
            raise ValueError(
                f"Manifest has {kp.shape[0]} keypoints, expected {NUM_KEYPOINTS}. "
                f"Regenerate manifests with the updated keypoints.py (41-channel atlas)."
            )
        xy, weight = kp[:, :2].copy(), kp[:, 2].copy()
        if self.augment:
            img, xy, weight = _augment(img, xy, weight, self.crop_prob, self.flip_prob)
            h, w = img.shape[:2]
        target, weight = _render_targets(xy, weight, w, h)
        return preprocess_image(img), torch.from_numpy(target), torch.from_numpy(weight.astype(np.float32))


GEOM_AUG_PROB = 0.5        # how often to apply a random perspective warp
GEOM_AUG_JITTER = 0.12     # max corner displacement (was 0.08; wider for viewpoint diversity)
CROP_AUG_PROB = 0.3        # random zoom/crop simulating center-circle / penalty-box views
CROP_AUG_SCALE = (0.4, 0.8)  # crop to 40-80% of original
FLIP_AUG_PROB = 0.5        # horizontal flip (with left↔right keypoint ID swap)
NOISE_AUG_PROB = 0.3       # additive Gaussian noise
JPEG_AUG_PROB = 0.4        # JPEG compression artefact simulation


def _augment(
    img: np.ndarray,
    xy: np.ndarray,
    weight: np.ndarray,
    crop_prob: float = CROP_AUG_PROB,
    flip_prob: float = FLIP_AUG_PROB,
):
    """Photometric + geometric + crop + flip + noise augmentations.

    - Photometric pipeline handles cross-stadium appearance variation.
    - Perspective warp covers viewpoint diversity.
    - Random crop simulates zoomed center-circle / penalty-box views.
    - Horizontal flip (with keypoint identity swap via FLIP_PAIRS) doubles data.
    - Gaussian noise + JPEG compression harden against broadcast compression.
    """
    img = _photometric(img)
    if random.random() < GEOM_AUG_PROB:
        img, xy = _perspective_warp(img, xy)
    if random.random() < crop_prob:
        img, xy = _random_crop(img, xy)
    if random.random() < flip_prob:
        img, xy, weight = _horizontal_flip(img, xy, weight)
    if random.random() < NOISE_AUG_PROB:
        img = _gaussian_noise(img)
    if random.random() < JPEG_AUG_PROB:
        img = _jpeg_compress(img)
    return img, xy, weight


def _photometric(img: np.ndarray) -> np.ndarray:
    """Brightness + contrast + saturation + hue jitter (covers stadium/lighting
    variation). Each applied independently with high probability."""
    f = img.astype(np.float32)
    if random.random() < 0.8:                       # brightness
        f *= 0.6 + random.random() * 0.8            # ×[0.6, 1.4]
    if random.random() < 0.7:                        # contrast around mid-grey
        c = 0.7 + random.random() * 0.6             # ×[0.7, 1.3]
        f = (f - 128.0) * c + 128.0
    img = np.clip(f, 0, 255).astype(np.uint8)
    if random.random() < 0.7:                        # saturation + hue (grass tone)
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[..., 1] *= 0.6 + random.random() * 0.8  # saturation ×[0.6, 1.4]
        hsv[..., 0] = (hsv[..., 0] + random.randint(-10, 10)) % 180
        hsv[..., 1] = np.clip(hsv[..., 1], 0, 255)
        img = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    return img


def _perspective_warp(img: np.ndarray, xy: np.ndarray):
    """Apply a random perspective homography to image + keypoints together."""
    h, w = img.shape[:2]
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    jx, jy = GEOM_AUG_JITTER * w, GEOM_AUG_JITTER * h
    dst = (src + np.random.uniform(-1, 1, src.shape) * [jx, jy]).astype(np.float32)
    m = cv2.getPerspectiveTransform(src, dst)
    img = cv2.warpPerspective(img, m, (w, h), borderMode=cv2.BORDER_REPLICATE)
    pts = np.hstack([xy, np.ones((xy.shape[0], 1))]) @ m.T
    denom = pts[:, 2:3]
    denom[np.abs(denom) < 1e-9] = 1e-9
    return img, pts[:, :2] / denom


def _random_crop(img: np.ndarray, xy: np.ndarray):
    """Random sub-region crop + resize back, simulating a zoomed camera.
    Keypoints outside the crop keep their weight — _render_targets will see them
    as off-frame and make their target zero (teaches absence)."""
    h, w = img.shape[:2]
    scale = random.uniform(*CROP_AUG_SCALE)
    crop_w, crop_h = int(w * scale), int(h * scale)
    x0 = random.randint(0, w - crop_w)
    y0 = random.randint(0, h - crop_h)
    img = img[y0:y0 + crop_h, x0:x0 + crop_w]
    xy = xy.copy()
    xy[:, 0] -= x0
    xy[:, 1] -= y0
    # Resize back to original size and scale keypoints
    img = cv2.resize(img, (w, h), interpolation=cv2.INTER_LINEAR)
    xy[:, 0] = xy[:, 0] / crop_w * w
    xy[:, 1] = xy[:, 1] / crop_h * h
    return img, xy


def _horizontal_flip(img: np.ndarray, xy: np.ndarray, weight: np.ndarray):
    """Horizontal flip with left↔right keypoint identity swap.
    Uses FLIP_PAIRS to correctly reassign channel identities."""
    h, w = img.shape[:2]
    img = img[:, ::-1].copy()
    xy = xy.copy()
    weight = weight.copy()
    xy[:, 0] = w - 1 - xy[:, 0]
    # Swap left↔right channel identities
    for i, j in FLIP_PAIRS:
        xy[[i, j]] = xy[[j, i]]
        weight[[i, j]] = weight[[j, i]]
    return img, xy, weight


def _gaussian_noise(img: np.ndarray) -> np.ndarray:
    """Additive Gaussian noise simulating sensor / broadcast noise."""
    sigma = random.uniform(3, 12)
    noise = np.random.normal(0, sigma, img.shape).astype(np.float32)
    return np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)


def _jpeg_compress(img: np.ndarray) -> np.ndarray:
    """Encode/decode through JPEG at random quality to simulate compression."""
    quality = random.randint(40, 85)
    _, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    return cv2.imdecode(enc, cv2.IMREAD_COLOR)


class SyntheticPitchDataset(Dataset):
    """Random-homography rendered pitches. `length` is virtual (sampled fresh)."""

    def __init__(self, length: int = 2000, src_w: int = 1280, src_h: int = 720, seed: int = 0) -> None:
        self.length = length
        self.src_w, self.src_h = src_w, src_h
        self.rng = np.random.default_rng(seed)
        # Model template points (metres) for rendering lines — a coarse pitch.
        self._lines = _pitch_line_points()

    def __len__(self) -> int:
        return self.length

    def __getitem__(self, idx: int):
        w, h = self.src_w, self.src_h
        h_inv = self._random_homography(w, h)
        img = self._render(h_inv, w, h)
        kp = _project(h_inv, FIELD_XY)
        weight = np.ones((NUM_KEYPOINTS,), dtype=np.float64)
        target, weight = _render_targets(kp, weight, w, h)
        return preprocess_image(img), torch.from_numpy(target), torch.from_numpy(weight.astype(np.float32))

    def _random_homography(self, w: int, h: int) -> np.ndarray:
        # Perspective trapezoid: top edge narrower than bottom, with jitter.
        rng = self.rng
        margin = 0.25
        topw = rng.uniform(0.2, 0.7)
        botw = rng.uniform(max(topw + 0.1, 0.6), 1.4)
        cx = rng.uniform(0.35, 0.65) * w
        top_y = rng.uniform(-0.1, 0.25) * h
        bot_y = rng.uniform(0.75, 1.15) * h
        quad = np.array([
            [cx - topw / 2 * w, top_y],
            [cx + topw / 2 * w, top_y],
            [cx + botw / 2 * w, bot_y],
            [cx - botw / 2 * w, bot_y],
        ], dtype=np.float32)
        quad += rng.uniform(-0.03, 0.03, quad.shape).astype(np.float32) * w
        return cv2.getPerspectiveTransform(FIFA_CORNERS.astype(np.float32), quad)

    def _render(self, h_inv: np.ndarray, w: int, h: int) -> np.ndarray:
        img = np.full((h, w, 3), (40, 110, 40), dtype=np.uint8)
        img = (img.astype(np.int16) + self.rng.integers(-12, 12, img.shape)).clip(0, 255).astype(np.uint8)
        pts = _project(h_inv, self._lines).astype(np.int32)
        for x, y in pts:
            if 0 <= x < w and 0 <= y < h:
                cv2.circle(img, (int(x), int(y)), 1, (235, 235, 235), 2)
        # a few fake players so the net doesn't overfit to clean grass
        for _ in range(self.rng.integers(8, 20)):
            px, py = self.rng.integers(0, w), self.rng.integers(int(h * 0.2), h)
            cv2.rectangle(img, (px, py - 22), (px + 9, py), tuple(int(c) for c in self.rng.integers(0, 255, 3)), -1)
        return img


# ─── geometry helpers ────────────────────────────────────────────────────────
def _project(h_inv: np.ndarray, pts: np.ndarray) -> np.ndarray:
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ np.asarray(h_inv).T
    return proj[:, :2] / proj[:, 2:3]


def _pitch_line_points(spacing: float = 1.0) -> np.ndarray:
    """Dense points (metres) along the standard markings — for rendering only."""
    L, W = 105.0, 68.0
    pts: list[tuple[float, float]] = []

    def line(x1, y1, x2, y2):
        n = max(2, int(round(np.hypot(x2 - x1, y2 - y1) / spacing)))
        for i in range(n + 1):
            t = i / n
            pts.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))

    def arc(cx, cy, r, a0, a1):
        n = max(2, int(round(abs(a1 - a0) * r / spacing)))
        for i in range(n + 1):
            a = a0 + (a1 - a0) * i / n
            pts.append((cx + r * np.cos(a), cy + r * np.sin(a)))

    line(0, 0, L, 0); line(L, 0, L, W); line(L, W, 0, W); line(0, W, 0, 0)
    line(L / 2, 0, L / 2, W)
    for sx, sgn in ((0.0, 1.0), (L, -1.0)):
        line(sx, W / 2 - 20.16, sx + sgn * 16.5, W / 2 - 20.16)
        line(sx + sgn * 16.5, W / 2 - 20.16, sx + sgn * 16.5, W / 2 + 20.16)
        line(sx + sgn * 16.5, W / 2 + 20.16, sx, W / 2 + 20.16)
        line(sx, W / 2 - 9.16, sx + sgn * 5.5, W / 2 - 9.16)
        line(sx + sgn * 5.5, W / 2 - 9.16, sx + sgn * 5.5, W / 2 + 9.16)
        line(sx + sgn * 5.5, W / 2 + 9.16, sx, W / 2 + 9.16)
    arc(L / 2, W / 2, 9.15, 0, 2 * np.pi)
    half = float(np.arccos((16.5 - 11.0) / 9.15))
    arc(11.0, W / 2, 9.15, -half, half)
    arc(L - 11.0, W / 2, 9.15, np.pi - half, np.pi + half)
    return np.asarray(pts, dtype=np.float64)


def masked_heatmap_loss(pred_logits: torch.Tensor, target: torch.Tensor, weight: torch.Tensor) -> torch.Tensor:
    """Standard CenterNet Focal Loss for heatmap regression using stable logits."""
    bce = F.binary_cross_entropy_with_logits(pred_logits, target, reduction="none")
    pred_prob = torch.sigmoid(pred_logits)

    w = weight[:, :, None, None].to(dtype=pred_logits.dtype)

    pos_loss = bce * torch.pow(1.0 - pred_prob, 2.0) * target
    neg_loss = bce * torch.pow(pred_prob, 2.0) * torch.pow(1.0 - target, 4.0)

    loss = (pos_loss + neg_loss) * w

    visible = (target.amax(dim=(2, 3)) > 1e-4) & (weight > 0)
    num_pos = visible.sum().clamp_min(1.0)

    # Scale by 1e-3 to bring the printed loss value to a clean human-readable range (~1.0 to 10.0)
    return (loss.sum() / num_pos) * 1e-3
