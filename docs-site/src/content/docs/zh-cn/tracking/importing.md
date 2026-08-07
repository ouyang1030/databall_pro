---
title: '导入追踪数据'
description: '支持的数据提供商数据包、导入流程，以及追踪数据时间如何与视频时间同步。'
---

<!-- TODO(screenshot): Import dialog showing a detected provider bundle and its teams -->
<!-- TODO(screenshot): Sync controls with the offset and drift rate fields -->

## 导入追踪数据

导入器接受以下几类数据提供商数据集：

| 数据集               | 需一起选择的文件                                                          | 追踪频率       |
| -------------------- | ------------------------------------------------------------------------- | -------------- |
| Canonical CSV        | 一份处理好的 `.csv`                                                       | 从 CSV 中读取  |
| Opta F24/F7 + TRACAB | F24 事件 XML、F7 名单 XML、TRACAB 元数据 XML，以及 TRACAB `.dat` 追踪文件 | 25 Hz          |
| Opta Match XML + TGV | Match XML 以及对应的 TGV `.txt` 追踪文件                                  | 10 Hz 或 25 Hz |

导入步骤：

1. 在 **Settings** 中选择 **Import Tracking Data**，或使用空 Pitch Panel 中的对应按钮。
2. 在同一次文件选择操作中，选中属于该场比赛的全部文件。你也可以直接将所有数据包文件（或其所在文件夹）拖放到 **Pitch Panel** 上。
3. 在确认前检查系统检测到的格式、球队、频率和文件数量。请勿混合不同比赛的文件；不完整或不匹配的数据包会被拒绝。
4. 对于 F24/F7 + TRACAB，检查任何球员身份匹配选项。高置信度的 ID 匹配会被自动接受；对于每一名尚未确定的 F7 球员，请选择其对应的 TRACAB 球员，或明确将其标记为不匹配。
5. 确认导入，等待解析、校验、同步和 Pitch 刷新完成。在导入仍处于暂存阶段时，可以取消操作。

对于 Match XML + TGV，追踪频率是从追踪数据自身的时钟测量得出的，而不是根据文件名推测。系统同时支持 100 毫秒（10 Hz）和 40 毫秒（25 Hz）两种间隔。如果 TGV 文件名中带有 10/25 FPS 的提示，它必须与测量得出的实际频率一致。

当已经加载了追踪数据时，Pitch 会在替换之前要求确认。如果预检查、校验、导入过程中出现问题，或操作被取消而未能激活新数据，原有的数据提供商数据集会继续保持可用状态。视频 AI 追踪和战术板绘制效果不会被替换。激活后，如果新数据包使用了不同的时间基准，请检查同步偏移量。

如果同一份 canonical CSV（通过 SHA-256 哈希识别）已经加载，且其存储的数据通过了完整性校验，系统会跳过重新导入，以避免重复工作。

## 数据归一化

导入过程中，系统会以数据集中最早的一帧为基准，对所有时间戳进行归一化处理：

```
stored_timestamp = original_absolute_timestamp - earliest_timestamp
```

这样可以避免由庞大的绝对 Unix 时间戳所引起的浮点精度问题。

## 同步参数

追踪数据与视频通过以下两个参数进行同步：

- **Sync Offset（同步偏移）**：追踪数据与视频之间的时间偏移量（单位：秒）
- **Drift Rate（漂移率）**：用于补偿时钟速率差异（默认值为 1.0）

同步公式：

```
T_data = T_video × Drift Rate + Sync Offset
T_video = (T_data - Sync Offset) / Drift Rate
```

## 对齐

在 Sync Controls（同步控制）中：

- 可手动调整偏移量和漂移率
- 使用 **Align（对齐）** 功能，将追踪数据自动对齐到当前视频时间
