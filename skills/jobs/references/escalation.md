# 异常、接续、停点与收尾（Escalation）

仅在**中断、门禁失败、硬停点或收尾**时加载。

## 1. 接续与重派
- **触发**：返回 `PARTIAL`；`verify` exit 3（无 `summary.md` / `DONE` 缺非空 `output.md` / 格式不合规）；恢复旧 Job 见 `RUNNING` 任务。
- **步骤**：① 先 `verify`（中断的 exec 可能已越权，exit 2 则走 §2）；② `jobs-ctl.mjs resume <job_dir> <Txx-slug>`（计数存于 `.control/<Txx-slug>/resume.count`，第 3 次 exit 5 熔断）；③ 派发**全新实例**，沿用原 Task 目录与已封存控制记录，**不重跑 `task-init` 或 `check-brief`**，追加约束写 `接续`。
- **格式不合规 / 调用失败**：先重派一次并指出问题；仍失败则停下汇报，调度者严禁代做。模型限流/过载不计入重派，稍后重试并告知用户。

## 2. 不可跳过的硬停点（暂停并呈报现状与选项；同一时点的问题合并为一次提问）
1. **越权（`verify` exit 2）**：列出违规清单（含越权路径、`.jobs/` 或 `.control/` 篡改、`HEAD`/分支变更、未封存或已封存 `brief.md` 被篡改）。若确为**未跟踪的**测试/构建产物 → 追加到 `ignore.txt` 后重跑 `verify --sync-ignore`；若涉及已跟踪文件变更、控制文件/`brief.md` 篡改或 `HEAD` 变化，严禁通过 `ignore.txt` 静默豁免，须让用户选「新建 Task 或放宽范围并记入 `decisions.md`」「派新 Task 清理」「用户手动还原」。调度者不自行 `git checkout`。
2. **需求歧义或设计分支**影响核心接口、数据结构、跨模块边界：先由用户拍板，再记 `decisions.md`。
3. **`BLOCKED(需确认)` / 破坏性或高危操作**：删数据、改生产配置、装核心依赖、改范围外关键文件。
4. **熔断（exit 5）**：返工或接续上限耗尽。统一三选一：① `追加 <n>`（记入 `decisions.md`；之后的 `task-init` 以 `JOBS_REWORK_MAX=<新上限>` 为前缀运行）；② `接受当前结果`（遗留问题记入 `decisions.md`，进入下一阶段或收尾）；③ `终止`（保留产物并收尾）。
5. **环境阻塞**：缺凭证、服务不可达、验证命令无法运行（含 `review` 返回 `BLOCKED(需确认)` 注明环境阻塞）。

## 3. 用户中途提出新要求
- 疑问或探讨语气（“能不能改成 X？”）→ 先直接回答，不派发。
- 明确的修改指令 → 先记 `decisions.md`，再新建 Task 承载；不口头让子智能体改，不静默放宽既有 Task 的范围。

## 4. 收尾汇报（≤15 行，无内容的项省略）
1. `jobs-ctl.mjs status <job_dir>` 核对最终状态。
2. 输出：
   - **Job 目录与基线**；
   - **Task 结果表**：`ID | 协议态 | 状态/VERDICT | 核心结论`，附返工次数；
   - **改动摘要**：`git diff --stat <INDEX 基线哈希>` 的结果（≤3 行，超出按目录归并）+ 一行提示「未提交改动可由用户 `git checkout -- <文件>` 还原（调度者不代做）」；无 git 时汇总各 Task 的 `产物路径`；
   - **新增知识**：`knowledge/` 清单，并提醒这是本次 Job 的临时沉淀，长期保留需用户决定是否晋升到项目文档；
   - **未验证与豁免项**：`UNVERIFIED`、`ignore.txt` 增项、被接受的遗留问题；
   - **遗留未决项**：`PARTIAL` / `BLOCKED` 任务。
