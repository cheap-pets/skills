# 预设流程：full-cycle（全周期闭环）

适用：跨多模块/高风险，需要「探索 → 方案 → 盲审 → 确认 → 执行 → 独立验收」。需求边界极清晰时，经用户同意可跳过 `S1`。

## 前置

- `jobs-ctl init <job_dir> --workflow full-cycle`；仅在完成判据模糊或有关键分叉时启动澄清一次。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |
|---|---|---|---|
| `S1` 探索 | `explore` (`executor`) | 目标上下文 | `DONE` → `S2`；`BLOCKED` → 停点 |
| `S2` 设计 | `design` (`primary`) | 需求 + 最新 explore 的 `output.md`（如有） | `DONE` → `S3` |
| `S3` 方案盲审 | `review` (`peer`) | 原始需求 + 最新 design 的 `output.md` | `PASS` → 人工检查点；`REJECT` → `S2`（`--rework`，refs 填本轮 review） |
| `S4` 执行 | `exec` (`primary`) | 最新通过且已确认的 design：refs 与 `--scope-from` 都指向它 | `DONE` → `S5`；exit 2 → 停点；`BLOCKED(设计缺口｜前提不成立)` → `S2`（design `--rework`，refs 含 `Txx:summary.md` 指向本轮 exec；修订后重过 `S3` 与人工确认，再 exec `--rework`）；其余 `BLOCKED` → 停点 |
| `S5` 独立验收 | `review` (`peer`) | 原始需求 + 最新通过的 design `output.md` + 最新 exec 的 `Txx:tmp/changed.txt` | `PASS` → 结束；`REJECT` → `S4`（exec `--rework`，refs 填本轮 review） |

## 检查点与特殊规则

- **人工检查点**：`S3` `PASS` 后向用户呈报最新 design 的 `output.md` 路径（`verify` 已输出）、`summary.md` 结论与 `建议范围`（若带遗留项索引则一并整段转述一次），确认后才进 `S4`；设计因 `BLOCKED` 回路修订后同样重新确认。
- **方案复审（S3）**：返工后的 review，`--refs` 另加上轮 review 与上版产物，`--done` 写 `复审 上轮=Txx`。首审仅对总体大且同质的判据标「抽样」。
- **验收复审（S5）**：`--refs` 另加上轮 review，并传全部相关 exec 的 `Txx:tmp/changed.txt`（返工清单只含本轮改动）；`--done` 写 `复审 上轮=Txx 增量=Txx`。
- **防锚定**：review 不得获得任何 `summary.md`（`task-init` 拦截）。
- **并行扩展**：`S1` 可拆为多个并行 explore；`S5` 可并行双审（规范审 + 验收审，`--role` 不同）。
- 返工用 `--rework`，每条链最多 2 次，超限 exit 5 → `escalation.md` §2。

## 结束

- `jobs-ctl report <job_dir>` 收尾。
