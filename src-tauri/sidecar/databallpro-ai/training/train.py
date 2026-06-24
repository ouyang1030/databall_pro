"""Train the pitch-keypoint heatmap model.

Examples (Windows, from this `training/` dir):

    # 0) smoke test the whole pipeline on synthetic data (no dataset needed)
    python train.py --synthetic --steps 50 --batch 4 --out runs/smoke

    # 1) real training from a SoccerNet manifest, optionally warm-started on
    #    a synthetic pre-train
    python train.py --manifest data/train.jsonl --val data/val.jsonl ^
                    --epochs 40 --batch 16 --out runs/pitch

Outputs `runs/<name>/best.pt` (+ `last.pt`). Feed that to `export_onnx.py`.
"""

from __future__ import annotations

import argparse
import math
import os
import time

import torch
from torch.utils.data import ConcatDataset, DataLoader

from dataset import INPUT_H, INPUT_W, ManifestDataset, SyntheticPitchDataset, masked_heatmap_loss
from keypoints import FIELD_XY, tools_check_contract
from losses import combined_loss
from model import PitchKeypointNet


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", nargs="+",
                   help="one or more JSONL training manifests (e.g. train + test "
                        "splits + your own clips); they're concatenated")
    p.add_argument("--val", help="JSONL validation manifest")
    p.add_argument("--synthetic", action="store_true", help="train on rendered pitches (no data)")
    p.add_argument("--epochs", type=int, default=40)
    p.add_argument("--steps", type=int, default=0, help="hard cap on steps (smoke tests)")
    p.add_argument("--batch", type=int, default=16, help="per-step batch size (raise if VRAM allows)")
    p.add_argument("--accum", type=int, default=1,
                   help="gradient-accumulation steps → effective batch = batch×accum "
                        "(big effective batch without the VRAM cost)")
    p.add_argument("--lr", type=float, default=1e-3)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--no-pretrained", action="store_true", help="random ResNet init")
    p.add_argument("--no-amp", action="store_true",
                   help="disable mixed precision (AMP is on by default on CUDA: "
                        "~half the VRAM + faster, so you can push --batch higher)")
    p.add_argument("--consistency-weight", type=float, default=0.01,
                   help="weight for the homography consistency loss (0 disables)")
    p.add_argument("--consistency-start-epoch", type=int, default=10,
                   help="epoch before which homography consistency is disabled")
    p.add_argument("--consistency-warmup-epochs", type=int, default=5,
                   help="epochs used to ramp consistency from 0 to --consistency-weight")
    p.add_argument("--crop-prob", type=float, default=0.3,
                   help="probability of random crop augmentation")
    p.add_argument("--no-flip", action="store_true",
                   help="disable horizontal flip augmentation")
    p.add_argument("--peak-thr", type=float, default=0.45,
                   help="validation/runtime heatmap peak threshold")
    p.add_argument("--out", default="runs/pitch")
    p.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    return p.parse_args()


def build_loader(args):
    if args.synthetic:
        train_ds = SyntheticPitchDataset(length=args.batch * max(args.steps, 200))
        val_ds = SyntheticPitchDataset(length=args.batch * 10, seed=99)
    else:
        if not args.manifest:
            raise SystemExit("provide --manifest or --synthetic")
        flip_prob = 0.0 if args.no_flip else None
        parts = [
            ManifestDataset(
                m,
                augment=True,
                crop_prob=args.crop_prob,
                flip_prob=flip_prob,
            )
            for m in args.manifest
        ]
        train_ds = parts[0] if len(parts) == 1 else ConcatDataset(parts)
        total = sum(len(p) for p in parts)
        print(f"training on {len(args.manifest)} manifest(s): {total} frames")
        val_ds = ManifestDataset(args.val, augment=False) if args.val else None
    train_ld = DataLoader(train_ds, batch_size=args.batch, shuffle=True,
                          num_workers=args.workers, drop_last=True, pin_memory=True)
    val_ld = (DataLoader(val_ds, batch_size=args.batch, num_workers=args.workers)
              if val_ds is not None else None)
    return train_ld, val_ld


def _metric_score(median_px: float, recall: float, false_positive_rate: float) -> float:
    """Single validation score used for checkpoint selection; lower is better."""
    return median_px + 100.0 * (1.0 - recall) + 50.0 * false_positive_rate


def _consistency_weight_for_epoch(
    epoch: int,
    target_weight: float,
    start_epoch: int,
    warmup_epochs: int,
) -> float:
    """Delayed linear schedule for the homography consistency term."""
    if target_weight <= 0 or epoch < start_epoch:
        return 0.0
    if warmup_epochs <= 0:
        return target_weight
    phase = (epoch - start_epoch + 1) / warmup_epochs
    return target_weight * min(1.0, max(0.0, phase))


