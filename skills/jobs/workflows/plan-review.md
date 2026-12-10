# 预设流程：plan-review（方案独立盲审）

适用：用户已有设计方案、技术规格、商业计划或评审材料，只需独立盲审并按需修订。

## 前置
- 运行 `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow plan-review`
- 将待审方案路径写入 `brief.md`（大段材料写入 `input.md`）。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 补探（可选） | `explore` (`executor`) | 待审方案引用的上下文 | `T01/summary.md` | `DONE` -> `S2` | `resume <= 2` | 停点汇报 |
| `S2` 独立盲审 | `review` (`peer`, `blind`) | 待审方案 + `T01` 事实（如有） | `T02/summary.md` | `PASS` -> 结束；`REJECT` 且仅评审 -> 结束汇报；`REJECT` 且需修订 -> 询问或转 `S3` | `loop <= 2` | 停点升级 |
| `S3` 方案修订 | `design` (`primary`) | 原方案 + `T02/summary.md` | `T03/summary.md`（修订版） | `DONE` -> `S2`（派新 `peer` 实例复核） | `loop <= 2` | 停点升级 |

## 检查点与特殊规则
- 若需多维度独立评审（如架构 + 安全），`S2` 可在同一消息并发多个 `review` Task（注明 `并行`）并绑定不同 `role_ref`。

## 结束
- 汇总最终 `PASS / REJECT` 结论、分级问题清单及修订稿路径（如有）。
