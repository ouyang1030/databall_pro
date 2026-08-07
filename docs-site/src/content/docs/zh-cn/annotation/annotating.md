---
title: '事件标注'
description: '标注方式、每条标注背后的数据结构、编辑，以及撤销/重做。'
---

<!-- TODO(screenshot): Details panel showing an annotation being edited -->

## 标注方式

共有两种标注方式，二者都以 `CodeButton` 作为统一的数据模型：

1. **点击 Code Window 按钮**：在 Code Window 的 Use Mode 下点击按钮
2. **键盘快捷键**：按下主窗口中某个按钮所绑定的快捷键

## 标注数据结构

每条标注包含：

| 字段           | 说明                               |
| -------------- | ---------------------------------- |
| Category       | 分类（来自按钮的 `category`）      |
| Subcategory    | 子分类（来自按钮的 `subcategory`） |
| Label          | 标签文本（来自按钮的 `label`）     |
| Start Frame    | 起始帧                             |
| End Frame      | 结束帧                             |
| Coder ID       | 标注者标识                         |
| Scheme Version | 编码方案版本                       |
| Notes          | 备注（可选）                       |
| Tags           | 标签列表（可选）                   |

## 标注流程

1. **开始标注**：点击某个按钮或按下快捷键——当前帧被记录为 `startFrame`
2. **结束标注**：再次点击同一个按钮 / 按下同一快捷键——当前帧被记录为 `endFrame`
3. **切换标注**：点击另一个按钮 / 按下另一快捷键——当前标注会自动结束，同时开始一条新标注

## 编辑标注

在 Details Panel 中，你可以：

- 修改标注的分类、标签、备注等
- 调整起始帧和结束帧
- 删除标注
- 生成视频片段

## 撤销 / 重做

标注操作支持撤销（`Cmd+Z` / `Ctrl+Z`）和重做（`Cmd+Shift+Z` / `Ctrl+Shift+Z`）。

---
