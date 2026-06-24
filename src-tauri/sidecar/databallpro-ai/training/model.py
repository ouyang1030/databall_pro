"""ResNet34-UNet heatmap regressor for pitch keypoints.

Input  [N, 3, 540, 960]  → Output (logits) [N, 41, 135, 240]  (stride 4).
Export wraps the logits in a sigmoid so the shipped ONNX emits probabilities,
matching `auto_calibrate_tvcalib`'s contract.
"""

from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision

from keypoints import NUM_KEYPOINTS


class _Up(nn.Module):
    """Upsample to the skip's resolution, concat, two 3×3 conv-bn-relu."""

    def __init__(self, in_ch: int, skip_ch: int, out_ch: int) -> None:
        super().__init__()
        self.block = nn.Sequential(
            nn.Conv2d(in_ch + skip_ch, out_ch, 3, padding=1),
            nn.BatchNorm2d(out_ch),
            nn.ReLU(inplace=True),
            nn.Conv2d(out_ch, out_ch, 3, padding=1),
            nn.BatchNorm2d(out_ch),
            nn.ReLU(inplace=True),
        )

    def forward(self, x: torch.Tensor, skip: torch.Tensor) -> torch.Tensor:
        x = F.interpolate(x, size=skip.shape[-2:], mode="bilinear", align_corners=False)
        return self.block(torch.cat([x, skip], dim=1))


class PitchKeypointNet(nn.Module):
    def __init__(self, num_keypoints: int = NUM_KEYPOINTS, pretrained: bool = True) -> None:
        super().__init__()
        weights = torchvision.models.ResNet34_Weights.DEFAULT if pretrained else None
        r = torchvision.models.resnet34(weights=weights)
        self.stem = nn.Sequential(r.conv1, r.bn1, r.relu)  # stride 2
        self.maxpool = r.maxpool                            # stride 4
        self.layer1 = r.layer1                              # stride 4,  64
        self.layer2 = r.layer2                              # stride 8,  128
        self.layer3 = r.layer3                              # stride 16, 256
        self.layer4 = r.layer4                              # stride 32, 512
        self.up3 = _Up(512, 256, 256)
        self.up2 = _Up(256, 128, 128)
        self.up1 = _Up(128, 64, 64)                         # back to stride 4
        self.head = nn.Conv2d(64, num_keypoints, 1)
        # Focal loss initialization: push initial probabilities to ~0.01 to stabilize background gradients
        nn.init.normal_(self.head.weight, std=0.01)
        nn.init.constant_(self.head.bias, -4.6)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        s = self.stem(x)
        p = self.maxpool(s)
        c1 = self.layer1(p)
        c2 = self.layer2(c1)
        c3 = self.layer3(c2)
        c4 = self.layer4(c3)
        x = self.up3(c4, c3)
        x = self.up2(x, c2)
        x = self.up1(x, c1)
        return self.head(x)  # logits


class ExportWrapper(nn.Module):
    """logits → sigmoid, so the ONNX graph emits probabilities in [0, 1]."""

    def __init__(self, net: nn.Module) -> None:
        super().__init__()
        self.net = net

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return torch.sigmoid(self.net(x))
