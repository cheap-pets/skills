# 预设流程：council（多视角并行评估与汇合）

适用：需要多个不同专家视角并行调研、评审或头脑风暴，最终综合裁决产出一份统一结论（Fan-out / Fan-in）。

## 前置
- 运行 `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow council`
- 确定 `N` 个独立视角及其对应的外部 `role_ref`（或角色定位）。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 并行扇出 | `explore` 或 `review`（× N 并行） | 议题输入（`input.md`） | `T01..TN/summary.md` | 全部 `verify PASS & DONE` -> `S2`；部分失败 -> 接续或汇报 | `resume <= 2` | 停点汇报 |
| `S2` 汇合裁决 | `design` (`primary`) | `T01..TN/summary.md` 路径列表 | `T_join/summary.md`（综合结论） | `DONE` -> 结束 | `resume <= 2` | 停点汇报 |

## 检查点与特殊规则
- `S1` 必须在同一条消息中并发派发，且全部附加 `并行` 约束（禁止修改既有 `knowledge/` 文件）。

## 结束
- 向用户呈现 `T_join/summary.md` 的核心共识、分歧裁决与建议下一步。
