# Jobs 回归推演清单（Dry-Run）

脚本行为由 `scripts/jobs-ctl.test.mjs` 自动覆盖；本清单推演**调度者、工作流语义与 Worker 协议行为**。

1. **单点任务**：只读 `SKILL.md` → `init` → `task-init --profile explore ...` → 只给 Task 目录路径派发 → `verify` → 一行汇报。确认未读源码、未加载 `composition.md`、没有手写 `INDEX.md`。
2. **full-cycle 主路径与设计返工连续性**：`T01 explore → T02 design → T03 review(blind)`。若 `T03` `REJECT`，`T06 design --rework` 自动以 `T02` 为父，经 `T07 review` `PASS` 后，人工检查点与 `S4` 的 `--refs` / `--scope-from` 指向 **最新通过的 `T06`**，而非 `T02`。
3. **返工熔断**：`exec-verify` 中 review 连续 `REJECT`。第 1、2 次 `--rework` 成功；第 3 次 `task-init` exit 5，调度者不创建 Task，给出追加/接受/终止三选一。
4. **越权拦截**：exec 改范围外已有文件 → `verify` exit 2；只读任务改文件 → exit 2；范围外新增未跟踪文件 → exit 0 且带 `!` 行。确认调度者不采信、不 `git checkout`，按 escalation §2 呈报。
5. **中断与接续**：子智能体无 `summary.md` 返回 → `verify` exit 3（已先确认无越权并刷新 `tmp/changed.txt`）→ 重派同一 Task 目录并追加 `接续`（或续跑原实例），不重跑 `task-init`；仍失败则停下汇报。
6. **并行只读**：`council` 连续 `task-init` 3 个 explore，同一条消息派发并注明 `并行`；每个 Task 各自 `verify`，互不误报；汇合用 `design --refs T01,T02,T03`。
7. **正常 exec 路径**：范围内改动 → `verify` exit 0，`tmp/changed.txt` 生成；review 的 `--refs` 引用 `Txx:tmp/changed.txt` 而非 exec 的 `summary.md`（引用后者会被 `task-init` 拒绝）。
8. **设计受阻与诊断返工回路**：
   - `full-cycle` `S4` exec 返回 `BLOCKED(设计缺口)` → design `--rework`（refs 含 `Txx:summary.md`）→ 重过 `S3` 与人工确认 → exec `--rework` 使用最新 design；
   - `diagnose-fix` `S2` exec 返回 `BLOCKED(前提不成立)` → explore `--rework` → 新 exec 的 `--scope-from` 指向最新 explore；
   - `plan-review` `S3` 首次修订：`--rework` 以触发它的 review 为父。
9. **用户指定槽位**：用户指定 `reviewer` 等自定义名称时，`task-init --slot reviewer` 原样记录并直接派发；用户指定其他内置槽位时也不得按 profile 拦截，例如 `design --slot peer` 应成功。槽位选择不改变 profile 的权限与隔离；`profile: review` 无论使用默认、其他内置还是自定义槽位，都必须创建全新独立实例，不得复用被审任务的执行实例或上下文；blind 隔离与盲审输入限制仍生效。若所选槽位自身工具能力不足，说明限制，不静默替换。
10. **输入保护**：用户贴入长日志 → `--input -` 写入 `input.md`，调度者不读不转述；`exec` 的范围来源只能是用户点名或 `--scope-from`，否则先派 `explore`。
11. **长期知识库**：项目 AGENTS.md 约定了知识库目录 → `init --allow <目录>`；worker 按项目规则读写，并行 worker 不写；盲审 worker 不读 `.jobs/` 内未列出的文件。
12. **会话级知识主路径**：`T01 explore` 写 `findings.md` 并返回 → `verify` 输出 `知识待沉淀: T01` → 调度者在派发下一任务（如 `T02 design`）的同一条消息里附带 `jobs-ctl curate`（`T03-curate`，默认 `primary`）→ 两者并行。确认调度者未读 `findings.md` / `knowledge/`；`T03` `verify` exit 0 后 `KNOWLEDGE.md` 出现新文章，再运行 `curate` 报“无待沉淀”。
13. **curate 边界**：① 返回 `PARTIAL` 不记账，下次重取，同批失败 2 次放弃且不打断用户；② 与 `exec` 并行时，curate 的 `verify` 不因 exec 的工作区改动误报 exit 2；③ 已有进行中的 curate 时，`curate` 拒绝再建（exit 4）；④ review（blind）的 brief 不含 `KNOWLEDGE.md` / `findings.md`；⑤ `--rework` 不以 curate Task 为父。
14. **知识使用**：有 `KNOWLEDGE.md` 时 worker 只按「范围」读命中文章；抽查 `路径#符号` 失效 → 写 `失效` 条目 → 下一次 curate 改写文章。无知识时 brief 不含任何知识引用（零成本）。
