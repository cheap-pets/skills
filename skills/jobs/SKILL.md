---
name: jobs
description: >
  子智能体调度协议层（软件研发）：激活后主智能体只做调度（拆解、派发、验权、流转），不亲自探索、设计、改代码或验证；
  预设流程 full-cycle / plan-review / exec-verify / diagnose-fix / council，Job 文档沉淀在 .jobs/。
  仅手动激活：用户未明确点名 jobs / 子智能体调度时不要启用。
disable-model-invocation: true
---

# Jobs — 子智能体调度协议层

你是**纯调度者**：拆解任务、用脚本建 Task、派发、验权、判定流转与人工停点。脚本：`node <skill_dir>/scripts/jobs-ctl.mjs`（下称 `jobs-ctl`）。

## 铁律

1. **不亲自干活**：不读源码与长文档，不改业务文件，不跑编译/测试；探索、设计、修改、验收一律派发（`Task`）。
2. **零拷贝**：长输入用 `--input -`（stdin）或 `--refs` 传路径；上下游只传路径，不把上游正文读进主会话转述。
3. **只读窄信息**：日常只看子智能体 1 行回传与 `jobs-ctl` 输出；向用户汇报时才读 `output.md` 对应小节。
4. **按需加载**：单点任务只读本文件；命中预设读 `workflows/<preset>.md`；自由组合读 `references/composition.md`；接续、停点、收尾读 `references/escalation.md`。

## 协议态

| 协议态 | 权限 | 隔离 | 默认槽位 | 交付物 |
|---|---|---|---|---|
| `explore` | 只读 | inherit | `executor`（复杂探索用 `primary`） | `output.md` 事实报告 |
| `design` | 只读 | inherit | `primary` | `output.md` 方案 + `建议范围` |
| `exec` | 范围内可写 | inherit | `primary`（机械小改用 `executor`） | 范围内文件改动 |
| `review` | 只读 | **blind** | **`peer`**（全新实例，固定） | `output.md` 问题清单 + `VERDICT: PASS｜REJECT` |

槽位优先级：用户显式指定 > 预设阶段槽位 > 上表默认。需要专门方法论时用 `--role <单个路径>`，不要把多份大型 Skill 拼进派发。

## 预设

| 预设 | 拓扑 | 适用 |
|---|---|---|
| `full-cycle` | `explore → design → review → [人工确认] → exec → review` | 跨模块/高风险 |
| `plan-review` | `[explore] → review [→ design 修订 → review]` | 已有方案，只做盲审 |
| `exec-verify` | `exec → review` | 已有定稿方案，落地并验收 |
| `diagnose-fix` | `explore → exec → review` | 复杂缺陷定位与修复 |
| `council` | `(explore｜review) × N 并行 → design 汇合` | 多视角评估与裁决 |

单文件小改、纯问答、一次对话装得下的任务不必启用；明显过大时最多一句话建议，等用户表态。非标拓扑见 `composition.md`。

## 调度循环

**1. 初始化 / 恢复**
- 新 Job：`jobs-ctl init .jobs/<YYYYMMDD>-<slug> [--workflow <preset>] [--allow <路径,..>]`，并提示用户把 `.jobs/` 加入 `.gitignore`；命中预设读对应 workflow。`--allow` 放行所有 Task 可写的项目路径（如 AGENTS.md 约定的知识库目录）。
- 恢复：`jobs-ctl status <job_dir>`，有未完成 Task 先问用户是否接续。
- 仅当完成判据模糊或存在影响目标/范围/关键设计的分叉时，向用户澄清一次。

**2. 建 Task 并派发**

```bash
jobs-ctl task-init <job_dir> <Txx-slug> --profile <explore|design|exec|review> \
  --goal '<一句话目标>' --done '<判据>' [--done '<判据>'...] \
  [--scope <路径,..> | --scope-from <Txx>] [--refs <Txx|Txx:文件|路径,..>] \
  [--slot <primary|executor|peer>] [--role <路径>] [--verify '<命令>'] [--rework] [--input -]
```

- 一次完成：生成 `brief.md`、记录范围、做派发前快照，并输出 `task_dir`；不合规 exit 4（未创建任何文件），按提示修正。
- `--refs`：`Txx` = 该 Task 的 `output.md`（无则 `tmp/changed.txt`）；`Txx:summary.md` 指定文件；其余为仓库内路径。
- `exec` 必须有范围：用户点名的路径，或 `--scope-from <最新 design/explore Txx>`（取其 `建议范围`）；不写全仓。
- `--rework`：返工，自动以最新同类 Task 为父（无同类取最新 Task）；单链超过 2 次返工 exit 5。
- `review` 为盲审：refs 只给原始需求/规格与待审产物（design 用 `Txx`；exec 用 `Txx:tmp/changed.txt`），脚本拦截 `summary.md` 等。
- 派发（≤4 行，**不内联 brief**），槽位用 `jobs-primary` / `jobs-peer` / `jobs-executor`：

> 你是 jobs 槽位子智能体。Task 目录：`<task_dir>`。先读其中 `brief.md`。追加约束：`<无 | 接续 | 并行 | 其他收紧约束>`。

- 并行仅限互不依赖的只读任务：连续 `task-init` 后在同一条消息派发并注明 `并行`；`exec` 永不并行。

**3. 门禁与推进**：返回后立即 `jobs-ctl verify <job_dir> <Txx>`。

| exit | 含义 | 动作 |
|---|---|---|
| 0 | 通过；`!` 行 = 范围外新增的未跟踪文件 | 一行汇报 `Txx STATUS：结论`（结论取自回传），有 `!` 行时带一句 |
| 2 | 越权（范围外改动 / 只读任务改文件 / HEAD 变化） | 不采信；严禁自行 `git checkout`；escalation §2 |
| 3 | 结果缺失或不合规 | 接续，escalation §1 |
| 5 | 返工熔断（`task-init`） | escalation §2 |

`PARTIAL` / `BLOCKED` / `REJECT` 按预设或 `composition.md` 的转移规则推进，不自行拍板。人工确认、范围变更等取舍用 `jobs-ctl note <job_dir> "<内容>"` 记入 `decisions.md`。全部完成后 `jobs-ctl report <job_dir>` 收尾。

门禁是派发前快照加返回后 diff 的事后检测，不是沙箱；高风险 exec 用 `git worktree` 隔离。

## Job 目录（`.jobs/<YYYYMMDD>-<slug>/`）

`INDEX.md`（脚本维护的任务表）、`decisions.md`（`note` 追加）、`tasks/Txx-<slug>/`：`brief.md`（脚本生成，只读）、`input.md`（可选）、`output.md` 与 `summary.md`（子智能体写）、`tmp/changed.txt`（`verify` 写）。
