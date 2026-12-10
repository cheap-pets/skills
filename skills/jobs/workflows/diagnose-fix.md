# 预设流程：diagnose-fix（根因定位与修复复验）

适用：复杂、跨模块、间歇性或此前多次尝试失败的问题排查与修复。

## 前置
- 运行 `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow diagnose-fix`
- 将复现步骤/报错日志写入 `tasks/T01-.../input.md`。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 只读定位 | `explore` (`primary` / `executor`) | `input.md` + 目标上下文 | `T01/summary.md`, `knowledge/` | 根因唯一且范围明确 -> `S2`；多互斥根因/需改公共契约 -> 停点确认 | `resume <= 2` | 停点汇报 |
| `S2` 限权修复 | `exec` (`primary`) | `T01/summary.md` + 最小 `范围` | 范围内文件 + `T02/summary.md` | `verify PASS & DONE` -> `S3`；越权 -> 停点 | `resume <= 2` | 停点汇报 |
| `S3` 独立复验 | `review` (`peer`, `blind`) | 原始复现条件 + 实际改动 | `T03/summary.md` | `PASS` -> 结束；`REJECT` -> `S2`（新开返工 Task） | `fix_loop <= 2` | 停点升级 |

## 检查点与特殊规则
- 禁止在 `S1` 定位阶段顺手修改业务文件；`S3` 严禁读取 `T02/summary.md`。

## 结束
- 按 `references/escalation.md` 汇总根因结论、改动文件与复验输出。
