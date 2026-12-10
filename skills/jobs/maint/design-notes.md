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

## 5. 控制面隔离、一次性封存与即时快照
Worker 可以写入本 Task 的产物与 `tmp/`，但不能触碰决定自身权限、快照基准和熔断状态的控制数据。因此 `task.json`、`snap-pre.json`、`snap.sha256`、`resume.count` 全部存放在 `.jobs/<job>/.control/<task>/`，不位于 Worker 可写的 `tasks/<task>/` 内。`check-brief` 通过时一次性封存 `brief.md` 哈希、`scope`、锁定字段与最终 `snap-pre.json`（封存后禁止再次 `check-brief` 刷新基线，普通运行路径不提供 `task-init --force`）。快照用 `git status -z` 且 `quotePath=false`，并显式遍历 `.jobs/`（兼容 `.gitignore`）；`verify` 仅放行本 Task（及同并行批次成员）的 `output.md` / `summary.md` / `progress.md` / `tmp/`，排除脚本自身追加的 `run.log`，严格保护 `brief.md`、`input.md` 与 `.control/`；`ignore.txt` 仅豁免未跟踪的测试/构建产物。

## 6. 门禁分层与 fail-closed 退出码
门禁本质是“协议约束 + 协议层防误写与事后确定性越权检测”，并非操作系统级 ACL（能调用 shell 的 Worker 仍可能尝试写其他路径，高风险隔离仍依赖 `git worktree` 或宿主沙箱）。`check-brief` 与 `verify` 双层拦截任意层级的 `.git` / `node_modules` 路径段、`.jobs/` 以及目录型 `scope` 内指向仓库外或受保护目录的符号链接；需注意根目录 `.git` / `node_modules` 处于 `HARD_IGNORE` 且嵌套目录可能被 `.gitignore` 隐藏，因此 denylist 仅禁止将其声明为合法写入范围，不等同于能检测通过 Shell 对不可观察目录的间接写入（高风险任务仍须依赖宿主沙箱或独立 `worktree`）。`no-git` 降级仅提供协议提示与部分封存校验。并行只读批次必须一次联合封存（原子写盘）且强制通过 `verify --batch` 统一验权（单任务 `verify` 直接拒绝并行 Task），`resume` 前先预检全批控制记录与快照完整性，并行阶段不写 `knowledge/` 以消除同名竞争。`verify` 严格 fail-closed：控制记录缺失、未封存、校验哈希不匹配、`brief.md` 被篡改或 `HEAD`/分支变化均直接 exit 2，绝不回退到从 `brief.md` 推导权限。`check-brief`（4）负责派发前封存拦截；`task-init --rework-of` 与 `resume`（5）负责熔断。

## 7. 一套返工口径
`dev-pipeline` 的设计修订 / 修复轮 / 回头上限 / `r_base` 合并为一个概念：连续返工链深度（`返工自` 字段）。设计受阻回路只是"对最新 design 的一次返工"，计入设计返工链上限；脚本拦截同父分叉断链。

## 8. 有意不带回的能力
TDD / 逐片 / 规范审查开关矩阵、`r_base` 锚点、cross-review、片级验收、`check-scope` 的设计改动清单比对。它们绑定特定研发流程，与"领域可扩展协议层"定位冲突；需要时用 `role_ref` 或外部 workflow 扩展。

## 9. 与 dev-pipeline / outsource 的关系
`jobs` 由两者合并而来，运行时互斥（`SKILL.md` 铁律 6）。槽位命名为 `jobs-*`，不与 `pipeline-*` 冲突；若 `jobs` 取代两者，旧 skill 应标 deprecated，避免三个调度 skill 同时被触发。
