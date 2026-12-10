# Jobs 设计原则与取舍（Design Notes）

记录已做过的取舍，避免后续把已否决的复杂度引回运行时。

## 1. 4 协议态 + 精简默认基线，而非内置专家角色
内置研发角色会让非研发任务无法复用，并与外部专家 Skill 冲突；完全无基线则预设流程容易走过场。折中：`worker.md` §6 保留领域无关的 4 行基线，挂载 `role_ref` 时让位，且烘焙进槽位，零读盘。

## 2. 零拷贝交接 + 无窄例外
允许调度者"顺手改一个小文件"，边界会滑坡成调度者自己读码改码。交接只传路径。为让调度者在不读正文的前提下仍能推进，保留两个窄通道：`summary.md` 的 `STATUS` / `VERDICT` / `建议范围` 行（grep），以及脚本落盘的 `tmp/changed.txt`。

## 3. 交付物与状态报告分离（`output.md` vs `summary.md`）
盲审要读的方案/问题清单，与执行者的自检结论不能在同一个文件。`output.md` 是可被盲审读取的交付物；`summary.md` 是状态报告，`blind` 任务永不读它。`exec` 的交付物是代码改动，不另写 `output.md`。

## 4. 不并行 `exec`
并行写需要批级快照、范围并集校验、集成收口；`verify` 以单 Task 快照差集判越权，并行 exec 会互相误报。只读任务并行即可满足 `council` 与双审；需要真并行写，用 `git worktree` 开独立 Job。

## 5. 派发前即时快照
多轮 `exec` 后工作区已含前序合法改动，不能用 Job 初始化基线校验后续任务。`task-init` 采集 `snap-pre.json`，`verify` 比对差集；快照用 `git status -z` 且 `quotePath=false`（含中文路径，且不被 `trim` 吃掉首字符）。测试/构建产物用 `ignore.txt` 豁免，豁免是调度者的显式记录而非静默放行。

## 6. 门禁分层与退出码
`verify`（2 越权 / 3 结果不合规）、`check-brief`（4 派发前拦截：锁定字段、范围、盲审隔离、≤20 行）、`task-init --rework-of` 与 `resume`（5 熔断）。计数由文件系统推导，不依赖调度者记忆，上下文压缩后仍有效。

## 7. 一套返工口径
`dev-pipeline` 的设计修订 / 修复轮 / 回头上限 / `r_base` 合并为一个概念：返工链深度（`返工自` 字段）。设计受阻回路只是"对 design 的一次返工"，计入同一上限。

## 8. 有意不带回的能力
TDD / 逐片 / 规范审查开关矩阵、`r_base` 锚点、cross-review、片级验收、`check-scope` 的设计改动清单比对。它们绑定研发领域，与"领域无关协议层"冲突；需要时用 `role_ref` 或外部 workflow 扩展。

## 9. 与 dev-pipeline / outsource 的关系
`jobs` 由两者合并而来，运行时互斥（`SKILL.md` 铁律 6）。槽位命名为 `jobs-*`，不与 `pipeline-*` 冲突；若 `jobs` 取代两者，旧 skill 应标 deprecated，避免三个调度 skill 同时被触发。
