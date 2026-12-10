# Jobs 回归推演清单（Dry-Run Scenarios）

修改协议、预设流程或 `jobs-ctl.mjs` 后，按以下场景推演调度者行为，确保状态流转与门禁无漏洞：

1. **S1 单点任务（零额外加载）**：
   - 仅读 `SKILL.md` → `init` → `task-init --profile explore` → 内联 `brief.md` 派发 → `verify` → 1 行汇报。确认主调度者未读源码、未加载 `composition.md`。
2. **S2 完整预设闭环（`full-cycle`）**：
   - `T01(explore)` → `T02(design)` → `T03(review, blind)`。确认 `T03` 仅收到原始需求与 `T02` 方案路径，**未收到** `T02/summary.md` 自检结论；`T03` 返回 `PASS` 后停在人工检查点等待确认。
3. **S3 盲审返工与上限熔断**：
   - `exec-verify` 中 `T02(review)` 连续 2 次返回 `REJECT`。确认第 2 轮返工仍未通过后立即触发 `escalation.md` 停点升级，不无限循环。
4. **S4 越权拦截与安全红线**：
   - `explore` 或 `exec` 修改了 `brief.md` 范围外文件。确认 `jobs-ctl.mjs verify` 返回非零退出码（exit 2），调度者**不采信结果且不自行执行 `git checkout`**，停下呈报用户。
5. **S5 长任务中断与断点接续**：
   - 子智能体返回 `PARTIAL`（或旧会话 `status` 存在 `RUNNING`）。确认调度者**不重跑 `task-init`**（保留原 `snap-pre.json`），派发新实例并附加 `接续` 约束；接续 ≥2 次仍未完成则熔断汇报。
6. **S6 槽位未安装回退**：
   - 宿主环境未运行 `jobs-ctl.mjs install` 时，调度者退回通用子智能体并在派发块额外注入 `protocol/worker.md` 路径；若连通用子智能体都不可用，停下提示用户。
7. **S7 并行扇出与知识隔离**：
   - `council` 预设并发 3 个 `review` Task。确认均附加 `并行` 约束，互不修改既有 `knowledge/` 文件，全部 `verify` 通过后再派发 `T04(design)` 汇合。
