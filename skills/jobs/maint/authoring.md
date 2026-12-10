# Jobs 维护与编排编写指引（Authoring）

仅供维护或扩展 `jobs` 时参考；**运行时调度者不加载本文件**。

## 1. 编写预设流程（`workflows/<id>.md`）
1. **自包含二维状态转移表**：必须含完整转移表，禁止"继承基础流程 + 覆写"的跨文件写法，调度者读这 1 个文件就能推演闭环。
2. **文档结构**：`# 预设流程：<id>（<中文名>）` + 一句话适用 → `## 前置` → `## 阶段与状态转移表`（固定 7 列：`阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向`，`lint` 校验表头）→ `## 检查点与特殊规则` → `## 结束`。
3. **领域可扩展**：只出现 4 种协议态与 `brief.md` / `output.md` / `summary.md` / `input.md` / `knowledge/` 等协议路径；行业能力走 `role_ref`。
4. **计数口径**：只用两种——`resume <= 2`（`jobs-ctl resume` 计数）与 `返工 <= 2`（`task-init --rework-of` 计数）。需要新计数器时先问：能否由这两种表达？

## 2. 修改协议与槽位
1. `protocol/worker.md` 控制在 **80 行内**（`lint` 校验），因为 `install` 会把它烘焙进每个槽位。
2. `slots/jobs-*.md` 保持三档，保留 `WORKER_PROTOCOL_START/END` 标记与 `tools`（`peer` 不得有 `Edit`）；`model` 为默认别名，由安装副本按宿主适配。
3. 修改后重新 `jobs-ctl.mjs install --target <subagents_dir>`（默认保留安装副本已自定义的 `model`，整文件覆写需显式加 `--force`）。

## 3. 自检与回归
每次修改 `SKILL.md`、`workflows/*`、`protocol/worker.md` 或 `scripts/*` 后：
1. `node <skill_dir>/scripts/jobs-ctl.mjs lint`
2. `node --test <skill_dir>/scripts/jobs-ctl.test.mjs`（门禁行为的回归用例；新增门禁规则必须同时补用例）
3. 按 `maint/dry-run.md` 推演状态机场景。
