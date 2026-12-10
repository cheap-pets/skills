# 预设流程：plan-review（方案独立盲审）

适用：用户已有设计方案、技术规格、商业计划或评审材料，只需独立盲审并按需修订。

## 前置
- `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow plan-review`。
- 待审方案路径写入 `brief.md` 的「参考输入」（大段材料写 `input.md`）。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 补探（可选） | `explore` (`executor`) | 待审方案引用的上下文 | 本轮 explore 的 `output.md` | `DONE` -> `S2` | `resume <= 2` | 停点汇报 |
| `S2` 独立盲审 | `review` (`peer`, `blind`) | 最新待审方案（首轮为原方案，修订后为最新 `S3` design 的 `output.md`）+ 最新 explore 的 `output.md`（如有） | 本轮 review 的 `output.md`, `VERDICT` | `PASS` -> 结束；`REJECT` 且仅评审 -> 结束汇报；`REJECT` 且需修订 -> 询问用户后转 `S3` | 同 `S3` | 停点升级 |
| `S3` 方案修订 | `design` (`primary`) | 上轮待审方案 + 本轮 `review` 的 `output.md` | 本轮 design 的 `output.md`（修订版） | `DONE` -> `S2`（派**新** `peer` 实例复核本轮最新修订版） | 修订链 `返工 <= 2`：首次修订 `--rework-of` 指向触发它的 `review`，之后指向上一次最新修订 design | 停点升级 |

## 检查点与特殊规则
- 需多维度独立评审（如架构 + 安全）时，`S2` 可并行多个 `review`（带 `--parallel` 并注明 `并行`），绑定不同 `role_ref`。

## 结束
- 汇总最终 `VERDICT`、分级问题清单与最新修订稿路径（如有）。
