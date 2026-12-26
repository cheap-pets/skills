# Jobs 设计原则与取舍（Design Notes）

记录已做过的取舍，避免后续把已否决的复杂度引回运行时。

## 1. 4 协议态 + 精简默认基线，而非内置专家角色

内置研发角色会让非研发任务无法复用，并与外部专家 Skill 冲突；完全无基线则预设流程容易走过场。折中：`worker.md` §3 保留每个协议态一条默认基线，brief 有「角色」时让位；基线烘焙进槽位后，子智能体无需额外读取协议文件。

## 2. 零拷贝交接，调度者每个 Task 只做三步

交接只传路径。调度者的上下文是稀缺资源，因此每个 Task 压缩为 `task-init`（一次生成 brief、记录范围、做快照）→ 派发（只给 Task 目录路径，不内联 brief）→ `verify`。`INDEX.md` 由脚本维护，`task-init --scope-from / --refs Txx` 由脚本解析上游路径，避免调度者 grep 或拼路径。

## 3. 交付物与状态报告分离（`output.md` vs `summary.md`）

盲审要读的方案/问题清单，与执行者的自检结论不能在同一个文件。`output.md` 是可被盲审读取的交付物；`summary.md` 是状态报告，`blind` 任务永不读它。`exec` 的交付物是代码改动，不另写 `output.md`。回传只有 1 行，其余信息落在 `summary.md`。

`review` 存在问题时在 `output.md` 顶部写平铺 `## 问题索引`（含 `UNVERIFIED` / `U1`，放 `worker.md` §2 防 `--role` 覆盖），由 `jobs-ctl verify` 在 `DONE` 时于 `warns`/`知识待沉淀` 后全量提取打印（过滤空行/`---`，单行 >180 码点截断）；`summary.md` 与回传不再重复罗列条目；仅剩 `[既有]` 的 `REJECT` 由 `SKILL.md:87` 统一规定交用户取舍并记 `decisions.md`。已否决：`findings.json`（与知识沉淀 `findings.md` 撞名 + 双写易错）、独立 `issues.md`（不省调度者上下文 + 双文件与跨文件 ID 错位风险；`summary.md` 限 ≤12 行亦放不下）、`--from-findings`（违背零拷贝）、`jobs-ctl digest`（可用 `verify` 直出替代）、`batch_owner` 字段、B7（跳过 `verify` 违背零信任）。

## 4. 不并行 `exec`

并行写需要范围并集校验与集成收口；快照差集无法区分并行 exec 各自的改动。只读任务并行即可满足 `council` 与双审；需要真并行写，用 `git worktree` 开独立 Job。

## 5. 门禁只做事后 diff

目标是发现“模型 worker 误改了范围外文件”，而不是防御 worker 篡改自己的权限。因此：

- `task-init` 把范围和 `HEAD` 写入 `task.json`，把工作区脏文件快照写入 `pre.json`；`verify` 重新快照做差集。`.jobs/`、`.git`、`node_modules` 不参与快照，所以并行只读任务各自 `verify` 不会互相误报。
- 范围外的**已有文件**被改动或删除 → exit 2；范围外**新增的未跟踪文件**只告警且不混入 `tmp/changed.txt`；范围内变更写入 `tmp/changed.txt` 供 review 使用。
- 已否决并删除：brief 哈希封存与锁定字段、`.control/` 隔离、快照校验和、并行批次联合封存与 `verify --batch`、符号链接遍历、`ignore.txt` / `--sync-ignore`、无 git 降级模式、`resume` 计数。门禁不是 OS 级 ACL；高风险任务依赖 `git worktree` 或宿主沙箱。

## 6. 一套返工口径

连续返工链深度，`task-init --rework` 自动以最新同类 Task 为父，单链上限 2。design 与 exec 因 profile 不同而链独立。设计受阻回路只是“对最新 design 的一次返工”。

## 7. 两层知识的职责

长期知识（坑、模式、约定）仍由项目知识库承载，worker 按项目 `AGENTS.md` 读取；写入须符合当前 Task 的 brief 权限/范围，并行 worker 不写。`init --allow` 只豁免 verify diff，不扩展 worker 写权限。会话级知识只服务于同一 Job 内后续 Task 的复用，不替代项目知识库；流程与约束见 §10。

## 8. 有意不带回的能力

