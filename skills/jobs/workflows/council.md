# 预设流程：council（多视角并行评估与汇合）

适用：需要多个专家视角并行调研或评审，综合裁决为一份统一结论。

## 前置

- `jobs-ctl init <job_dir> --workflow council`。
- 确定 `N` 个视角及各自 `--role`（或在 `--goal` 写明角色定位）；议题用 `--input -` 写入每个 Task，或放在一个文件里用 `--refs` 引用。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |
|---|---|---|---|
| `S1` 并行扇出 | `explore` 或 `review` × N | 议题 | 全部 `verify` exit 0 且 `DONE` → `S2`；部分失败 → 按 `escalation.md` §1 接续 |
| `S2` 汇合裁决 | `design` (`primary`) | `--refs T01,T02,...,TN` | `DONE` → 结束 |

## 检查点与特殊规则

- `S1`：连续 `task-init` 后在同一条消息派发并注明 `并行`；全部返回后逐个 `verify`。
- 协议态选用：开放式调研、方案探索、观点收集用 `explore`；已有明确待审标的与核验标准、需给 `PASS / REJECT` 的多维独立审查才用 `review`。

## 结束

- 汇报 `S2` 的 `summary.md` 结论与 `output.md` 路径（完整共识、分歧裁决与建议下一步见该文件）。
