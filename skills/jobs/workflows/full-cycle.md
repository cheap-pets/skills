# 预设流程：full-cycle（全周期闭环）

适用：跨多模块/多主题的复杂任务、高风险改造，需要「探索 → 方案 → 盲审 → 确认 → 执行 → 独立验收」。

## 前置
- `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow full-cycle`，仅在完成判据模糊或存在关键分叉时按 `SKILL.md` 发起一次启动澄清。
- 需求边界极清晰时，经用户同意可跳过 `S1`。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 探索 | `explore` (`executor`) | 目标上下文/源码 | 本轮 explore 的 `output.md`, `knowledge/` | `DONE` -> `S2`；`BLOCKED` -> 停点 | `resume <= 2` | 停点汇报 |
| `S2` 设计 | `design` (`primary`) | 需求 + 最新 explore 的 `output.md`（如有） | 本轮 design 的 `output.md`（方案）、`summary.md` 的 `建议范围` | `DONE` -> `S3` | 设计链 `返工 <= 2` | 停点升级 |
| `S3` 方案盲审 | `review` (`peer`, `blind`) | 原始需求 + 最新 design 的 `output.md` | 本轮 review 的 `output.md`, `VERDICT` | `PASS` -> 人工检查点；`REJECT` -> `S2`（`--rework-of` 本轮被打回的最新 design Task，参考输入本轮 review 的 `output.md`） | 同设计链 | 停点升级 |
| `S4` 执行 | `exec` (`primary`) | `latest-approved-design/output.md`（最近一次通过 `S3` 盲审且经人工确认的 design）+ 其 `建议范围` | 范围内文件 + 本轮 exec 的 `summary.md` | `verify` exit 0 & `DONE` -> `S5`；exit 2 -> 停点；`BLOCKED(设计缺口｜前提不成立)` -> `S2`（design 返工，`--rework-of` 最新 design Task，参考输入含本轮 exec 的 `summary.md`；修订后重过 `S3` 与人工确认，再建新 exec 并 `--rework-of` 最新 exec Task）；`BLOCKED(超范围｜需确认)` -> 停点 | `resume <= 2` | 停点汇报 |
| `S5` 独立验收 | `review` (`peer`, `blind`) | 原始需求 + `latest-approved-design/output.md` + 最新 exec 的 `tmp/changed.txt` | 本轮 review 的 `output.md`, `VERDICT` | `PASS` -> 结束；`REJECT` -> `S4`（exec 返工，`--rework-of` 本轮被打回的最新 exec Task，参考输入本轮 review 的 `output.md`） | 执行链 `返工 <= 2` | 停点升级 |

## 检查点与特殊规则
- **人工检查点**：`S3` `PASS` 后向用户呈报 `latest-approved-design/output.md` 与对应 `建议范围`，确认后才进 `S4`；设计因 `BLOCKED` 回路修订后同样更新并呈报最新修订版重新确认。
- **防锚定**：`S3` 不得获得任何 design 的 `summary.md`；`S5` 不得获得任何 exec 的 `summary.md`（`check-brief` 拦截）。
- **并行扩展**：`S1` 可拆为多个并行 `explore`；`S5` 可并行双审（规范审 + 验收审，不同 `role_ref`），均需带 `--parallel`。

## 结束
- 按 `references/escalation.md` §4 收尾。
