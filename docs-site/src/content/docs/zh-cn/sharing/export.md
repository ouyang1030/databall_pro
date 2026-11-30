---
title: '导出数据'
description: '将数据导出为 CSV 或 JSON，或把标注剪辑成视频，以及每种输出所包含的内容。'
---

## 导出选项

点击应用头部的 **Export（导出）** 按钮，然后选择 **Data Export（数据导出）** 或 **Video Export（视频导出）**。

![应用头部的 Export 菜单，包含 Video Export 和 Data Export](../../../../assets/export_menu.png)

## 数据导出

**Fused Data** 和 **Annotations Only** 始终可用。当追踪数据来自包含事件的数据提供商数据包时，还会出现第三种格式 **Event Data**。

![Export Data 对话框，已选择 Fused Data，并列出 CSV 和 JSON 两种文件类型](../../../../assets/export_data.png)

### 1. 融合数据（Fused Data）

将追踪数据与标注数据合并为单个文件。每一行代表一帧追踪数据，以及该帧对应的标注信息。

**列结构：**

| 列                                  | 说明                              |
| ----------------------------------- | --------------------------------- |
| Frame                               | 帧编号                            |
| Timestamp_Absolute                  | 该帧的 UTC 时刻（数据源有记录时） |
| Timestamp                           | 存储的相对时间戳                  |
| Ball_X, Ball_Y, Ball_Z              | 球的坐标                          |
| {Player}\_X, {Player}\_Y            | 球员坐标                          |
| {Attribute}                         | 自定义属性                        |
| Category, Subcategory, Label, Notes | 该帧生效的标注信息                |

**标注匹配逻辑：**

1. 使用同步公式，将追踪数据帧的时间戳转换为视频帧编号
2. 检查哪些标注的 `[startFrame, endFrame]` 范围包含该视频帧编号
3. 输出匹配到的标注信息

如果有些标注落在追踪数据覆盖的时间范围之外，它们无法对应到任何一行。导出仍会完成，并告诉你有多少条标注没有写入文件。

### 2. 事件数据（Event Data）

导出数据提供商数据包中自带的事件——传球、射门、犯规等，按提供商记录的原样导出。只有当导入的数据包确实包含事件时，才会提供这一格式。

### 3. 仅标注数据（Annotations Only）

每个视频帧导出一行，包含该帧生效的标注，不包含追踪数据。如果追踪数据带有球状态，还会有 `ball_status` 列，说明该帧比赛进行中（`alive`）还是死球（`dead`），[信度分析](/DataballPro/zh-cn/analysis/tools/)据此排除未标注的死球帧。中场休息和赛前赛后都算作 `dead`。

### 文件格式

所有数据导出都支持 **CSV** 和 **JSON**。

导出不会留下写到一半的文件。如果中途失败——磁盘已满、驱动器被拔出——你之前导出到同一位置的文件会保持原样。

## 视频导出

为每条标注剪出一个片段，并把它们拼接成一个视频——也就是你所标注内容的集锦。

1. 选择 **Export > Video Export**。
2. 使用 **Category（类别）** 和 **Subcategory（子类别）** 筛选器缩小范围，或者两者都保持为*全部*。列表会显示哪些标注将被包含。
3. 点击 **Merge & Export（合并并导出）**，并选择文件的保存位置。

只有带时长的标注才能被剪辑。点事件——只有开始、没有结束——会被列为未包含。如果部分片段无法生成，导出会用其余片段完成，并告诉你缺少了多少个。

**Stop（停止）** 会在当前正在剪辑的片段完成后结束导出。在生成或合并片段期间，对话框会保持打开。

如需只导出单个片段，请参阅[标注](/DataballPro/zh-cn/annotation/annotating/)。如需导出烧录了绘制内容的视频，请参阅[定格画面绘制](/DataballPro/zh-cn/telestration/freeze-frame/)。
