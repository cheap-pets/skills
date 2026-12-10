# 预设流程：council（多视角并行评估与汇合）

适用：需要多个专家视角并行调研、评审或头脑风暴，综合裁决为一份统一结论（Fan-out / Fan-in）。

## 前置
- `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow council`。
- 确定 `N` 个视角及各自 `role_ref`（或角色定位）；议题写入 `input.md`。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 并行扇出 | `explore` 或 `review` (× N 并行) | 议题 `input.md` | `T01..TN/output.md` | 全部 `verify` exit 0 & `DONE` -> `S2`；部分失败 -> 接续或汇报 | `resume <= 2` | 停点汇报 |
| `S2` 汇合裁决 | `design` (`primary`) | `T01..TN/output.md` 路径列表 | `T_join/output.md`（综合结论） | `DONE` -> 结束 | `resume <= 2` | 停点汇报 |

## 检查点与特殊规则
- `S1` 必须为每个 Task 传入 `--parallel --batch <id>`，全部初始化完成后一次执行 `check-brief <job_dir> <T01> ... <TN>` 联合封存，再于同一条消息并发派发并附 `并行`（不写 `knowledge/`，发现写入各自 `output.md`，由 `S2` 汇合统一沉淀）；全部返回后运行 `verify <job_dir> --batch <id>` 统一验收。若部分失败需接续，须先确认本轮所有成员均已返回再执行 `resume`。
- **协议态选用**：开放式多视角调研、方案探索与观点收集使用 `explore`；已有明确待审标的与核验标准、需给出 `PASS / REJECT` 结论的多维独立审查才使用 `review`。

## 结束
- 向用户呈现 `T_join/output.md` 的核心共识、分歧裁决与建议下一步。
