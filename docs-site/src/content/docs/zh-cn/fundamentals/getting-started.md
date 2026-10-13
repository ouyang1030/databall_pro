---
title: '快速上手'
description: '从视频文件或实时采集源创建项目，以及重新打开已有项目。'
---

<!-- TODO(screenshot): Welcome screen with the Recent Projects list -->
<!-- TODO(screenshot): New Project dialog with name and video file selected -->
<!-- TODO(screenshot): Live Capture dialog showing the source picker and preview toggle -->

## 创建项目

1. 启动应用，进入欢迎界面
2. 点击 **New Project**，或使用 `Cmd+N` / `Ctrl+N`
3. 输入项目名称
4. 选择一个视频文件（支持 MP4、MOV、AVI 及其他格式）
5. 选择保存项目的目录
6. 点击 **Create**

系统会在所选目录下创建一个项目文件夹，其中包含 `project.sqlite`（标注数据库）和配置文件。

## 创建实时采集项目

1. 启动应用，在欢迎界面点击 **Live Capture**
2. 输入项目名称并选择根目录
3. 选择视频源：
   - **Network**：输入流地址（如 RTSP、HTTP）以采集实时转播或 IP 摄像头画面
   - **Device**：选择本地连接的摄像头或采集卡
4. （可选）打开 **Preview** 开关，在开始前预览画面
5. 点击 **Start Capture & Create**，即可开始将视频流直接录制进新项目目录，并打开工作区

## 打开已有项目

- 在欢迎界面的 **Recent Projects** 列表中点击某个项目
- 或点击 **Open Project** 并选择项目文件夹

如果视频文件路径发生变化，系统会提示你重新关联该视频文件。

## 把项目搬到另一台电脑

一个项目就是一个文件夹。要在另一台相同操作系统的电脑上继续工作：

1. 关闭项目（或退出应用），确保所有内容都已写入磁盘。
2. 复制**整个**项目文件夹——先压缩再发送，这样隐藏文件也会一起带走。
3. 比赛视频也要一并复制。它不在项目文件夹里。
4. 在另一台电脑的欢迎界面点击 **Open Project** 并选择该文件夹，按提示重新关联视频。

随文件夹带走的内容：标注及其片段、供应商追踪数据与事件、AI 追踪和场地标定，以及画在项目 `clips` 文件夹内片段上的 Telestration 特效和定格。

不会带走的内容：Recent Projects 列表、Telestration 列表中手动调整的片段顺序，以及画在项目之外文件夹里的片段上的特效。

另一台电脑上的应用版本需要相同或更新。

## 项目文件夹命名

为了在各平台（尤其是 Windows）上获得最大可靠性——因为 FFmpeg、SQLite、DuckDB 等下游工具在处理非标准路径时可能表现不一致——请在选择项目文件夹名称时遵循以下约定。

**推荐使用的字符**：ASCII 字母（`A–Z`、`a–z`）、数字（`0–9`）、下划线（`_`）和连字符（`-`）。

### 推荐命名模式

| 示例                      | 模式                   |
| ------------------------- | ---------------------- |
| `2026-05-08_BVB_vs_FCB`   | 日期 + 球队缩写        |
| `season_2025_26_match_12` | 赛季 + 比赛编号        |
| `u17_training_session_03` | 队伍 + 活动类型 + 序号 |

### 实用建议

1. **界面语言可以保持你偏好的语言**（德语、法语、西班牙语、中文等）——只有项目文件夹名称需要使用 ASCII 字符。本地化的界面文字和标注内容不受影响。
2. **保持文件夹层级简单。** 将项目放在较短的根路径下，例如 `E:\databallpro\` 或 `~/databallpro/`，为项目内的长视频文件名留出足够空间。
3. **视频文件名也建议使用 ASCII 字符。** 部分 Windows 上的 FFmpeg 构建版本对非 ASCII 文件名处理不稳定，坚持使用 ASCII 可以避免常见的采集与播放故障。
