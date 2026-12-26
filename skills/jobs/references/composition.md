# 自由组合（Composition）

`jobs` 不内置业务流水线；复杂协作由 `T01, T02…` 原子 Task 按以下拓扑拼装。调度者只在 brief 里传路径，不搬运长文本。

1. **串行依赖链**：后一步依赖前一步产物时，`--refs` 填上游 `Txx`；`exec` 的范围用 `--scope-from <最新 design/explore Txx>`。
2. **并行扇出与汇合**：仅限只读任务（`explore` / `review` / `design`）；连续 `task-init` 后在同一条消息派发并注明 `并行`，全部返回后逐个 `verify`。汇合：仅凭 1 行回传/`summary.md` 即可汇总时直接汇总；需综合多份 `output.md` 则新建 `design` Task，`--refs` 填各路 `Txx`。`exec` 永不并行，需同时改不同模块时用 `git worktree` 分别开独立 Job。
3. **盲审与返工闭环**：
   - 审查/验收必须是 `review`（blind + 独立子智能体；默认使用 `peer`）。refs 只给原始需求或规格与待审产物（design 用 `Txx`；exec 用 `Txx:tmp/changed.txt`），`task-init` 会拦截 `summary.md` 等。首审仅对总体大且同质的判据在 `--done` 标「抽样」。复审另给上轮 review 与上版产物（exec 传全部相关 `changed.txt`），`--done` 写 `复审 上轮=Txx`，不转述结论。
   - `REJECT` → `task-init --rework` 新建同类 Task（refs 填该 review 的 `Txx`；局部返工仅在 `--done` 列需修 ID，不抄明细），完成后派**新的** review。每条返工链最多 2 次，超限 exit 5。
   - **设计受阻回路**：`exec` 返回 `BLOCKED(设计缺口|前提不成立)` → design `--rework`（refs 含 `Txx:summary.md` 指向该 exec）；修订后重新盲审、重新人工确认，再 exec `--rework`。