TDD / 逐片 / 规范审查开关矩阵、`r_base` 锚点、cross-review、片级验收、设计改动清单比对。它们绑定特定研发流程，与“领域可扩展协议层”定位冲突；需要时用 `--role` 或外部 workflow 扩展。

## 9. 与 dev-pipeline / outsource 的关系

`jobs` 由两者合并而来。槽位命名为 `jobs-*`，不与 `pipeline-*` 冲突；若 `jobs` 取代两者，旧 skill 应标 deprecated，避免三个调度 skill 同时被触发。`outsource` 的会话内知识沉淀由 §10 的机制替代，其后删除。

## 10. 会话级知识沉淀：实现与边界

- **记录**：worker 仅把后续任务可复用、grep 不易得的既有代码/环境事实、坑或失效项写入自己的 `findings.md`（≤8 行）；不写新代码、推测或一次性过程。findings 是原料，不是知识文章。
- **沉淀**：`verify` 提示待沉淀后，调度者在下次派发只读 Task 时附带 `jobs-ctl curate <job_dir> [--slot <slot>]`；默认槽位为 `executor`，可显式覆盖。curate 是唯一知识写入者，按关联度整合到 `knowledge/<主题>.md`。仅与只读 Task 并行，curate 之间串行；无后续只读 Task 时不单独派发。
- **读取**：脚本从文章头的「摘要」「范围」派生 `KNOWLEDGE.md`。非 blind Task 会收到索引和未沉淀 findings refs；不按范围过滤注入，由 worker 自行匹配范围、只读命中文章。blind review 不注入也不读取会话级知识；调度者不读、不转述。
- **范围**：业务知识使用逗号分隔的仓库相对路径，跨模块列出实际适用模块；纯环境/构建/测试知识可用特殊范围 `env`，必要时附关键配置路径。范围只描述适用边界，不用“通用”“全仓”或语义检索扩展。
- **核实与条件**：worker/curate 对关键 `路径#符号` 抽查最多 3 处；抽样不代表全文或其他环境已验证。版本、配置、部署等限制写在对应条目附近，不增加置信度、更新时间或验证状态字段。
- **失效修订**：确认某条知识失效时，只改写或删除该陈述，保留同篇仍成立的内容；仅当整篇不再有复用价值时才删除文章。证据不足的单条发现不写入文章，在 `output.md` 说明未采纳原因；只有整批未处理完才标 `PARTIAL`。
- **单写者与原子替换**：普通 worker 各写自己的 findings；curate 只与只读 Task 并行，curate 间串行，不与 `exec` 并行。文章在自己的 `tmp/` 写完整后 `mv -f` 替换。
- **索引与记账**：`KNOWLEDGE.md` 在 `task-init` / `verify` 时按每篇一行生成（主题｜范围｜摘要｜行数）；只保留「摘要」「范围」两个头字段。超长（>100 行）、缺摘要、主题数 >20 时告警。`job.json` 用 findings 内容哈希记录消费；只有 curate `DONE` 才记账，追加 findings 会重新待沉淀；两次未完成后放弃，已放弃 findings 不再注入后续 brief。
- **门禁与并行**：`.jobs/` 不参与工作区快照，因此 curate 只与只读 Task 并行时，`verify` 仍可执行源码零改动与 HEAD 核对；不与 `exec` 并行。review 的 brief 不含知识引用，仅内联已返回 Task 的 `- env:` 行（脚本提取、去重、最多 20 条），不依赖 curate；引用 `output.md` 时自动连带该 Task 的 `tmp/verify/`。复审传上轮 review 与上版产物，以少量锚定换取不重复全量核验。已否决：按 `范围` 放行知识文章给盲审、放宽 `BLIND_OK` 到任意 `tmp/` 文件、复审专用 CLI flag。
- **失败语义**：单条发现证据不足时在 `output.md` 说明未采纳，整批仍可 `DONE` 并记账；只有整批未处理完才 `PARTIAL`。curate 两次未完成后标为 abandoned，后续 brief 不再注入该 findings。
- **已知取舍**：不做按范围过滤注入、自动巡检、过期机制、标签或向量检索；真实任务证明现有方式不足后再考虑。

## 11. 有意未采用的扩展

未把待沉淀 findings 内联进索引（避免重复与状态混乱）；未建立多级主题、置信度、更新时间、独立验证状态或自动失效流程。知识文章保持少量、可读、可由后续任务实际复用。
