---
title: 'Code Window'
description: '使用按钮标注和更换 tag、编辑布局，并记住 Code Window 的嵌入选择。'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

Code Window 提供基于按钮的可视化标注界面，可使用**独立窗口**或**嵌入 Pitch 面板**。
所有的标注分类、子分类、标签和键盘快捷键，都由 Code Window 中的按钮定义。

## 打开 Code Window

点击应用头部的 **Code Window** 按钮，即可打开这个独立窗口。

在**使用（Use）**模式点击工具栏的「**嵌入到 Pitch 面板**」（Embed into Pitch Panel）图标，可将 Code Window
嵌入工作区。软件会记住此选择，下次启动并打开项目时恢复嵌入状态。
点击「**分离为独立窗口**」（Detach to Separate Window）可切回独立窗口，并更新保存的选择。

这一选择适用于所有项目。重新启动后，打开项目即可继续使用嵌入的 Code Window；
需要独立窗口时，从应用头部打开。

### 关闭独立窗口

点击系统窗口的关闭按钮即可关闭 Code Window，主项目和已保存的 timeline label 会保留。
需要继续使用时，从应用头部重新打开。更换 tag 期间关闭窗口，会取消未保存的候选。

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
- **拖动移动按钮**，或选中后用方向键微调位置（按住 `Shift` 步长更大）

属性面板中 **Label** 以下的部分：

![按钮属性面板，包含按钮类型、颜色、分类、子分类和快捷键，以及 Duplicate 和 Delete 按钮](../../../../assets/button_properties.png)

编辑模式下，`Delete` 或 `Backspace` 只删除当前选中的 tag 按钮或分组标题，
timeline 中仍处于选中状态的 label 会保留。撤销和重做操作作用于按钮布局。
文本输入框获得焦点时，按键用于编辑文本。切回**使用（Use）**模式后恢复标注快捷键。

### Use Mode（使用模式）

用于执行标注操作：

- **点击某个按钮**开始一条标注——该按钮会高亮显示为"录制中"
- **再次点击同一按钮**结束这条标注
- **点击另一个按钮**会自动结束当前标注并开始一条新标注
- 标注操作会自动通知主窗口更新时间线

### 更换已有 label 的 tag

选中一个已有结束帧的 timeline label，点击时间线缩放按钮左侧的「**更换 tag**」交换图标。
此时点击 Code Window 的 tag 或按对应快捷键，会选择替换候选。可连续选择，
时间线只预览最后一个候选。再次点击交换图标或按 **Enter** 保存，按 **Esc** 取消。
更换保留原来的帧范围和备注，保存后可通过一步撤销恢复。

独立窗口显示「**正在连接主窗口…**」时，等待连接或点击「**重试**」，然后再选择 tag。

更换按钮旁的**重叠检测**会检查时间线所有行中的已保存区间。更换 tag 后，重叠列表
中的路径会更新，但重叠区间不变。更换限制、检查重叠及选择被遮挡标签的操作，见
[时间线指南](/DataballPro/zh-cn/annotation/timeline/)。

## Code Window 键盘控制

在 Code Window 中，以下快捷键可用于控制主窗口：

| 快捷键     | 功能                                        |
| ---------- | ------------------------------------------- |
| `Space`    | 切换主窗口视频的播放 / 暂停                 |
| `←`        | 主窗口视频后退一帧                          |
| `→`        | 主窗口视频前进一帧                          |
| tag 快捷键 | 使用模式开始/结束标注；更换模式选择候选 tag |
| `Enter`    | 保存当前 tag 更换                           |
| `Esc`      | 取消当前 tag 更换                           |

这些快捷键通过跨窗口事件系统工作，无需切换窗口即可控制视频。
更换期间，绑定了 tag 的快捷键用于选择该 tag。文本输入框、弹窗和命令面板优先处理自己的按键。

## 从编码方案导入

你可以导入一个 JSON 格式的 Coding Scheme 文件，系统会自动将其转换为 Code Window 按钮：

1. 在主窗口中打开 **Import Scheme** 对话框
2. 选择一个 `.json` 方案文件
3. 导入完成后，系统会自动生成对应的按钮布局