@torch.no_grad()
def evaluate(model, loader, device, peak_thr: float) -> dict[str, float]:
    model.eval()
    total, n = 0.0, 0
    errors: list[float] = []
    raw_errors: list[float] = []
    visible_total = detected = 0
    absent_total = false_positive = 0
    visible_peak_sum = absent_peak_sum = 0.0
    for img, target, weight in loader:
        img, target, weight = img.to(device), target.to(device), weight.to(device)
        logits = model(img)
        loss = masked_heatmap_loss(logits, target, weight)
        total += loss.item(); n += 1

        pred = torch.sigmoid(logits)
        _, _, hm_h, hm_w = pred.shape
        pred_peak, pred_idx = pred.flatten(2).max(dim=-1)
        target_peak, target_idx = target.flatten(2).max(dim=-1)
        supervised = weight > 0
        visible = supervised & (target_peak > 1e-4)
        absent = supervised & ~visible
        pred_on = pred_peak >= peak_thr

        hit = visible & pred_on
        false_positive += int((absent & pred_on).sum().item())
        absent_total += int(absent.sum().item())
        detected += int(hit.sum().item())
        visible_total += int(visible.sum().item())
        if visible.any():
            visible_peak_sum += float(pred_peak[visible].sum().item())
        if absent.any():
            absent_peak_sum += float(pred_peak[absent].sum().item())

        if visible.any():
            pred_x = (pred_idx % hm_w).float()
            pred_y = torch.div(pred_idx, hm_w, rounding_mode="floor").float()
            gt_x = (target_idx % hm_w).float()
            gt_y = torch.div(target_idx, hm_w, rounding_mode="floor").float()
            dx = (pred_x - gt_x) * (INPUT_W / hm_w)
            dy = (pred_y - gt_y) * (INPUT_H / hm_h)
            dist = torch.sqrt(dx * dx + dy * dy)
            raw_batch_errors = dist[visible].detach().cpu().tolist()
            raw_errors.extend(float(e) for e in raw_batch_errors)
            if hit.any():
                batch_errors = dist[hit].detach().cpu().tolist()
                errors.extend(float(e) for e in batch_errors)

    recall = detected / max(visible_total, 1)
    fp_rate = false_positive / max(absent_total, 1)
    median_px = float(torch.tensor(errors).median().item()) if errors else math.hypot(INPUT_W, INPUT_H)
    mean_px = float(torch.tensor(errors).mean().item()) if errors else math.hypot(INPUT_W, INPUT_H)
    raw_median_px = float(torch.tensor(raw_errors).median().item()) if raw_errors else math.hypot(INPUT_W, INPUT_H)
    return {
        "loss": total / max(n, 1),
        "score": _metric_score(median_px, recall, fp_rate),
        "median_px": median_px,
        "mean_px": mean_px,
        "raw_median_px": raw_median_px,
        "recall": recall,
        "false_positive_rate": fp_rate,
        "visible_peak": visible_peak_sum / max(visible_total, 1),
        "absent_peak": absent_peak_sum / max(absent_total, 1),
        "visible": float(visible_total),
        "detected": float(detected),
    }


def main():
    args = parse_args()
    tools_check_contract()
    os.makedirs(args.out, exist_ok=True)
    device = torch.device(args.device)
    print(f"device={device}  pretrained={not args.no_pretrained}")

    use_amp = (not args.no_amp) and device.type == "cuda"
    print(f"amp={use_amp}  batch={args.batch}  accum={args.accum}  "
          f"effective_batch={args.batch * args.accum}")

    model = PitchKeypointNet(pretrained=not args.no_pretrained).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    train_ld, val_ld = build_loader(args)
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
    opt_steps = (args.epochs * len(train_ld)) // max(args.accum, 1) or 1
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=opt_steps)

    # Field-metre atlas for the homography consistency loss
    use_consistency = args.consistency_weight > 0
    field_xy = torch.from_numpy(FIELD_XY.astype("float32")).to(device) if use_consistency else None
    if use_consistency:
        print(
            f"consistency_weight={args.consistency_weight} "
            f"start_epoch={args.consistency_start_epoch} "
            f"warmup_epochs={args.consistency_warmup_epochs}"
        )

    best = float("inf")
    step = 0
    for epoch in range(args.epochs):
        model.train()
        t0 = time.time()
        opt.zero_grad()
        for i, (img, target, weight) in enumerate(train_ld):
            img, target, weight = img.to(device), target.to(device), weight.to(device)
            with torch.autocast(device_type=device.type, enabled=use_amp):
                pred = model(img)
                epoch_weight = _consistency_weight_for_epoch(
                    epoch,
                    args.consistency_weight,
                    args.consistency_start_epoch,
                    args.consistency_warmup_epochs,
                )
                if use_consistency and epoch_weight > 0 and field_xy is not None:
                    loss = combined_loss(pred, target, weight, field_xy,
                                        epoch_weight) / args.accum
                else:
                    loss = masked_heatmap_loss(pred, target, weight) / args.accum
            scaler.scale(loss).backward()
            if (i + 1) % args.accum == 0:
                scale_before = scaler.get_scale()
                scaler.step(opt)
                scaler.update()
                opt.zero_grad()
                # Only step scheduler if the optimizer step was not skipped by GradScaler
                if scaler.get_scale() == scale_before:
                    sched.step()
            step += 1
            if step % 20 == 0:
                print(f"epoch {epoch} step {step} loss {loss.item() * args.accum:.5f}")
            if args.steps and step >= args.steps:
                break
        torch.save(model.state_dict(), os.path.join(args.out, "last.pt"))
        if val_ld:
            metrics = evaluate(model, val_ld, device, args.peak_thr)
            val = metrics["score"]
        else:
            metrics = None
            val = loss.item() * args.accum
        if val < best:
            best = val
            torch.save(model.state_dict(), os.path.join(args.out, "best.pt"))
        if metrics:
            print(
                f"== epoch {epoch} done in {time.time()-t0:.0f}s  "
                f"score={metrics['score']:.2f} best={best:.2f} "
                f"loss={metrics['loss']:.5f} med_px={metrics['median_px']:.1f} "
                f"raw_med_px={metrics['raw_median_px']:.1f} "
                f"recall={100*metrics['recall']:.0f}% "
                f"fp={100*metrics['false_positive_rate']:.1f}% "
                f"vis_peak={metrics['visible_peak']:.3f} "
                f"abs_peak={metrics['absent_peak']:.3f}"
            )
        else:
            print(f"== epoch {epoch} done in {time.time()-t0:.0f}s  val={val:.5f}  best={best:.5f}")
        if args.steps and step >= args.steps:
            break
    print(f"saved {os.path.join(args.out, 'best.pt')}")


if __name__ == "__main__":
    main()
