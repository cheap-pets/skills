# Jobs 回归推演清单（Dry-Run）

脚本行为由 `scripts/jobs-ctl.test.mjs` 自动覆盖；本清单推演**调度者与 Worker 协议行为**。

1. **单点任务**：只读 `SKILL.md` → `init` → `task-init --profile explore` → 填 brief → `check-brief`（刷新快照）→ 内联派发 → `verify` → 一行汇报。确认未读源码、未加载 `composition.md`。
2. **full-cycle 主路径**：`T01 explore → T02 design → T03 review(blind)`。确认 `T03` 的 brief 只含需求与 `T02/output.md`（含 `summary.md` 引用时 `check-brief` exit 4）；`PASS` 后停在人工检查点，呈报 `output.md` 路径与 `建议范围`。
3. **盲审返工熔断**：`exec-verify` 中 review 连续 `REJECT`。第 1、2 次各建一个 `--rework-of` 返工 Task；第 3 次 `REJECT` 后 `task-init --rework-of` 返回 exit 5，调度者不创建 Task，给出追加/接受/终止三选一。
4. **越权拦截**：exec 改了范围外文件 → `verify` exit 2。确认调度者不采信、不 `git checkout`；若是未跟踪的测试产物，追加 `ignore.txt` 后重跑 `verify --sync-ignore`。
5. **中断与接续**：子智能体无 `summary.md` 返回 → `verify` exit 3 → 再 `verify` 确认无越权 → `resume`（1/2）→ 派新实例 + `接续`，不重跑 `task-init`；第 3 次 `resume` exit 5 熔断汇报。
6. **槽位未安装回退**：退回通用子智能体并注入 `protocol/worker.md` 路径；连通用子智能体都不可用则停下提示用户。
7. **并行只读与知识隔离**：`council` 并发 3 个 `explore`（或 `review`），`task-init` 均带 `--parallel` 并附 `并行`，只新建 `knowledge/` 文件；全部 `verify` 通过后派 `design` 汇合，输入为各 `output.md` 路径。
8. **正常 exec 路径**：范围内改动 → `verify` exit 0，`tmp/changed.txt` 生成；review 的 brief 引用该文件而非 exec 的 `summary.md`。
9. **设计受阻回路**：`S4` exec 返回 `BLOCKED(设计缺口)` → 新建 design 返工 Task（含 exec 的 `summary.md` 路径）→ 重过 `S3` 与人工确认 → exec 返工。确认计入同一返工上限。
10. **输入保护**：用户贴入长日志 → 写 `input.md`，调度者不读不转述；`exec` 的 `范围` 来源只能是用户点名、知识、探索结果或 `建议范围`，否则先派 `explore`。
11. **互斥**：激活期间用户点名 `dev-pipeline` / `outsource` → 停下询问是否切换，不并用。
12. **知识按需消费与盲审隔离**：常规任务由调度者筛选少量相关 `knowledge/` 路径填入 `brief.md`「参考输入」，Worker 不默认扫描 `INDEX.md` 或 `ls knowledge/`；`blind review` 任务严禁读取 `INDEX.md` 知识节及未列入 `brief.md` 的知识文件。
