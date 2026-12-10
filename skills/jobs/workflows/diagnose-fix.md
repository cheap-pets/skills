# 预设流程：diagnose-fix（根因定位与修复复验）

适用：复杂、跨模块、间歇性或此前多次尝试失败的问题排查与修复。

## 前置
- `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow diagnose-fix`。
- 复现步骤/报错日志写入首轮 explore Task 的 `input.md`（如 `tasks/T01-.../input.md`）。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 只读定位 | `explore` (`primary` / `executor`) | `input.md` + 目标上下文 | 本轮 explore 的 `output.md`, `knowledge/` | 根因唯一且范围明确 -> `S2`；多个互斥根因/需改公共契约 -> 停点确认 | 定位链 `返工 <= 2` | 停点汇报 |
| `S2` 限权修复 | `exec` (`primary`) | `latest-explore/output.md`（定位链最近一次被接受的 explore）+ 最小 `范围` | 范围内文件 + 本轮 exec 的 `summary.md` | `verify` exit 0 & `DONE` -> `S3`；exit 2 -> 停点；`BLOCKED(前提不成立)` -> `S1`（explore 返工，`--rework-of` 最新 explore Task，参考输入含本轮 exec 的 `summary.md`；重新定位后再建新 exec 并 `--rework-of` 最新 exec Task）；其余 `BLOCKED` -> 停点 | `resume <= 2` | 停点汇报 |
| `S3` 独立复验 | `review` (`peer`, `blind`) | 原始复现条件 + 最新 exec 的 `tmp/changed.txt` | 本轮 review 的 `output.md`, `VERDICT` | `PASS` -> 结束；`REJECT` -> `S2`（exec 返工，`--rework-of` 本轮被打回的最新 exec Task，参考输入本轮 review 的 `output.md`） | 执行链 `返工 <= 2` | 停点升级 |

## 检查点与特殊规则
- `S1` 不得顺手修改业务文件；`S3` 不得获得任何 exec 的 `summary.md`。

## 结束
- 汇总根因结论、改动文件与复验输出。
