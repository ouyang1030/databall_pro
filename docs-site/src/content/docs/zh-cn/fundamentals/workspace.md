---
title: '工作区'
description: '主窗口中四个可调整大小的区域，以及应用头部的各个按钮。'
---

<!-- TODO(screenshot): App header close-up showing the action buttons -->

打开项目后，工作区会分为四个可调整大小的区域：

```
┌──────────────────────────────────────────────┐
│                  App Header                  │
├─────────────────────┬────────────────────────┤
│                     │                        │
│    Video Panel      │     Pitch Panel        │
│   (Video Player)    │  (Field Visualization) │
│                     │                        │
├─────────────────────┴────────────────────────┤
│              Timeline Panel                  │
│          (Timeline + Annotation Tracks)      │
├──────────────────────────────────────────────┤
│              Details Panel                   │
│       (Annotation Detail Editing,            │
│        Collapsible)                          │
├──────────────────────────────────────────────┤
│               Status Bar                     │
└──────────────────────────────────────────────┘
```

Video Panel、Pitch Panel 和 Timeline Panel（截图中的比赛画面已模糊处理）：

![Video Panel 和 Pitch Panel 左右并排，下方是 Timeline Panel](../../../../assets/workspace.png)

Timeline Panel 的一部分，以及下方显示选中标注的 Details Panel：

![Timeline Panel 的左侧部分，下方的 Details Panel 显示选中标注的标签](../../../../assets/timeline_details.png)

- **分隔线**可以拖动以调整各区域大小；调整后的尺寸会自动保存
- Details Panel（详情面板）可以折叠

## 应用头部（标题栏）

标题栏包含以下操作按钮：

| 按钮        | 功能                              |
| ----------- | --------------------------------- |
| Settings    | 项目设置、偏好设置                |
| Export      | 数据导出（融合数据 / 仅标注数据） |
| Code Window | 打开独立的 Code Window            |
| About       | 关于对话框                        |

**macOS**：窗口控制按钮（红绿灯）在左侧，操作按钮在右侧
**Windows/Linux**：操作按钮在左侧，窗口控制按钮在右侧
