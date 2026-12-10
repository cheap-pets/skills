# 预设流程：full-cycle（全周期闭环）

适用：跨多模块/多主题的复杂任务、高风险改造，或需要「探索 → 方案 → 盲审 → 确认 → 执行 → 独立验收」的完整闭环。

## 前置
- 运行 `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow full-cycle`
- 若需求边界极其清晰，经用户同意可跳过 `S1` 直接从 `S2` 起步。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 探索 | `explore` (`executor`) | 目标上下文/源码 | `T01/summary.md`, `knowledge/` | `DONE` -> `S2`；`BLOCKED` -> 停点 | `resume <= 2` | 停点汇报 |
| `S2` 设计 | `design` (`primary`) | 需求 + `T01/summary.md` | `T02/summary.md`（方案） | `DONE` -> `S3` | `design_rev <= 2` | 停点汇报 |
| `S3` 方案盲审 | `review` (`peer`, `blind`) | 原始需求 + `T02` 方案路径 | `T03/summary.md` | `PASS` -> 人工检查点；`REJECT` -> `S2` | `review_loop <= 2` | 停点升级 |
| `S4` 执行 | `exec` (`primary`) | 冻结方案 + 声明 `范围` | 范围内文件 + `T04/summary.md` | `verify PASS & DONE` -> `S5`；越权 -> 停点 | `resume <= 2` | 停点汇报 |
| `S5` 独立验收 | `review` (`peer`, `blind`) | 原始需求/方案 + 实际改动 | `T05/summary.md` | `PASS` -> 结束；`REJECT` -> `S4` | `fix_loop <= 2` | 停点升级 |

## 检查点与特殊规则
- **人工检查点**：`S3` 通过后，向用户呈报方案路径与建议 `范围`，经确认后才进入 `S4`。
- **防锚定**：`S3` 严禁读取 `S2` 的自检推理；`S5` 严禁读取 `T04/summary.md`。
- **并行扩展**：`S1` 可拆分为多个只读 `explore` 并发；`S5` 可拆分为两个并发 `review`（如规范审 + 功能验收）。

## 结束
- 按 `references/escalation.md` 输出收尾总览，列出改动清单与新增 `knowledge/`。
