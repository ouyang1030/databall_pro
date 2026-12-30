---
title: '事件标注'
description: '用按钮或快捷键记录标注，修改标注，生成视频片段。'
---

一条标注说明比赛的某一段是什么，用类别、子类别和标签表示，例如 进攻、组织进攻、左路。记录标注用的按钮在 [Code Window](/DataballPro/zh-cn/annotation/code-window/) 里，每个按钮可以设一个快捷键。

## 记录

1. Code Window 在「使用」模式时，播放视频。
2. 点击标注按钮，或按它的快捷键。标注从当前帧开始。
3. 再点一次同一个按钮就结束。点另一个标注按钮会结束这一条，并开始新的一条。

结果、球队等信息用[附加标签按钮和球队按钮](/DataballPro/zh-cn/annotation/code-window/#使用按钮)补充。

## 修改

在时间线上选中标注，然后在「详细信息」里修改：

| 内容     | 怎么改                                      |
| -------- | ------------------------------------------- |
| 球队     | 选择主队、客队或「无」                      |
| 附加标签 | 点 × 去掉，点虚线框加上，点「添加」自己输入 |
| 注释     | 输入任何文字                                |

标注按钮、开始和结束[在时间线上改](/DataballPro/zh-cn/annotation/timeline/#修改片段)。

要输入准确的帧号，在时间线上双击标注，点击 Edit，修改 Start Frame 和 End Frame，再点 Save Frames。

![Clip Preview 窗口，正在修改帧号](../../../../assets/edit_frame_range.png)

`Cmd/Ctrl + Z` 撤销，`Cmd/Ctrl + Shift + Z` 重做。

## 生成视频片段

点击详细信息面板里的胶片图标「生成片段」，标注就存成 MP4，放在项目的 `clips` 文件夹里。之后再点这个图标会打开片段。要[在画面上画图](/DataballPro/zh-cn/telestration/effects/)，先要有片段。

标注已经有片段时，改帧号的按钮是 Save & Regenerate，会同时更新片段。
