---
title: '事件标注'
description: '用按钮或快捷键记录标注，修改标注，并生成视频片段。'
---

一条标注用类别、子类别和标签说明比赛的某一段，例如 进攻、组织进攻、左路。它们都写在 [Code Window](/DataballPro/zh-cn/annotation/code-window/) 的标注按钮上，每个按钮还可以有自己的快捷键。

## 记录

1. Code Window 在「**使用**」模式时，播放视频。
2. 点击标注按钮，或按它的快捷键。标注从当前帧开始。
3. 再点一次同一个按钮就结束。点另一个标注按钮也会结束这一条，并开始新的一条。

[附加标签按钮和球队按钮](/DataballPro/zh-cn/annotation/code-window/#使用按钮)可以补充结果、球队等信息。

## 修改

在时间线上选中标注，然后在「**详细信息**」里修改：

| 内容         | 怎么改                                              |
| ------------ | --------------------------------------------------- |
| **球队**     | 选择主队、客队或「**无**」                          |
| **附加标签** | 点 × 去掉；点虚线框加上；点「**添加**」可以自己输入 |
| **注释**     | 输入任何文字                                        |

标注按钮、开始和结束[在时间线上修改](/DataballPro/zh-cn/annotation/timeline/#修改片段)。

要输入准确的帧号，在时间线上双击标注，点击 **Edit**，修改 **Start Frame** 和 **End Frame**，再点 **Save Frames**。

![Clip Preview 窗口，正在编辑 Start Frame 和 End Frame](../../../../assets/edit_frame_range.png)

`Cmd/Ctrl + Z` 撤销任何修改，`Cmd/Ctrl + Shift + Z` 重做。

## 生成视频片段

详细信息面板里的胶片图标「**生成片段**」会把标注存成 MP4，放在项目的 `clips` 文件夹里，之后图标变成「**预览片段**」。要[在画面上绘制](/DataballPro/zh-cn/telestration/effects/)，先要有片段。

之后又改了帧号时，在上面的窗口里点 **Save & Regenerate**，片段会一起更新。
