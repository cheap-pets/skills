# Jobs 设计原则与取舍（Design Notes）

记录已做过的取舍，避免后续把已否决的复杂度引回运行时。

## 1. 4 协议态 + 精简默认基线，而非内置专家角色
内置研发角色会让非研发任务无法复用，并与外部专家 Skill 冲突；完全无基线则预设流程容易走过场。折中：`worker.md` §6 保留按任务相关性触发的 4 行默认基线，挂载 `role_ref` 时让位；烘焙进槽位后，已安装槽位无需额外读取 Worker 协议文件（协议正文仍占固定上下文，`role_ref` 与任务输入按需加载）。

## 2. 零拷贝交接 + 无窄例外
允许调度者"顺手改一个小文件"，边界会滑坡成调度者自己读码改码。交接只传路径，知识文件也由调度者按需筛选写入 `brief.md`「参考输入」，避免 Worker 全量扫描。为让调度者在不读正文的前提下仍能推进，保留两个窄通道：`summary.md` 的 `STATUS` / `VERDICT` / `建议范围` 行（grep），以及脚本落盘的 `tmp/changed.txt`。

## 3. 交付物与状态报告分离（`output.md` vs `summary.md`）
盲审要读的方案/问题清单，与执行者的自检结论不能在同一个文件。`output.md` 是可被盲审读取的交付物；`summary.md` 是状态报告，`blind` 任务永不读它。`exec` 的交付物是代码改动，不另写 `output.md`。

## 4. 不并行 `exec`
并行写需要批级快照、范围并集校验、集成收口；`verify` 以单 Task 快照差集判越权，并行 exec 会互相误报。只读任务并行即可满足 `council` 与双审；需要真并行写，用 `git worktree` 开独立 Job。

## 5. 派发前即时快照与 `.jobs/` 保护
多轮 `exec` 后工作区已含前序合法改动，不能用 Job 初始化基线校验后续任务。`task-init` 采集初始快照，`check-brief` 通过后刷新最终 `snap-pre.json`（涵盖调度者对 `brief.md` 和 `INDEX.md` 的更新），`verify` 比对差集并校验 `HEAD`/分支未变。快照用 `git status -z` 且 `quotePath=false`（含中文路径，且不被 `trim` 吃掉首字符），并对 `.jobs/` 做显式遍历（兼容 `.gitignore`），只豁免当前 Task 目录与允许写入的 `knowledge/`。`ignore.txt` 与默认忽略项仅豁免未跟踪的测试/构建产物，已跟踪文件一律进入越权判定。

## 6. 门禁分层与退出码
门禁本质是“协议约束 + 事后确定性越权检测”，并非操作系统级 ACL；高风险隔离仍依赖 `git worktree` 或宿主沙箱。`task-init` 落盘 `tmp/task.json` 作为不可变元数据基准：`check-brief`（4）与 `verify`（2 越权 / 3 结果不合规）均以此校验锁定字段与权限；`task-init --rework-of` 与 `resume`（5）负责熔断。计数由文件系统推导，上下文压缩后仍有效。

## 7. 一套返工口径
`dev-pipeline` 的设计修订 / 修复轮 / 回头上限 / `r_base` 合并为一个概念：返工链深度（`返工自` 字段）。设计受阻回路只是"对 design 的一次返工"，计入同一上限。

## 8. 有意不带回的能力
TDD / 逐片 / 规范审查开关矩阵、`r_base` 锚点、cross-review、片级验收、`check-scope` 的设计改动清单比对。它们绑定特定研发流程，与"领域可扩展协议层"定位冲突；需要时用 `role_ref` 或外部 workflow 扩展。

## 9. 与 dev-pipeline / outsource 的关系
`jobs` 由两者合并而来，运行时互斥（`SKILL.md` 铁律 6）。槽位命名为 `jobs-*`，不与 `pipeline-*` 冲突；若 `jobs` 取代两者，旧 skill 应标 deprecated，避免三个调度 skill 同时被触发。
