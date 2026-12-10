# Jobs 技能维护与编排编写指引（Authoring Guide）

本文件仅供维护或扩展 `jobs` 技能本身时参考；**运行时主调度者不加载本文件**，以节省上下文预算。

---

## 1. 编写预设流程（`workflows/<id>.md`）规范

新增或修改预设流程时，必须遵守以下结构规范：

1. **自包含二维状态转移表**：每条预设流程必须包含完整的状态转移表，**禁止使用“继承某基础流程 + 差异覆盖”的跨文件跳转写法**，确保调度者只读这 1 个文件就能推演完整闭环。
2. **标准文档结构**：
   - `# 预设流程：<id>（<中文名>）` + 一句话适用场景
   - `## 前置`（初始化命令、必选输入、可跳过步骤说明）
   - `## 阶段与状态转移表`（固定 7 列）：
     `阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向`
   - `## 检查点与特殊规则`（如有人工确认或并发分支）
   - `## 结束`（收尾汇总补充项）
3. **领域无关原则**：`workflows/<id>.md` 中只允许出现 4 种协议态（`explore / design / exec / review`）及 `brief.md` / `summary.md` / `input.md` / `knowledge/` 等协议路径，**禁止硬编码具体行业角色或特定工具链**；行业标准通过 `role_ref` 注入。

---

## 2. 修改通用协议与槽位同步

1. **修改 `protocol/worker.md`**：保持全文精炼（控制在大纲 60 行以内），因为 `install` 会将其内联烘焙进每个槽位模板。
2. **修改 `slots/jobs-*.md`**：保持三档槽位（`primary` / `peer` / `executor`），保留 `<!-- WORKER_PROTOCOL_START -->` 与 `<!-- WORKER_PROTOCOL_END -->` 占位标记。
3. **同步安装**：每次修改 `protocol/worker.md` 或 `slots/*.md` 后，必须重新执行：
   ```bash
   node <skill_dir>/scripts/jobs-ctl.mjs install --target <subagents_dir>
   ```

---

## 3. 自检与回归推演

每次修改 `SKILL.md`、`workflows/*.md`、`protocol/worker.md` 或 `scripts/jobs-ctl.mjs` 后：
1. 运行静态自检：`node <skill_dir>/scripts/jobs-ctl.mjs lint`
2. 按 `maint/dry-run.md` 逐项推演核心状态机场景，确认无死循环、无越权漏检、无上下文膨胀风险。
