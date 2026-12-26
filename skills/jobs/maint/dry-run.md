# Jobs 回归推演清单（Dry-Run）

脚本行为由 `scripts/jobs-ctl.test.mjs` 自动覆盖；本清单推演**调度者、工作流语义与 Worker 协议行为**。

1. **单点任务**：只读 `SKILL.md` → `init` → `task-init --profile explore ...` → 只给 Task 目录路径派发 → `verify` → 一行汇报。确认未读源码、未加载 `composition.md`、没有手写 `INDEX.md`。
2. **full-cycle 主路径与设计返工连续性**：`T01 explore → T02 design → T03 review(blind)`。若 `T03` `REJECT`，`T06 design --rework` 自动以 `T02` 为父，经 `T07 review` `PASS` 后，人工检查点与 `S4` 的 `--refs` / `--scope-from` 指向**最新通过的 `T06`**。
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
11. **长期知识库**：项目 AGENTS.md 约定了知识库目录 → worker 按项目规则读取；写入须由当前 Task 的 brief 权限/范围明确允许，并行 worker 不写。`init --allow` 只豁免 verify diff，不授予写权限；盲审 worker 不读 `.jobs/` 内 brief 未列出的文件。
12. **会话级知识主路径**：`T01 explore` 在自己的 Task 目录写 `findings.md` 并返回 → `verify` 输出待沉淀提示 → 调度者随下一次只读 Task 派发附带 `jobs-ctl curate`（默认 `executor`，可用 `--slot primary` 覆盖）→ curate 与只读 Task 并行。确认 worker 可写自己的 `findings.md`、调度者不读 findings/knowledge；curate `DONE` 并经 `verify` 后索引更新、findings 按哈希记账。
13. **curate 边界**：① 单条证据不足时在 `output.md` 标明「未采纳」及来源，整批可 `DONE` 并记账；仅整批未处理完才 `PARTIAL`，不记账并重提；同批两次未完成后放弃；② 每条来源均说明归档去向或舍弃原因；③ curate 只与只读 Task 并行，写入 `.jobs/` 不触发源码 diff，源码改动或 HEAD 变化须 exit 2；④ 已有进行中的 curate 时拒绝再建；⑤ blind review 不注入 `KNOWLEDGE.md` / `findings.md`；⑥ `--rework` 不以 curate Task 为父。
14. **知识使用与更新**：brief 注入索引和待沉淀 findings refs（不按范围过滤）；worker 按「范围」读取命中文章，不读未命中正文；跨模块文章列出多个适用路径，涉及构建/测试/运行环境时读取 `env` 文章。目标文章已被合并/删除时跳过。worker 抽查关键 `路径#符号` ≤3 处并遵守版本/配置/部署条件。发现失效时写明文章/条目与原因；下次 curate 只修订失效陈述。无知识时 brief 不含知识引用。
15. **`review` 问题索引与纯路径呈报**：`review` `DONE` 且存在问题时在 `output.md` 顶部写平铺 `## 问题索引`（`B1/M1/Mi1/U1` 与后文一致），`summary.md` 结论与回传不重复列条目；`verify` 输出 `输出=<relPath>` 与全量索引（`PARTIAL`/`BLOCKED` 与非 `review` 不提取）。调度者不整篇读 `output.md`，逐 Task 一行汇报勿复抄索引，检查点/收尾按需转述一次；局部返工仅传 `--refs <review Txx>` 并在 `--done` 注明 ID；仅剩 `[既有]` 的 `REJECT` 不返工、交用户取舍并 `note` 记录；`full-cycle` 人工检查点、`plan-review` / `council` 结束按纯路径 + `summary.md` 结论（及索引）汇报；`design` 的 `建议范围` 写入 `summary.md`。
16. **盲审复审**：`plan-review` 首审 `REJECT` → design `--rework` → 复审 `--refs` 含需求、新版、上版、上轮 review，`--done` 写 `复审 上轮=Txx`。确认 worker 自行比对增量、已穷尽且未受影响项仅抽查；「抽样」判据通过不记 `UNVERIFIED`；brief 含先前 `- env:` 行与上轮 `tmp/verify/`，不含 `summary.md` / `findings.md` / `KNOWLEDGE.md`。
