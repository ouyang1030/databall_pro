---
title: '时间线'
description: '时间线上的标注轨道、帧范围编辑，以及更换 tag 的预览和保存。'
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

## 更换 label 的 tag

1. 在 Code Window 的 **Use** 模式选中一个已有结束帧的 timeline label。
2. 点击缩放按钮左侧的交换图标，悬停或聚焦可看到「更换 tag」。
   Code Window 未打开时会在工作区展开。
3. 点击 Code Window 的 tag，或按对应 shortcut。可连续选择，timeline
   预览最后一个候选，并显示「未保存」。
4. 再次点击同一交换图标或按 **Enter** 保存；按 **Esc** 则取消。

更换保留 label 的 ID、帧范围、备注和视频片段。保存后才移动到新的分类行，
并保留选中状态。整个更换只产生一步 Undo。未选候选或选回原 tag 后保存，
只退出模式，不写入更改。会话中请先保存或取消再选择另一个 label；拖拽、
调整范围、删除和标注 Undo 暂停。进入布局 Edit 模式或关闭 Code Window
会取消未保存的候选，结束会话后恢复普通打标。独立窗口支持相同点击和 shortcut；
出现「正在连接主窗口」时请等待连接，或点击「重试」。

保存失败时保留未保存的候选；按提示重试、重新选择 tag，或取消后重新选中 label。
文本输入框、弹窗和命令面板优先处理自己的按键。在这些控件之外，单独按 Enter 可保存更换。
