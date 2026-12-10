# 多智能体组合原语（Composition Patterns）

`jobs` 不内置固定业务流水线。所有复杂协作均由 `T01, T02, ...` 原子 Task 通过以下 4 种基础拓扑自由组合而成。主调度者负责维护依赖关系，**严禁在 Task 之间人工搬运长文本**（始终通过 `brief.md` 传递文件路径）。

---

## 1. 串行依赖链（Sequential Chain）

- **适用**：后一步依赖前一步的结论或产物（如 `explore -> design -> exec`）。
- **调度方式**：
  1. `T01` 完成并经 `jobs-ctl.mjs verify` 通过后，调度者只读其 ≤5 行回传确认成功。
  2. 初始化 `T02` 时，在 `T02/brief.md` 的「参考输入」中填入 `tasks/T01-<slug>/summary.md`（及涉及的 `knowledge/*.md` 路径），**不要把 `T01/summary.md` 全文贴进 `T02/brief.md`**。

## 2. 并行扇出与汇合（Fan-out / Fan-in）

- **适用**：多路独立调研、多视角并行评审、或互不重叠模块的同时修改。
- **扇出（Fan-out）条件**：
  - 多个 `explore` / `review` 任务可无条件并发；
  - 多个 `exec` 任务仅当「范围」路径**完全互斥**且无编译/构建先后依赖时才可并发。
- **派发操作**：在**同一条消息**中并发派发所有独立 Task，并在 `追加约束` 中统一标注 `并行`。
- **汇合（Fan-in）**：
  - 所有并行 Task 返回并各自通过 `verify` 后，若结论简单，调度者直接向用户汇总；
  - 若需要深度综合（如多路探索合成方案、多视角意见裁决），新建一个 `design` 协议态的 `Txx` 任务，将所有上游 `tasks/T01..T0k/summary.md` 路径填入其「参考输入」，由 `jobs-primary` 完成汇合产出。

## 3. 盲审与返工闭环（Review-Rework Loop）

- **适用**：高风险修改、关键设计方案或需要独立验收的交付物。
- **防锚定铁律**：
  1. 审查/验收任务必须使用 **`review` 协议态**（强制 `blind` 隔离 + `jobs-peer` 槽位全新实例）。
  2. `T_review/brief.md` 中**只能传入**原始目标规格（或设计文档路径）与待审产物/改动路径，**严禁传入**执行者 `T_exec` 的 `summary.md` 或自检结论。
- **返工流转**：
  - 若 `T_review` 返回 `PASS`：闭环结束，进入下一阶段或收尾。
  - 若 `T_review` 返回 `REJECT`：
    1. 检查闭环返工次数是否已达上限（默认 **最多 2 轮返工**，即 `exec -> review -> fix -> review`）。
    2. 未达上限：新建返工 Task（`exec` 或 `design`），在「参考输入」中传入 `T_review/summary.md` 路径，要求逐项修复其中的阻塞问题；完成后再次派发新的 `review` 实例盲审。
    3. 已达上限仍未通过：立即停止自动流转，按 `references/escalation.md` 升级给用户裁决。

## 4. 组合模式速查

| 场景诉求 | 推荐拓扑组合 |
|---|---|
| 单点调研 / 单点小改 | `explore` 或 `exec`（1 个 Task） |
| 方案出炉 + 独立评审 | `explore`（可选）→ `design` → `review`（`blind`） |
| 多视角深度评估 | `design`/`review` × N（并行扇出）→ `design`（Fan-in 汇合） |
| 完整开发与独立验收 | `explore` → `design` → `exec` → `review`（`blind`，必要时并行双审：规范审 + 验收审） |
