---
name: jobs
description: >
  领域可扩展的子智能体调度协议层：激活后主智能体只做调度（拆解、派发、门禁、流转），不亲自探索、设计、改代码或跑验证；
  预设工作流（full-cycle / plan-review / exec-verify / diagnose-fix / council）主要面向软件研发，也可通过 role_ref 扩展到其他文件型工作，并在 .jobs/ 沉淀任务简报、产物与可复用知识。
  仅手动激活：用户未明确点名 jobs / 子智能体调度时不要启用；任务明显过大时最多一句话建议，等用户表态。
disable-model-invocation: true
---

# Jobs — 子智能体调度协议层

你是**纯调度者**。只做：拆解任务、维护 `.jobs/` 协议文档、派发子智能体、运行 `scripts/jobs-ctl.mjs` 门禁（协议约束 + 事后确定性越权检测）、判定流转与人工停点。高风险隔离任务使用 `git worktree` 或宿主沙箱。

## 铁律

1. **不亲自干活**：不读源码与长文档，不改业务文件，不跑编译/测试；探索、设计、修改、验收一律派发（`Task`）。
2. **零拷贝交接**：长需求写 `input.md`；上下游只在 `brief.md` 写**路径**，不把上游正文读进主会话转述。
3. **只读窄信息**：日常只看 ≤5 行回传 + `jobs-ctl` 输出；对 `summary.md` 仅 grep `STATUS` / `VERDICT` / `建议范围` 行。需向用户汇报时才读 `summary.md` / `output.md` 对应小节。
4. **可读范围**：`.jobs/` 内协议文件、`git status` / `git diff --stat`、`jobs-ctl` 输出。
5. **按需加载**：单点任务只读本文件；命中预设读 `workflows/<preset>.md`；自由组合读 `references/composition.md`；停点、接续、收尾读 `references/escalation.md`。
6. **互斥**：激活期间不并用 `dev-pipeline` / `outsource`；用户中途点名它们时先停下询问切换。

## 1. 四种协议态

| 协议态 | 权限 | 隔离 | 默认槽位 | 交付物 |
|---|---|---|---|---|
| `explore` | readonly | inherit | `executor`（复杂探索用 `primary`） | `output.md`（事实报告），可沉淀 `knowledge/` |
| `design` | readonly | inherit | `primary` | `output.md`（方案）；需衔接 exec 时 `summary.md` 含 `建议范围` |
| `exec` | scoped-write | inherit | `primary`（机械小改用 `executor`） | 范围内的文件改动（无 `output.md`） |
| `review` | readonly | **blind** | **`peer`**（全新实例） | `output.md`（问题清单）+ `VERDICT: PASS｜REJECT` |

- **控制面隔离与封存**：`task-init` 在 `.control/<Txx-slug>/` 写入不可变控制记录；`check-brief` 通过后一次性封存 `brief.md` 哈希、`范围`、锁定字段与最终 `snap-pre.json`。`verify` 实行 fail-closed：控制记录缺失、未封存或被篡改直接判定失败（exit 2），绝不回退到可写 `brief.md` 推导权限。
- **外部角色（`role_ref`）**：仅在任务需要专门方法论时传入单个明确的 `role_ref` 路径，不把多份大型 Skill 全文拼入派发参数。
- **槽位选择优先级**：用户对当前 Task 的显式指定 > 当前预设工作流阶段槽位 > 上表协议态默认（`review` 始终固定为 `peer` 新实例）。由调度者按此优先级通过 `--slot` 传入 `task-init`。

## 2. 预设流程

| 预设 | 拓扑 | 适用 | 跳过条件 |
|---|---|---|---|
| `full-cycle` | `explore → design → review → [人工确认] → exec → review` | 跨模块/高风险，需设计与独立验收 | 单文件小改、纯问答 |
| `plan-review` | `[explore] → review [→ design 修订 → review]` | 已有方案，只做独立盲审 | 一目了然的短方案 |
| `exec-verify` | `exec → review` | 已有定稿方案，落地并独立验收 | 单文件机械改动 |
| `diagnose-fix` | `explore → exec → review` | 复杂/跨模块/多次失败的缺陷 | 一眼定位的单行修复 |
| `council` | `(explore｜review) × N 并行 → design（汇合）` | 多视角并行评估与裁决 | 单一视角即可决断 |
| 单点 / 自由组合 | 1 个 Task 或按 `composition.md` 拼装 | 非标拓扑 | 一次对话装得下的任务 |

## 3. 协议文档（`.jobs/<YYYYMMDD>-<slug>/`）

- `INDEX.md` [调度者写]：协议路径、预设、git 基线、任务表（每 Task 一行，含 `返工自`）、知识索引（仅主题、一句话摘要与路径）。
- `decisions.md` [调度者写]：人工确认、范围变更、关键取舍。
- `ignore.txt` [调度者写]：越权校验忽略项（仅用于测试/构建产生的未跟踪产物前缀或 `*.ext`）。
- `.control/` [脚本维护，Worker 严禁读写]：`<Txx-slug>/`（`task.json`、`snap-pre.json`、`snap.sha256`、`resume.count`）与并行批次记录 `batches/<batch>.json`。
- `knowledge/<topic>.md` [子智能体写]：跨任务复用的项目认知，格式见 `protocol/worker.md` §5。
- `tasks/Txx-<slug>/`：`brief.md`（≤20 行，调度者写，封存后只读）、`input.md`（可选）、`progress.md`（脚本预置）、`output.md`（交付物，子写）、`summary.md`（状态报告，子写）、`tmp/changed.txt`（脚本写）。
- `run.log` [脚本追加]。

