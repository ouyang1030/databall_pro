---
title: '导出数据'
description: '导出融合数据或仅导出标注数据，以及每种输出格式所包含的内容。'
---

<!-- TODO(screenshot): Export dialog with the fused-data option selected -->

## 导出选项

点击应用头部的 **Export** 按钮。系统提供两种导出格式：

### 1. 融合数据（Fused Data）

将追踪数据与标注数据合并为单个文件。每一行代表一帧追踪数据，以及该帧对应的标注信息。

**列结构：**

| 列                                  | 说明                                     |
| ----------------------------------- | ---------------------------------------- |
| Frame                               | 帧编号                                   |
| Timestamp_Absolute                  | 数据源自身记录的实际时钟时间（如有记录） |
| Timestamp                           | 存储的相对时间戳                         |
| Ball_X, Ball_Y, Ball_Z              | 球的坐标                                 |
| {Player}\_X, {Player}\_Y            | 球员坐标                                 |
| {Attribute}                         | 自定义属性                               |
| Category, Subcategory, Label, Notes | 该帧生效的标注信息                       |

**标注匹配逻辑：**

1. 使用同步公式，将追踪数据帧的时间戳转换为视频帧编号
2. 检查哪些标注的 `[startFrame, endFrame]` 范围包含该视频帧编号
3. 输出匹配到的标注信息

### 2. 仅标注数据（Annotations Only）

仅导出标注数据，不包含追踪数据。

## 文件格式

两种导出格式都支持 **CSV** 和 **JSON** 两种文件类型。
