---
title: 'Code Window'
description: '基于按钮的标注窗口、它的两种模式，以及如何导入编码方案。'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

Code Window 是一个**独立窗口**，提供基于按钮的可视化标注界面。它是整个标注系统的核心数据模型——所有的标注分类、子分类、标签和键盘快捷键，都由 Code Window 中的按钮定义。

## 打开 Code Window

点击应用头部的 **Code Window** 按钮，即可打开这个独立窗口。

## 两种模式

### Edit Mode（编辑模式）

用于创建和配置按钮布局：

- **新增按钮**：点击工具栏中的 `Add` 创建新按钮
- **加载模板**：点击 `Template` 加载默认布局。系统提供两种默认布局：
  - **Tactical Phase Layout（战术阶段布局）**：一套结构化的三级足球布局，将核心比赛阶段映射到子阶段和具体选项（如 Build up、Progression、Creation、Counterpressing、Low Block、Mid Block、High Block 等）。
  - **Event Template（事件模板）**：一套扁平化布局，聚焦于常规比赛事件（如 Pass、Shot、Dribble、Tackle），并预设了快捷键（原名 "Classic Layout"）。
- **编辑按钮属性**：选中一个按钮，在属性面板中修改：
  - **Label**：显示文本（同时也是标注的 `label`）
  - **Category**：分类（对应标注的 `category`，例如 "Attack"、"Defense"）
  - **Subcategory**：子分类（可选）
  - **Color**：按钮颜色
  - **Shortcut**：键盘快捷键（单个字母或数字）
  - **Size & Position**：按钮的尺寸与位置（基于百分比，与分辨率无关）
- **删除 / 复制按钮**
- **拖动移动按钮**

### Use Mode（使用模式）

用于执行标注操作：

- **点击某个按钮**开始一条标注——该按钮会高亮显示为"录制中"
- **再次点击同一按钮**结束这条标注
- **点击另一个按钮**会自动结束当前标注并开始一条新标注
- 标注操作会自动通知主窗口更新时间线

## Code Window 键盘控制

在 Code Window 中，以下快捷键可用于控制主窗口：

| 快捷键  | 功能                        |
| ------- | --------------------------- |
| `Space` | 切换主窗口视频的播放 / 暂停 |
| `←`     | 主窗口视频后退一帧          |
| `→`     | 主窗口视频前进一帧          |

这些快捷键通过跨窗口事件系统工作，无需切换窗口即可控制视频。

## 从编码方案导入

你可以导入一个 JSON 格式的 Coding Scheme 文件，系统会自动将其转换为 Code Window 按钮：

1. 在主窗口中打开 **Import Scheme** 对话框
2. 选择一个 `.json` 方案文件
3. 导入完成后，系统会自动生成对应的按钮布局
