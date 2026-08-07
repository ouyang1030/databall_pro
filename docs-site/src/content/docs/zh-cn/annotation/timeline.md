---
title: '时间线'
description: '时间线上的标注轨道、缩放，以及拖拽编辑交互。'
---

<!-- TODO(screenshot): Timeline with several annotation tracks and a selected clip -->

## 时间线功能

- **播放头**：一条红色竖线，指示当前帧的位置
- **标注轨道**：标注片段默认按 Category 分组。
  对于包含具备 Category、Subcategory、Label 值的真实 Tag 按钮的 Code Window 方案，
  可使用左侧轨道列表上方的选择器，在 Category 和 Subcategory 行之间切换。
  纯文本布局标题不会启用该选择器，Category + Label 方案则保持常规的 Category 视图。
  切换行显示方式不会改变标注的标签或帧范围。
- **标尺**：显示帧编号 / 时间刻度
- **缩放**：调整时间线的缩放级别
- **间隙层**：显示追踪数据中的缺口（黄色标记）

## 交互操作

- 点击时间线可跳转到指定帧
- 拖动标注片段可调整其时间范围
- 点击某个标注片段可选中它，并在 Details Panel 中查看
