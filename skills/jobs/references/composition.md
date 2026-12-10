# 多智能体组合原语（Composition）

`jobs` 不内置业务流水线；复杂协作由 `T01, T02…` 原子 Task 按以下拓扑组合。调度者**不在 Task 之间搬运长文本**，只在 `brief.md` 传路径。

## 1. 串行依赖链
- 适用：后一步依赖前一步产物（如 `explore → design → exec`）。
- `T01` 经 `verify` 通过后，调度者在 `T02/brief.md` 的「参考输入」填 `tasks/T01-<slug>/output.md`（以及由调度者按需筛选的少量高相关 `knowledge/*.md`）。`exec` 的 `范围` 取自 design 的 `建议范围`（grep `summary.md` 该行）。

## 2. 并行扇出与汇合
- **仅限只读任务**（`explore` / `review` / `design`）可并行：`task-init` 传入 `--parallel --batch <id>`，待全批成员初始化完成后**一次执行** `check-brief <job_dir> <T01> <T02> ...` 联合封存，再于同一条消息派发并追加约束 `并行`（并行成员不写 `knowledge/`，避免同名竞争，由汇合任务统一沉淀；全部返回后用 `verify <job_dir> --batch <id>` 统一验权）。`exec` 永不并行；确需同时改不同模块，用 `git worktree` 分别开独立 Job。
- 汇合：结论简单则调度者直接汇总；需综合则新建 `design` Task，把各路 `tasks/T0k/output.md` 路径填入「参考输入」，由 `primary` 产出裁决。

## 3. 盲审与返工闭环
- 审查/验收必须是 `review`（blind + `peer` 全新实例）。`brief` 只传：原始需求或规格、待审产物路径（design 的 `output.md`；exec 的 `tmp/changed.txt` 与原始需求）。**严禁**传任何 `summary.md` / `progress.md` / 执行者自检及未列入的全局知识——`check-brief` 会拦截。
- **返工口径（全文唯一）**：一次返工 = 一个带 `--rework-of <本轮被打回的最新同类产出 Task>` 的新 Task，必须形成连续父链（如 `T01 → T03(--rework-of T01) → T05(--rework-of T03)`），严禁重复指向最初 Task（脚本会拦截同父分叉）；`design` 与 `exec` 各自维护独立返工链。最多 **2 次返工**，第 3 次 `REJECT` 后不再创建返工（`task-init` 返回 exit 5），按 `escalation.md` §2 升级。无产出 Task 可指（如 `plan-review` 首次修订）时，`--rework-of` 指向触发它的 `review` Task。
- 流转：`PASS` → 下一阶段；`REJECT` → 新建返工 Task（`exec` 或 `design`），「参考输入」填该 `review` 的 `output.md`；完成后派**新的** `review` 实例。
- **设计受阻回路**：`exec` 返回 `BLOCKED(设计缺口|前提不成立)` → 新建 `design` 返工 Task（`--rework-of` 最新 design Task，参考输入含该 exec 的 `summary.md`），计入设计返工链上限；修订后重新盲审、重新人工确认，再派 `exec` 返工（`--rework-of` 最新 exec Task）。

## 4. 速查

| 诉求 | 拓扑 |
|---|---|
| 单点调研 / 小改 | `explore` 或 `exec` 1 个 Task |
| 方案 + 独立评审 | `[explore] → design → review` |
| 多视角评估 | `explore｜review × N 并行 → design 汇合` |
| 完整开发与验收 | `explore → design → review → exec → review`（终审可并行双审：规范审 + 验收审） |
