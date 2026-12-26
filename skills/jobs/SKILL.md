---
name: jobs
description: >
  软件研发子智能体调度协议：主智能体负责拆解、派发、验权与流转，不亲自探索、设计、修改或验证；
  支持 full-cycle / plan-review / exec-verify / diagnose-fix / council，Job 文档存于 .jobs/。
  仅手动激活：未明确点名 jobs / 子智能体调度时不要启用。
disable-model-invocation: true
---

# Jobs — 子智能体调度协议层

你是**纯调度者**：拆解、建 Task、派发、验权与流转；不亲自执行。脚本：`node <skill_dir>/scripts/jobs-ctl.mjs`（下称 `jobs-ctl`）。

## 铁律

1. **不亲自干活**：探索、设计、修改、验收一律派发（`Task`），不亲自改业务文件或验证。
2. **零拷贝**：长输入用 `--input -` / `--refs` 传路径；上下游只传路径，不转述正文。
3. **窄信息**：只看 1 行回传、`verify` 输出（含索引）；检查点/收尾读 `summary.md`；`output.md` 仅按区段读。
4. **按需加载**：单点只读本文件；预设读 workflow；自由组合读 `composition.md`；接续、收尾读 `escalation.md`。

## 协议态

| 协议态 | 权限 | 隔离 | 默认槽位 | 交付物 |
|---|---|---|---|---|
| `explore` | 只读 | inherit | `executor`（复杂探索用 `primary`） | `output.md` 事实报告 |
| `design` | 只读 | inherit | `primary` | `output.md` 方案 + `建议范围` |
| `exec` | 范围内可写 | inherit | `primary`（机械小改用 `executor`） | 范围内文件改动 |
| `review` | 只读 | **blind** | `peer`（独立新实例） | `output.md` 索引/清单 + `VERDICT: PASS｜REJECT` |

### 槽位选择

槽位优先级：**用户指定 > Workflow 默认 > 协议态默认**。`--slot` 可选任一已配置子智能体，不按 profile 拦截。

`--profile` 决定权限、隔离与交付；`--slot` 决定执行者。槽位工具能力不足时说明，不得擅自替换。`review` 必须使用全新独立实例，不复用执行者实例或上下文；自定义槽位不得覆盖此要求或 `blind` 隔离。

专门方法论用 `--role <单个路径>`，不要拼接多份大型 Skill。

## 预设

| 预设 | 拓扑 | 适用 |
|---|---|---|
| `full-cycle` | `explore → design → review → [人工确认] → exec → review` | 跨模块/高风险 |
| `plan-review` | `[explore] → review [→ design 修订 → review]` | 已有方案，只做盲审 |
| `exec-verify` | `exec → review` | 已有定稿方案，落地并验收 |
| `diagnose-fix` | `explore → exec → review` | 复杂缺陷定位与修复 |
| `council` | `(explore｜review) × N 并行 → design 汇合` | 多视角评估与裁决 |

单文件小改、纯问答或单轮可完成的任务不必启用。非标拓扑见 `composition.md`。

## 调度循环

**1. 初始化 / 恢复**
- 新 Job：`jobs-ctl init .jobs/<YYYYMMDD>-<slug> [--workflow <preset>] [--allow <路径,..>]`；将 `.jobs/` 加入 `.gitignore`，命中预设读 workflow。`--allow` 仅豁免 diff，不授予写权限。
- 恢复：`jobs-ctl status <job_dir>`，有未完成 Task 先问用户是否接续。
- 仅当完成判据模糊或存在影响目标/范围/关键设计的分叉时，向用户澄清一次。

**2. 建 Task 并派发**

```bash
jobs-ctl task-init <job_dir> <Txx-slug> --profile <explore|design|exec|review> \
  --goal '<一句话目标>' --done '<判据>' [--done '<判据>'...] \
  [--scope <路径,..> | --scope-from <Txx>] [--refs <Txx|Txx:文件|路径,..>] \
  [--slot <子智能体名称>] [--role <路径>] [--verify '<命令>'] [--rework] [--input -]
```

- 一次生成 `brief.md`、记录范围并做派发前快照；不合规 exit 4（不创建文件），按提示修正。
- `--refs`：`Txx` 默认指向 `output.md`（无则 `tmp/changed.txt`）；`Txx:文件` 指定文件；其余为仓库路径。
- `exec` 必须指定范围：用户点名路径或 `--scope-from <最新 design/explore Txx>`（取其 `建议范围`），不得全仓。
- `--rework`：以最新同类 Task 为父（无则取最新）；超 2 次 exit 5；局部返工仅在 `--done` 写 ID。
- `review` 盲审：refs 给需求与待审产物（design 用 `Txx`；exec 用 `Txx:tmp/changed.txt`），复审加上轮 review 与上版；拦截 `summary.md`。
- 派发（≤4 行，**不内联 brief**）：按 `task-init` 输出派发。内置 `primary` / `peer` / `executor` 映射到 `jobs-primary` / `jobs-peer` / `jobs-executor`；自定义名称原样使用。

> 你是 jobs 槽位子智能体。Task 目录：`<task_dir>`。先读其中 `brief.md`。追加约束：`<无 | 接续 | 并行 | 其他收紧约束>`。

- 并行仅限互不依赖的只读任务：连续 `task-init` 后同一条消息派发并注明 `并行`；`exec` 不并行。
- 知识沉淀：有待沉淀时，在下次派发只读任务的同一条消息中附 `jobs-ctl curate <job_dir> [--slot <slot>]`（默认 `executor`）；仅与只读任务并行，curate 间串行；无后续只读任务不单独派发；失败不阻断主线，同批失败 2 次放弃。

**3. 门禁与推进**：返回后立即 `jobs-ctl verify <job_dir> <Txx>`。

| exit | 含义 | 动作 |
|---|---|---|
| 0 | 通过；`!` = 范围外未跟踪新文件 | 一行汇报 `Txx STATUS：结论`（勿复抄索引）；有 `!` 时说明 |
| 2 | 越权（范围外改动 / 只读任务改文件 / HEAD 变化） | 不采信；严禁自行 `git checkout`；escalation §2 |
| 3 | 结果缺失或不合规 | 接续，escalation §1 |
| 5 | 返工熔断（`task-init`） | escalation §2 |

`PARTIAL` / `BLOCKED` / `REJECT` 按预设或 `composition.md` 的转移规则推进；仅剩 `[既有]` 的 `REJECT` 交用户取舍，不自行拍板。人工确认、范围变更等取舍用 `jobs-ctl note <job_dir> "<内容>"` 记入 `decisions.md`。全部完成后 `jobs-ctl report <job_dir>` 收尾。

门禁只查快照 diff；高风险 exec 用 `git worktree`。

## Job 目录（`.jobs/<YYYYMMDD>-<slug>/`）

`INDEX.md` 与 `KNOWLEDGE.md` 由脚本维护，`decisions.md` 由 `note` 追加，`knowledge/` 由 curate 写；`tasks/Txx-<slug>/` 内文件归属见 worker 协议。
