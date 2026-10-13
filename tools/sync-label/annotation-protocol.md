# 标注规范（草案，标注开始前需确认并冻结）

用途：为 F24/F7 + TRACAB 25 Hz 的同步评测提供独立真值。标注对象是 **TRACAB 轨迹上的帧**，不是视频帧。

## 划分

| 比赛                       | 用途                                               |
| -------------------------- | -------------------------------------------------- |
| Groningen–NEC              | 开发：可以反复查看算法输出、调参数。不计入结果     |
| Ajax–PSV、Telstar–Heracles | 测试：标注时不看任何算法输出；参数冻结后只运行一次 |

## 抽样

用 [draw_label_sample.py](./draw_label_sample.py) 直接从原始 `opta_f24.xml` 抽样，固定随机种子，不依赖任何同步结果：

```bash
python3 draw_label_sample.py <opta_f24.xml> <输出.csv>
```

每场抽取的开始样本配额如下，不足配额的类型全取：

| 类型（F24 type_id）                    | 每场配额 |
| -------------------------------------- | -------: |
| pass（1）                              |       80 |
| ball recovery（49）、interception（8） |       25 |
| clearance（12）                        |       20 |
| tackle（7）                            |       10 |
| take on（3）                           |       10 |
| shot（13、14、15、16）                 |     全取 |

按此配额实际抽出 Ajax–PSV 166 个、Telstar–Heracles 164 个，合计 330 个开始样本。终止样本取每场抽中 pass 里标记 `label_termination=yes` 的 50 个，合计 100 个。被标记为删除（type_id 43）的记录不参与抽样。

## 每个样本标什么

**开始（`start`）**

- pass、clearance、shot：球离开该球员的**第一帧**，即球相对球员开始远离的那一帧。
- recovery、interception、tackle、take on：该球员**第一次触到球**的那一帧。

**终止（仅对抽中的 pass）**

- `first_contact`：出球之后下一次有球员触球的帧，无论是队友还是对手。同时记下触球球员的 ID。球出界前无人触球时，标在球越过边线的第一帧，不选球员；导出的 `note` 为 `out_of_play`（早期导出的文件里这一列为空，含义相同）。
- `termination`：这次传球结束的帧。队友接到或对手截下时，与 `first_contact` 相同；球出界时为球越过边线的第一帧；连续折射、无法归属时标 `unknown`。

## 判定规则

1. 先在视频上确认发生了什么（谁、哪一次触球），再在轨迹上定位帧。视频只用于确认动作，不用于读取时间。
2. 一脚出球时，接球帧与出球帧可以是同一帧。
3. 无法确定到单帧时，给出帧范围 `[frame_id, frame_id_max]`；范围内任何一帧都算零误差。范围超过 10 帧（400 ms）时改标 `unknown`。
4. 轨迹上该球员在这段时间始终不在球附近（疑似 F24 记错球员）：标 `unknown`，备注 `wrong_actor`。不要改标到别的球员身上。
5. 事件在轨迹上找不到对应动作：标 `unknown`，备注 `not_found`。
6. 不看、不参考任何同步方法给出的帧。

## 文件格式

每场一个 CSV，不带表头之外的多余列：

```csv
source_event_id,endpoint,frame_id,frame_id_max,actor_id,note
2936049361,start,1234,,,
2936049361,first_contact,1271,1273,216139,
2936051545,start,unknown,,,wrong_actor
```

- `source_event_id`：F24 事件的 `id` 属性，抽样文件里已给出。
- `endpoint`：`start`、`first_contact` 或 `termination`。
- `frame_id`：应用内 provider 数据的帧号（`provider_frame_metadata.frame_id`），或 `unknown`。
- `frame_id_max`、`actor_id`、`note` 可留空。

基准读取方式见 `src-tauri/src/sync/bench.rs`。标注文件与比赛数据不入库；标注完成后把文件的 SHA-256 记到 `tasks.md` 的 1.5 下。

## 工具

用 `tools/sync-label/`：`export_label_bundle.py` 从项目导出每个样本前后 12 秒的轨迹窗口，`sync-label.html` 逐帧显示球员与球、读出 provider 帧号并导出上面格式的 CSV。查看器只显示供应商数据，不含任何同步结果。用法见该目录的 README。

事件时钟只用来把初始位置放到大致时刻，实际触球可能在其前后数秒，窗口内要前后找。
