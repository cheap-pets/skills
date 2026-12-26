# 预设流程：diagnose-fix（根因定位与修复复验）

适用：复杂、跨模块、间歇性或此前多次尝试失败的问题排查与修复。

## 前置

- `jobs-ctl init <job_dir> --workflow diagnose-fix`。
- 复现步骤/报错日志用 `--input -` 写入首轮 explore。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |
|---|---|---|---|
| `S1` 只读定位 | `explore` (`primary` / `executor`) | 复现 input + 目标上下文；`建议范围` 写入 summary | 根因唯一且范围明确 → `S2`；多个互斥根因/需改公共契约 → 停点确认 |
| `S2` 限权修复 | `exec` (`primary`) | 最新被接受的 explore `output.md` + `--scope-from` 该 explore | `DONE` → `S3`；exit 2 → 停点；`BLOCKED(前提不成立)` → `S1`（explore `--rework`，refs 含 `Txx:summary.md` 指向本轮 exec；重新定位后再 exec `--rework`）；其余 `BLOCKED` → 停点 |
| `S3` 独立复验 | `review` (`peer`) | 原始复现条件 + 最新 exec 的 `Txx:tmp/changed.txt` | `PASS` → 结束；`REJECT` → `S2`（exec `--rework`，refs 填本轮 review） |

## 检查点与特殊规则

- **复审**：`--refs` 另加上轮 review，并传全部相关 exec 的 `Txx:tmp/changed.txt`（返工清单只含本轮改动）；`--done` 写 `复审 上轮=Txx 增量=Txx`。
- `S1` 不得顺手修改业务文件；`S3` 不得获得任何 `summary.md`。
- 每条返工链最多 2 次，超限 exit 5 → `escalation.md` §2。

## 结束

- 汇总根因结论、改动文件与复验输出（`jobs-ctl report`）。
