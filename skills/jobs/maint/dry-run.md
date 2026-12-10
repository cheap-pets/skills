# Jobs 回归推演清单（Dry-Run）

脚本行为由 `scripts/jobs-ctl.test.mjs` 自动覆盖；本清单推演**调度者、工作流语义与 Worker 协议行为**。

1. **单点任务**：只读 `SKILL.md` → `init` → `task-init --profile explore` → 填 brief → `check-brief`（一次性封存快照）→ 内联派发 → `verify` → 一行汇报。确认未读源码、未加载 `composition.md`。
2. **full-cycle 主路径与设计返工连续性**：`T01 explore → T02 design → T03 review(blind)`。若 `T03` `REJECT` 产生修订版 `T06 design(--rework-of T02)` 并经 `T07 review` `PASS`，确认人工检查点与 `S4 exec` 读取的是 **最新通过的 `T06/output.md` 与其 `建议范围`**，而非首轮 `T02`。
3. **盲审返工熔断**：`exec-verify` 中 review 连续 `REJECT`。第 1、2 次返工 `--rework-of` 分别指向最新 exec Task（形成连续链）；第 3 次 `REJECT` 后 `task-init --rework-of` 返回 exit 5，调度者不创建 Task，给出追加/接受/终止三选一。
4. **越权拦截与控制面防篡改**：exec 改范围外文件、篡改 `.control/` 控制文件或修改已封存 `brief.md` 扩大范围 → `verify` exit 2。确认调度者不采信、不 `git checkout`；若是未跟踪的测试产物，追加 `ignore.txt` 后重跑 `verify --sync-ignore`。
5. **中断与接续**：子智能体无 `summary.md` 返回 → `verify` exit 3 → 再 `verify` 确认无越权 → `resume`（1/2）→ 派新实例 + `接续`，不重跑 `task-init` 或 `check-brief`；第 3 次 `resume` exit 5 熔断汇报。
6. **槽位未安装回退**：退回通用子智能体并注入 `protocol/worker.md` 路径；连通用子智能体都不可用则停下提示用户。
7. **并行只读与强制批级验权**：`council` 并发 3 个 `explore`（或 `review`），`task-init` 均带 `--parallel --batch b1`，经 `check-brief <job_dir> T01 T02 T03` 一次联合封存后并发派发并附 `并行`（不写 `knowledge/`，发现写入各自 `output.md`）；全部返回后统一使用 `verify <job_dir> --batch b1` 验权，禁止逐个 Task 验权（单任务 `verify` 会拒绝并行 Task）；若部分成员中断，待全批返回后 `resume` 再执行批级复验，通过后派 `design` 汇合并统一沉淀知识。
8. **正常 exec 路径**：范围内改动 → `verify` exit 0，`tmp/changed.txt` 生成；review 的 brief 引用该文件而非 exec 的 `summary.md`。
9. **设计受阻与诊断返工回路**：
   - `full-cycle` 的 `S4` exec 返回 `BLOCKED(设计缺口)` → 新建 design 返工（`--rework-of` 最新 design，含 exec `summary.md`）→ 重过 `S3` 与人工确认 → 建新 exec（`--rework-of` 最新 exec）读取最新 design `output.md`；
   - `diagnose-fix` 的 `S2` exec 返回 `BLOCKED(前提不成立)` → `S1` explore 返工 → 新 `S2` exec 读取最新 explore `output.md`；
   - `plan-review` 的 `S3` 产出修订版 → 新 `S2` 盲审读取最新修订版 `output.md`。
10. **输入保护**：用户贴入长日志 → 写 `input.md`，调度者不读不转述；`exec` 的 `范围` 来源只能是用户点名、知识、探索结果或最新 design 的 `建议范围`，否则先派 `explore`。
11. **互斥**：激活期间用户点名 `dev-pipeline` / `outsource` → 停下询问是否切换，不并用。
12. **知识按需消费与盲审隔离**：常规任务由调度者筛选少量相关 `knowledge/` 路径填入 `brief.md`「参考输入」，Worker 不读取 `INDEX.md` 也不扫描 `knowledge/`；`blind review` 任务严格跳过全局知识发现，只读 `brief.md` 显式列出的路径。
