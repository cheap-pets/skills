# Jobs 设计原则与取舍（Design Notes）

记录已做过的取舍，避免后续把已否决的复杂度引回运行时。

## 1. 4 协议态 + 精简默认基线，而非内置专家角色

内置研发角色会让非研发任务无法复用，并与外部专家 Skill 冲突；完全无基线则预设流程容易走过场。折中：`worker.md` §3 保留每个协议态一条默认基线，brief 有「角色」时让位；基线烘焙进槽位后，子智能体无需额外读取协议文件。

## 2. 零拷贝交接，调度者每个 Task 只做三步

交接只传路径。调度者的上下文是稀缺资源，因此每个 Task 压缩为 `task-init`（一次生成 brief、记录范围、做快照）→ 派发（只给 Task 目录路径，不内联 brief）→ `verify`。`INDEX.md` 由脚本维护，`task-init --scope-from / --refs Txx` 由脚本解析上游路径，避免调度者 grep 或拼路径。

## 3. 交付物与状态报告分离（`output.md` vs `summary.md`）

盲审要读的方案/问题清单，与执行者的自检结论不能在同一个文件。`output.md` 是可被盲审读取的交付物；`summary.md` 是状态报告，`blind` 任务永不读它。`exec` 的交付物是代码改动，不另写 `output.md`。回传只有 1 行，其余信息落在 `summary.md`。

## 4. 不并行 `exec`

并行写需要范围并集校验与集成收口；快照差集无法区分并行 exec 各自的改动。只读任务并行即可满足 `council` 与双审；需要真并行写，用 `git worktree` 开独立 Job。

## 5. 门禁只做事后 diff

目标是发现“模型 worker 误改了范围外文件”，而不是防御 worker 篡改自己的权限。因此：

- `task-init` 把范围和 `HEAD` 写入 `task.json`，把工作区脏文件快照写入 `pre.json`；`verify` 重新快照做差集。`.jobs/`、`.git`、`node_modules` 不参与快照，所以并行只读任务各自 `verify` 不会互相误报。
- 范围外的**已有文件**被改动或删除 → exit 2；范围外**新增的未跟踪文件**只告警且不混入 `tmp/changed.txt`（避免构建产物/临时文件污染盲审清单），范围内变更写入 `tmp/changed.txt` 供 review 使用。
- 已否决并删除：brief 哈希封存与锁定字段、`.control/` 隔离、快照校验和、并行批次联合封存与 `verify --batch`、符号链接遍历、`ignore.txt` / `--sync-ignore`、无 git 降级模式、`resume` 计数。门禁不是 OS 级 ACL，能执行 shell 的 worker 仍可能越界，高风险任务依赖 `git worktree` 或宿主沙箱。

## 6. 一套返工口径

连续返工链深度，`task-init --rework` 自动以最新同类 Task 为父，单链上限 2。design 与 exec 因 profile 不同而链独立。设计受阻回路只是“对最新 design 的一次返工”。

## 7. 两层知识：长期归项目知识库，会话级走 findings → curate → knowledge/

长期知识（坑、模式、约定）仍由项目知识库承载：worker 按项目 AGENTS.md 读写，目录经 `init --allow` 放行，并行 worker 不写。会话级知识解决另一件事：同一 Job 内后续任务不再重复读码求证、不再重复踩坑。机制：

- **记录**：任务 worker 只在 `tasks/Txx/findings.md` 记原料（≤8 行：既有代码/环境的事实、坑、失效项），不碰 `knowledge/`。
- **沉淀**：`verify` 探测到待沉淀 → 调度者随下一次派发附带 `jobs-ctl curate`；唯一写入者 curate 按关联度把发现整合进 `knowledge/<主题>.md`（一篇一个主题，原地改写）。
- **读取**：脚本从各文章头（摘要、范围）派生 `KNOWLEDGE.md`；`task-init` 把它与未沉淀的 findings 写入非 blind 任务的参考输入。调度者不读、不转述。无知识时 brief 不含任何知识引用。

## 8. 有意不带回的能力

TDD / 逐片 / 规范审查开关矩阵、`r_base` 锚点、cross-review、片级验收、设计改动清单比对。它们绑定特定研发流程，与“领域可扩展协议层”定位冲突；需要时用 `--role` 或外部 workflow 扩展。

## 9. 与 dev-pipeline / outsource 的关系

`jobs` 由两者合并而来。槽位命名为 `jobs-*`，不与 `pipeline-*` 冲突；若 `jobs` 取代两者，旧 skill 应标 deprecated，避免三个调度 skill 同时被触发。`outsource` 的会话内知识沉淀由 §7 / §10 的机制替代，其后删除。

## 10. 会话级知识沉淀：已定取舍

- **知识不放 summary，也不分散在各 Task**：知识会更新，跨 Task 的原地更新别扭；summary 是一次性状态报告。findings 只是暂存的原料。
- **单写者 curate**：并行任务各写自己的 findings，天然无冲突；归档需要语义判断，交给专职 worker，而不是让每个任务 worker 承担合并。
- **无阈值**：有待沉淀就随下一次派发触发（一个会话里知识产出本来就少）。curate 不阻塞主线，可与任一任务并行，curate 之间串行；没有下一任务就不派。
- **原子替换**：curate 在自己的 `tmp/` 写完整文章后 `mv -f` 覆盖，读者看到的永远是完整的旧版或新版；主题文件名稳定，无需“换文件再改索引”。
- **索引是派生物**：`KNOWLEDGE.md` 由脚本在 `task-init` 与 `verify` 时从文章头渲染，一行一篇（主题｜范围｜摘要｜行数），不手工维护。头字段只留「摘要」「范围」：范围用于匹配；不设「更新」「验证于」，由使用方抽查 `路径#符号` 兜底，少一项维护。超长（>100 行）、缺摘要、主题数 >20 在索引里告警。
- **记账用内容哈希**：已消费记在 `job.json` 的 `consumed`；接续追加 findings 后哈希变化，自动重新待沉淀。curate 未 DONE 不记账；同一批失败 2 次放弃，不打断用户。
- **curate 的 verify 不做工作区核对**：它只写 `.jobs/`，且可与 `exec` 并行，并行期工作区 diff 无法归因。其越界改源码由同期 `exec` 的范围核对间接覆盖，单独运行时只靠协议自律。
- **盲审不读不注入**：review 的 brief 不含 `KNOWLEDGE.md` / `findings.md`。
- **findings 只记既有代码/环境事实**：因此不需要“REJECT 暂缓沉淀”（要建立 exec 与 review 的对应关系，且会挡住返工最需要的坑）。
- **未采用**：把待沉淀 findings 内联进索引（内容重复、状态易乱）；按范围过滤注入（十来篇内没必要，需要时再加）。
