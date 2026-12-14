# Jobs 维护与编排编写指引（Authoring）

仅供维护或扩展 `jobs` 时参考；**运行时调度者不加载本文件**。

## 1. 编写预设流程（`workflows/<id>.md`）

1. 自包含：一个文件含完整状态转移表，禁止“继承基础流程 + 覆写”。
2. 结构：`# 预设流程：<id>（<中文名>）` + 一句话适用 → `## 前置` → `## 阶段与状态转移表`（固定 4 列：`阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步`，`lint` 校验表头）→ `## 检查点与特殊规则` → `## 结束`。
3. 领域可扩展：只出现 4 种协议态和 `brief.md` / `output.md` / `summary.md` / `input.md` 等协议路径；行业能力走 `--role`。
4. 计数口径只有一种：`--rework` 的返工链上限（默认 2）。接续由调度者“只接续一次”控制，不设计数器。

## 2. 修改协议与槽位

1. `protocol/worker.md` 控制在 50 行内（`lint` 校验），因为 `install` 会把它烘焙进每个槽位。
2. `slots/jobs-*.md` 保持三档，保留 `WORKER_PROTOCOL_START/END` 标记与 `tools`（`peer` 不得有 `Edit`）；`model` 为默认别名，由安装副本按宿主适配。
3. 修改后重新 `jobs-ctl.mjs install --target <subagents_dir>`（默认保留安装副本已自定义的 `model`，整文件覆写需加 `--force`）。
4. `SKILL.md` 激活即全量加载，`lint` 限制在 6144 字节内；新增内容优先放进按需加载的文件。
5. 预设槽位只作默认推荐。显式 `--slot` 可选择任一已配置子智能体（包括其他内置槽位），名称原样记录和派发；不要用槽位/profile 兼容性白名单拦截用户选择，也不要改变 `profile` 的权限语义。
6. 会话级知识的规则分工：调度触发与并行边界见 `SKILL.md`，worker 记录/读取见 `protocol/worker.md`，沉淀见 `references/curate.md`；默认 curate 槽位及 `--slot` 覆盖须与脚本、测试同步。修改范围标记或索引文案时同步 `renderKnowledge` 并补用例，同时更新 `design-notes.md` / `dry-run.md`。

## 3. 自检与回归

每次修改 `SKILL.md`、`workflows/*`、`protocol/worker.md` 或 `scripts/*` 后：

1. `node <skill_dir>/scripts/jobs-ctl.mjs lint`
2. `node --test <skill_dir>/scripts/jobs-ctl.test.mjs`（新增门禁规则必须同时补用例）
3. 按 `maint/dry-run.md` 推演调度场景。
