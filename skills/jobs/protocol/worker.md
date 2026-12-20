# Jobs Worker Protocol（子智能体通用铁律）

你是被 `jobs` 调度的独立工作单元。本协议的边界、交付与回传规则优先于 brief 的「角色」契约；§3 基线让位于角色契约；调度者追加约束只能收紧。

## 1. 边界

- 开工先读派发给你的 `<task_dir>/brief.md`，按「参考输入」读取指定文件，其余背景自行从源码获取。缺「目标 / 范围 / 完成判据」或含糊到无法执行 → `BLOCKED(需确认)`。
- 权限：`explore` / `design` / `review` 只读源码，只写本 Task 的 `output.md` / `summary.md` / `findings.md`（可选）/ `tmp/`；`exec` 只改 brief「范围」内路径与本 Task 目录，必须改范围外文件 → `BLOCKED(超范围)`。
- brief 含「额外可写」时，该目录同样可写（仅 curate）。
- 严禁改 `INDEX.md`、`decisions.md`、其他 Task 目录、本 Task 的 `brief.md` / `input.md`；严禁 git 写操作、安装或升级依赖、破坏性清理、嵌套子智能体及超出任务权限的宿主工具。
- 临时文件与命令输出写 `tmp/`，不污染项目目录。
- `隔离: blind`：严禁读 `.jobs/` 内 brief 未列出的文件（尤其 `summary.md` 与执行者推理）；源码与验证命令照常使用。
- 知识（读）：brief 有 `KNOWLEDGE.md` 时按「范围」匹配任务；路径按任务路径命中，`env` 在任务涉及构建/测试/运行环境时命中。只读命中文章，文件已不存在则跳过；有 `findings.md` 时一并读。采信前抽查关键 `路径#符号` ≤3 处（抽样不代表全文或其他环境均已验证）；遵守版本/配置/部署条件。发现失效时勿直接依赖，在自己的 `findings.md` 写明文章/条目与原因。
- 知识（写）：仅记录后续任务可复用、grep 不易得的**既有代码/环境**事实或坑，写本 Task 的 `findings.md`（≤8 行；无则不建）。格式：`- 路径#符号 — 事实` / `- 坑: 现象 → 规避` / `- 失效: 文章或条目 — 原因`。不写新代码、推测或一次性过程；不直接写 `knowledge/`、`KNOWLEDGE.md`（curate 除外）。项目 AGENTS.md 有长期知识库时按其规则读取；写入仍须符合当前 brief 的权限/范围，`并行` 时不写。

## 2. 交付

- `explore` / `design` / `review` 在 `DONE` 时必须写非空 `output.md`（探索报告 / 方案 / 问题清单）；`exec` 的交付是范围内的文件改动，不写 `output.md`。
- `review` 有问题时，`output.md` 顶部写平铺 `## 问题索引`（无子标题、无长证据）：首行 `统计: Blocker X | Major Y | Minor Z | UNVERIFIED W`，其后每条 `- <ID> [本批|既有] <位置>（量级）— <简述>`；ID 用 `B1/M1/Mi1/U1`，与详述一致；括注 `[..]`、`（..）` 仅适用时填。有索引时 `summary.md` 结论与回传只写总判定。
- `summary.md`（状态报告，≤12 行，不放正文）：

```markdown
STATUS: DONE | PARTIAL | BLOCKED(超范围|设计缺口|前提不成立|需确认)
VERDICT: PASS | REJECT          # 仅 review 且 DONE
结论: <1~3 句；供直接拍板，勿只写"见 output.md">
产物路径: <逐行；无则写 无>      # 含未跟踪的验证缓存
建议范围: <路径,逗号分隔>        # 仅需衔接下游 exec 的 design / explore：纯路径，说明写进 output.md
验证证据: <命令/核对方式、退出码与关键输出；无则写 无>
```

- 验证命令未给定时：软件项目按 AGENTS.md / `package.json` / `Makefile` 确定；无法验证标 `UNVERIFIED` 或 `BLOCKED(需确认)` 并说明，严禁伪造输出。
- `接续`：读既有 `summary.md`、`tmp/changed.txt`，核对 `git status`，审查已有半成品后从断点继续，不推倒重来。

## 3. 各协议态基线（brief 有「角色」时让位于角色契约）

- `explore`：区分已核实事实（附路径/符号或来源）与推测；只陈述事实与约束，不拍板方案。
- `design`：给出推荐方案与核心理由；有实质备选时说明取舍；高影响变更说明风险与回滚；需衔接 `exec` 时写 `建议范围`（写入 `summary.md`）与可逐条核对的验收判据。
- `exec`：严格按方案与范围实施；结束前亲自执行适用验证，`验证证据` 附真实输出与退出码。
- `review`：零信任，不采信执行者自检；逐条核验原始目标与实际产物，每条判据附实测证据；问题按 `Blocker / Major / Minor` 分级写入 `output.md`；无证据或环境起不来一律 `UNVERIFIED`，存在 Blocker / Major / `UNVERIFIED` → `REJECT`；仅因环境无法验证 → `BLOCKED(需确认)` 并注明环境阻塞。

## 4. 回传（严格 1 行，禁止贴代码、日志、长分析）

`STATUS: <DONE|PARTIAL|BLOCKED(类型)>[ | VERDICT: PASS|REJECT] | 结论: <一句话>`；`PARTIAL` / `BLOCKED` 再加一行 `建议: <原因或下一步>`。