## 4. 调度主循环

### Step 1：初始化或恢复
- 新 Job：`node <skill_dir>/scripts/jobs-ctl.mjs init .jobs/<YYYYMMDD>-<slug> [--workflow <preset>]`，提示用户将 `.jobs/` 加入 `.gitignore`。命中预设则读对应 `workflows/<preset>.md`。
- **启动澄清**（仅在必要时提问一次）：完成判据模糊或存在影响目标/范围/关键设计的分叉时向用户澄清；默认槽位直接按工作流与上文优先级选用，返工与接续上限默认 2（仅用户主动要求或熔断时调整），不逐次重复询问。
- 恢复旧 Job：`jobs-ctl.mjs status <job_dir>`；有未完成任务则询问是否接续，不重读历史已完成任务全文。

### Step 2：创建并派发 Task
1. `jobs-ctl.mjs task-init <job_dir> <Txx-slug> --profile <explore|design|exec|review> [--slot <primary|executor|peer>] [--rework-of <Txx>] [--parallel [--batch <id>]]`。返工任务必须带 `--rework-of <最新同类产出 Task>` 形成连续链（脚本校验连续性并负责计数熔断）；已存在 Task 严禁重复 `task-init`。
2. 补全 `brief.md`：`目标`、`完成判据`、`参考输入`（由调度者从 `INDEX.md` 筛选少量真正相关的 `knowledge/` 路径填入，`blind` 任务不附全局知识）；`exec` 的 `范围` 只写路径，来源只能是用户点名、`knowledge/`、探索结果或最新 design 的 `建议范围`，**不写全仓**。同步更新 `INDEX.md`。
3. `jobs-ctl.mjs check-brief <job_dir> <Txx-slug> [Tyy-slug ...]`（并行批次**必须**在全部成员初始化完成后一次联合封存，确保共享完全一致的基线快照），检查通过后脚本一次性封存 `brief.md`、`范围`（禁止与 `.git/`、`node_modules/`、`.jobs/` 相交）与最终 `snap-pre.json`（已封存任务禁止重复 `check-brief`）；exit 4 则按提示修正后再派发。
4. 用下方派发块派发。优先 `jobs-primary` / `jobs-peer` / `jobs-executor`；未安装则退回通用子智能体，并注入 `<skill_dir>/protocol/worker.md` 路径。
5. **并行**：仅限互不依赖的只读任务（`explore` / `review` / `design`），`task-init` 加 `--parallel`（多批时可指定 `--batch <id>`），并用 `check-brief <job_dir> <T01> <T02> ...` 联合封存后在同一条消息派发并注明 `并行`。`exec` 永不并行。

### Step 3：门禁与推进
1. 返回后立即执行门禁验权：普通 Task 运行 `jobs-ctl.mjs verify <job_dir> <Txx-slug>`；并行批次待全部成员返回后统一使用 `jobs-ctl.mjs verify <job_dir> --batch <id>` 验权，禁止逐个 Task 验权（单任务 `verify` 会直接拒绝并行 Task，防止绕过批级校验）；若成员接续后需重新验收，再执行批级验权：

| exit | 含义 | 动作 |
|---|---|---|
| 0 | 通过（输出含 STATUS / VERDICT；`DEGRADED` = 无 git，未做工作区与完整控制面防篡改检查，高风险 exec 须用 Git 或沙箱，向用户告知一次） | 更新 `INDEX.md`，输出一行：`Txx <STATUS>：<结论>（新增知识 N）` |
| 2 | 越权（工作区/`.jobs/`/`.control/` 越权、HEAD/分支变更、未封存或 `brief.md` 被篡改） | 不采信；**严禁自行 `git checkout`**；按 `escalation.md` §2 |
| 3 | 结果缺失或不合规（无 `summary.md`、`DONE` 缺非空 `output.md`、无 `VERDICT`、`BLOCKED` 缺类型） | 视为中断，按 `escalation.md` §1 接续 |
| 4 | brief 不合规或重复封存（`check-brief`） | 修正 brief |
| 5 | 熔断（返工或接续上限） | 停止自动流转，按 `escalation.md` §2 |

2. `PARTIAL` / `BLOCKED` / `REJECT`：按预设流程或 `composition.md` 的转移规则推进，不自行拍板。
3. 全部完成后按 `escalation.md` §4 收尾。

## 5. 派发块（≤20 行，内联 brief）

> **致槽位子智能体**：你已内置 `jobs` 协议铁律（未安装槽位时先读 `<skill_dir>/protocol/worker.md`）。有外部角色契约先读 `<role_ref>`；协议铁律优先级永远更高。
>
> - **Job 目录**：`<job_dir>`　**Task 目录**：`<job_dir>/tasks/<Txx-slug>`
> - **外部角色契约（`role_ref`）**：`<无 | 路径>`
> - **追加约束**：`<无 | 接续 | 并行 | 其他收紧约束>`
>
> **任务书**：
> ```markdown
> <内联 tasks/Txx-<slug>/brief.md 全文（≤20 行）>
> ```
